import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ExtensionError,
  SELECTION_SIDE_CHAT_LIST_DEFAULT_LIMIT,
  SELECTION_SIDE_CHAT_LIST_MAX_LIMIT,
  type ListSelectionSideChatsInput,
  type ListSelectionSideChatsResult,
  type SelectionSideChatSummary,
  type WorkspaceRef,
} from "@zcode/shared/extension-host";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";

// 本机辅助对话历史只读后端（docs/plugins/extension-host.md §19）。
// 直接以 readOnly 模式查询本地 CLI SQLite，不修改数据库，也不唤醒休眠中的 CLI 进程。

const DEFAULT_SESSION_DB_RELATIVE_PATH = join(".zcode", "cli", "db", "db.sqlite");
const DEFAULT_CLI_CONFIG_RELATIVE_PATH = join(".zcode", "cli", "config.json");
const SUMMARY_MAX_CHARS = 120;
const USER_SELECT_BLOCK_RE =
  /\n?#\s*(?:userselect|Conversation selections):\s*\n```(?:userselect|zcode-conversation-selections)\s*\n([\s\S]*?)\n```\s*$/u;

const VISIBLE_MESSAGE_FILTER_SQL = `
  json_extract(m.data, '$.visibility') IS NOT 'model-only'
  AND json_extract(m.data, '$.semantics.uiVisibility') IS NOT 'hidden'
  AND coalesce(json_extract(m.data, '$.synthetic'), 0) = 0
  AND json_extract(m.data, '$.semantics.kind') IS NOT 'timeline_event'
  AND json_extract(m.data, '$.role') IN ('user', 'assistant')
`;

interface SideChatSessionRow {
  id: string;
  parent_id: string;
  parent_title: string | null;
  directory: string;
  path: string | null;
  workspace_id: string | null;
  time_created: number;
  time_updated: number;
}

interface VisibleMessageRow {
  id: string;
  role: string;
}

interface TextPartRow {
  text: string | null;
}

export interface ResolvedSelectionSideChatTarget {
  parentSessionId: string;
  childSessionId: string;
  workspace: WorkspaceRef;
}

export interface SelectionSideChatsBackend {
  list(input: ListSelectionSideChatsInput): Promise<ListSelectionSideChatsResult>;
  resolveTarget(input: {
    parentSessionId: string;
    childSessionId: string;
  }): Promise<ResolvedSelectionSideChatTarget>;
}

export interface SelectionSideChatsBackendDeps {
  /** 可选自定义路径解析器（供单元测试注入临时 SQLite 路径）。 */
  resolveDbPath?: () => Promise<string | null>;
  logger: Pick<ServiceLogger, "warn">;
}

/** 将 `~/` 或绝对路径展开为本机可用路径；相对路径无法跨工作区镜像，返回 null。 */
function expandSessionDbPath(rawPath: string, homePath: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("~/")) return join(homePath, trimmed.slice(2));
  if (isAbsolute(trimmed)) return trimmed;
  return null;
}

/** 读取环境变量中的数据库路径覆盖，按 env 键序取最后出现者。 */
function pickEnvSessionDbPath(env: NodeJS.ProcessEnv): string | undefined {
  let picked: string | undefined;
  for (const [key, value] of Object.entries(env)) {
    if ((key === "ZCODE_SESSION_DB_PATH" || key === "ZCODE_SESSION_DB") && value !== undefined) {
      picked = value;
    }
  }
  return picked?.trim() || undefined;
}

/** 按与 CLI 一致的优先级解析本机 SQLite 会话库路径。 */
export async function resolveLocalSessionDbPath(): Promise<string | null> {
  const homePath = homedir();
  const fromEnv = pickEnvSessionDbPath(process.env);
  if (fromEnv) return expandSessionDbPath(fromEnv, homePath);

  const configPath = join(homePath, DEFAULT_CLI_CONFIG_RELATIVE_PATH);
  try {
    const raw = await readFile(configPath, "utf8");
    const parsed = JSON.parse(raw) as { storage?: { sessionDbPath?: unknown } };
    const configured = parsed?.storage?.sessionDbPath;
    if (typeof configured === "string" && configured.trim()) {
      return expandSessionDbPath(configured, homePath);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      // 配置文件损坏或无法解析时回退默认路径，避免阻断只读历史列表。
    }
  }
  return join(homePath, DEFAULT_SESSION_DB_RELATIVE_PATH);
}

/**
 * 将多行文本压成单行并按字符上限截断。
 *
 * 截断点不能落在行内 Markdown 标记中间：`**加粗**` 被切成 `**加粗` 后，
 * 下游渲染会把它当成普通文本，标记符号反而漏到界面上。这里按标记边界回退，
 * 保证截断后的文本里没有未闭合的行内标记。
 */
function normalizePreviewText(raw: string): string {
  const collapsed = raw.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= SUMMARY_MAX_CHARS) return collapsed;
  const cut = trimDanglingInlineMarkers(collapsed.slice(0, SUMMARY_MAX_CHARS));
  return `${cut.trimEnd()}…`;
}

/**
 * 参与配对检查的行内标记。
 *
 * 只收 `**`、`~~`、`` ` ``：单个 `*` 与 `_` 会出现在 `a*b`、`snake_case` 这类
 * 标识符里，按奇偶数判定会误删正常字符，代价大于收益。
 */
const INLINE_MARKERS = ["**", "~~", "`"] as const;

/**
 * 删掉尾部未配对的行内标记符（只删标记本身，标记里的正文保留）。
 *
 * 标记出现奇数次时，最后一次是开标记、闭标记已被截掉。删掉这个开标记，
 * 剩下的正文按普通文本渲染，界面上不会出现孤立的 `**` 或反引号。
 */
function trimDanglingInlineMarkers(text: string): string {
  let result = text;
  for (const marker of INLINE_MARKERS) {
    const count = result.split(marker).length - 1;
    if (count % 2 === 0) continue;
    const lastIndex = result.lastIndexOf(marker);
    if (lastIndex < 0) continue;
    result = result.slice(0, lastIndex) + result.slice(lastIndex + marker.length);
  }
  return result;
}

/** 从 userselect JSON 代码块中提取第一条有意义的划词/评论摘要。 */
function extractSelectionFallback(jsonBody: string): string {
  try {
    const parsed = JSON.parse(jsonBody) as unknown;
    if (!Array.isArray(parsed)) return "";
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as { comment?: unknown; text?: unknown };
      if (typeof record.comment === "string" && record.comment.trim()) {
        return normalizePreviewText(`[注释] ${record.comment}`);
      }
      if (typeof record.text === "string" && record.text.trim()) {
        return normalizePreviewText(`[划词] ${record.text}`);
      }
    }
  } catch {
    return "";
  }
  return "";
}

/** 清理消息文本：剥离末尾划词结构块，若仅含划词则提炼首条选区预览。 */
export function extractSelectionSideChatPreview(rawText: string): string {
  const match = USER_SELECT_BLOCK_RE.exec(rawText);
  if (!match) return normalizePreviewText(rawText);
  const body = rawText.slice(0, match.index).trim();
  if (body) return normalizePreviewText(body);
  return extractSelectionFallback(match[1] ?? "");
}

function buildWorkspaceRef(row: SideChatSessionRow): WorkspaceRef {
  const workspacePath = row.path?.trim() || row.directory;
  const workspaceIdentity = row.workspace_id?.trim();
  return workspaceIdentity ? { workspacePath, workspaceIdentity } : { workspacePath };
}

function readMessageText(db: DatabaseSync, messageId: string): string {
  const parts = db
    .prepare(
      `SELECT json_extract(data, '$.text') AS text
       FROM part
       WHERE message_id = ?
         AND json_extract(data, '$.type') = 'text'
       ORDER BY coalesce(sequence, 0) ASC, time_created ASC`,
    )
    .all(messageId) as unknown as TextPartRow[];
  const chunks = parts
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .filter((chunk) => chunk.length > 0);
  return chunks.join("\n").trim();
}

function summarizeSideChatMessages(
  db: DatabaseSync,
  sessionId: string,
): { visibleMessageCount: number; firstQuestion: string; lastMessagePreview?: string } {
  const messages = db
    .prepare(
      `SELECT m.id AS id, json_extract(m.data, '$.role') AS role
       FROM message m
       WHERE m.session_id = ?
         AND ${VISIBLE_MESSAGE_FILTER_SQL}
       ORDER BY coalesce(m.sequence, 0) ASC, m.time_created ASC`,
    )
    .all(sessionId) as unknown as VisibleMessageRow[];

  if (messages.length === 0) {
    return { visibleMessageCount: 0, firstQuestion: "" };
  }

  let firstQuestion = "";
  for (const msg of messages) {
    if (msg.role !== "user") continue;
    const text = readMessageText(db, msg.id);
    if (!text) continue;
    firstQuestion = extractSelectionSideChatPreview(text);
    if (firstQuestion) break;
  }

  let lastMessagePreview: string | undefined;
  for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
    const msg = messages[idx]!;
    const text = readMessageText(db, msg.id);
    if (!text) continue;
    const preview = extractSelectionSideChatPreview(text);
    if (preview) {
      lastMessagePreview = preview;
      break;
    }
  }

  return {
    visibleMessageCount: messages.length,
    firstQuestion,
    ...(lastMessagePreview ? { lastMessagePreview } : {}),
  };
}

function openReadOnlyDb(dbPath: string): DatabaseSync | null {
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    const code = (error as { code?: unknown; errcode?: unknown }).code;
    const message = error instanceof Error ? error.message : String(error);
    if (code === "ENOENT" || /unable to open database file/i.test(message)) {
      return null;
    }
    throw error;
  }
}

export function createSelectionSideChatsBackend(
  deps: SelectionSideChatsBackendDeps,
): SelectionSideChatsBackend {
  const resolveDbPath = deps.resolveDbPath ?? resolveLocalSessionDbPath;

  return {
    async list(input) {
      const dbPath = await resolveDbPath();
      if (!dbPath) return { items: [] };
      let db: DatabaseSync | null = null;
      try {
        db = openReadOnlyDb(dbPath);
        if (!db) return { items: [] };
        const limit = Math.min(
          Math.max(1, input.limit ?? SELECTION_SIDE_CHAT_LIST_DEFAULT_LIMIT),
          SELECTION_SIDE_CHAT_LIST_MAX_LIMIT,
        );
        const includeEmpty = input.includeEmpty === true;
        // 过滤空对话时先多取若干候选，避免被空壳占满配额。
        const candidateLimit = includeEmpty ? limit : Math.min(limit * 4, 800);
        const rows = (input.parentSessionId
          ? db
              .prepare(
                `SELECT
                     s.id,
                     s.parent_id,
                     p.title AS parent_title,
                     s.directory,
                     s.path,
                     s.workspace_id,
                     s.time_created,
                     s.time_updated
                   FROM session s
                   INNER JOIN session p ON p.id = s.parent_id
                   WHERE s.task_type = 'selection_side_chat'
                     AND s.parent_id = ?
                     AND s.time_deleted IS NULL
                     AND p.time_deleted IS NULL
                     AND NOT EXISTS (SELECT 1 FROM session_purge sp WHERE sp.session_id = s.id)
                     AND NOT EXISTS (SELECT 1 FROM session_purge pp WHERE pp.session_id = p.id)
                   ORDER BY s.time_updated DESC, s.id DESC
                   LIMIT ?`,
              )
              .all(input.parentSessionId, candidateLimit)
          : db
              .prepare(
                `SELECT
                     s.id,
                     s.parent_id,
                     p.title AS parent_title,
                     s.directory,
                     s.path,
                     s.workspace_id,
                     s.time_created,
                     s.time_updated
                   FROM session s
                   INNER JOIN session p ON p.id = s.parent_id
                   WHERE s.task_type = 'selection_side_chat'
                     AND s.parent_id IS NOT NULL
                     AND s.time_deleted IS NULL
                     AND p.time_deleted IS NULL
                     AND NOT EXISTS (SELECT 1 FROM session_purge sp WHERE sp.session_id = s.id)
                     AND NOT EXISTS (SELECT 1 FROM session_purge pp WHERE pp.session_id = p.id)
                   ORDER BY s.time_updated DESC, s.id DESC
                   LIMIT ?`,
              )
              .all(candidateLimit)) as unknown as SideChatSessionRow[];

        const items: SelectionSideChatSummary[] = [];
        for (const row of rows) {
          if (items.length >= limit) break;
          const summary = summarizeSideChatMessages(db, row.id);
          if (!includeEmpty && summary.visibleMessageCount === 0) continue;
          items.push({
            childSessionId: row.id,
            parentSessionId: row.parent_id,
            parentTitle: row.parent_title?.trim() || row.parent_id,
            workspace: buildWorkspaceRef(row),
            firstQuestion: summary.firstQuestion,
            ...(summary.lastMessagePreview
              ? { lastMessagePreview: summary.lastMessagePreview }
              : {}),
            visibleMessageCount: summary.visibleMessageCount,
            createdAt: Math.max(0, Math.trunc(row.time_created)),
            updatedAt: Math.max(0, Math.trunc(row.time_updated)),
          });
        }
        return { items };
      } catch (error) {
        deps.logger.warn(undefined, "sessions.listSelectionSideChats failed", {
          message: error instanceof Error ? error.message : String(error),
        });
        throw new ExtensionError("unavailable", "failed to read local selection side chats");
      } finally {
        db?.close();
      }
    },

    async resolveTarget({ parentSessionId, childSessionId }) {
      const dbPath = await resolveDbPath();
      if (!dbPath) {
        throw new ExtensionError("unavailable", "local session database path is unavailable");
      }
      let db: DatabaseSync | null = null;
      try {
        db = openReadOnlyDb(dbPath);
        if (!db) {
          throw new ExtensionError("unavailable", "local session database does not exist");
        }
        const row = db
          .prepare(
            `SELECT
               s.id,
               s.parent_id,
               p.title AS parent_title,
               s.directory,
               s.path,
               s.workspace_id,
               s.time_created,
               s.time_updated
             FROM session s
             INNER JOIN session p ON p.id = s.parent_id
             WHERE s.id = ?
               AND s.parent_id = ?
               AND s.task_type = 'selection_side_chat'
               AND s.time_deleted IS NULL
               AND p.time_deleted IS NULL
               AND NOT EXISTS (SELECT 1 FROM session_purge sp WHERE sp.session_id = s.id)
               AND NOT EXISTS (SELECT 1 FROM session_purge pp WHERE pp.session_id = p.id)
             LIMIT 1`,
          )
          .get(childSessionId, parentSessionId) as unknown as SideChatSessionRow | undefined;

        if (!row) {
          throw new ExtensionError(
            "forbidden",
            `selection side chat not found or parent mismatch: ${childSessionId}`,
          );
        }
        return {
          parentSessionId: row.parent_id,
          childSessionId: row.id,
          workspace: buildWorkspaceRef(row),
        };
      } catch (error) {
        if (error instanceof ExtensionError) throw error;
        deps.logger.warn(undefined, "workbench.openSelectionSideChat resolveTarget failed", {
          message: error instanceof Error ? error.message : String(error),
        });
        throw new ExtensionError("unavailable", "failed to verify selection side chat");
      } finally {
        db?.close();
      }
    },
  };
}
