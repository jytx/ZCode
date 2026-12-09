// 辅助对话历史扩展入口（docs/plugins/extension-host.md §8、§19）。
// 职责：监听主窗口焦点会话与语言变化，通过宿主能力拉取本机 SQLite 中的辅助对话列表，
// 提供视图模型资源与原生重开工具，让点击条目直接弹出与右侧「辅助对话」一致的对话框。

import { buildSideChatViewModel } from "./viewModel.mjs";
import { createSideChatTools, readErrorCode } from "./tools.mjs";

const VIEW_ID = "side-chat-history";
const DEFAULT_FETCH_LIMIT = 200;

/**
 * 从 workbench 会话列表里挑出当前焦点的正式主会话（草稿返回 null）。
 * @param {ReadonlyArray<{ sessionId: string, isDraft: boolean, focused: boolean }>} sessions
 * @returns {string | null}
 */
function pickFocusedSessionId(sessions) {
  const focused = sessions.find((session) => session.focused && !session.isDraft);
  if (focused) return focused.sessionId;
  const fallback = sessions.find((session) => !session.isDraft);
  return fallback ? fallback.sessionId : null;
}

/**
 * 扩展激活入口。
 * @param {any} ctx 宿主注入的 ExtensionContext
 */
export async function activate(ctx) {
  let locale = "zh-CN";
  /** @type {string | null} */
  let focusedSessionId = null;
  let includeEmpty = false;
  /** @type {"loading" | "ready" | "error"} */
  let phase = "loading";
  /** @type {string | null} */
  let errorCode = null;
  /** @type {import("./viewModel.mjs").RawSideChatSummary[]} */
  let rawItems = [];
  let loadSeq = 0;

  /** 打开中的视图实例集合。 @type {Set<{ notify(uri: string): void, onDidClose(fn: () => void): { dispose(): void } }>} */
  const views = new Set();
  const stateUri = `ui://${ctx.extension.id}/state`;
  /** @type {Array<{ dispose(): void }>} */
  const disposables = [];

  const notifyViews = () => {
    for (const view of views) {
      view.notify(stateUri);
    }
  };

  /**
   * 从宿主拉取最新辅助对话列表，使用序号防乱序覆盖。
   * @param {{ includeEmpty?: boolean }} options
   */
  const reload = async (options) => {
    if (typeof options.includeEmpty === "boolean") {
      includeEmpty = options.includeEmpty;
    }
    const seq = ++loadSeq;
    try {
      const result = await ctx.sessions.listSelectionSideChats({
        includeEmpty,
        limit: DEFAULT_FETCH_LIMIT,
      });
      if (seq !== loadSeq) return;
      rawItems = Array.isArray(result?.items) ? result.items : [];
      phase = "ready";
      errorCode = null;
    } catch (error) {
      if (seq !== loadSeq) return;
      phase = "error";
      errorCode = readErrorCode(error);
      rawItems = [];
    }
    notifyViews();
  };

  try {
    const env = await ctx.env.get();
    if (typeof env?.locale === "string" && env.locale) {
      locale = env.locale;
    }
  } catch {
    // 窗口未上报前沿用默认中文，后续由 env.onDidChange 更新。
  }

  try {
    const sessions = await ctx.workbench.visibleSessions();
    focusedSessionId = pickFocusedSessionId(sessions);
  } catch {
    focusedSessionId = null;
  }

  disposables.push(
    ctx.env.onDidChange(
      /**
       * @param {{ locale?: string }} nextEnv
       */
      (nextEnv) => {
        if (typeof nextEnv?.locale === "string" && nextEnv.locale && nextEnv.locale !== locale) {
          locale = nextEnv.locale;
          notifyViews();
        }
      },
    ),
  );

  disposables.push(
    ctx.workbench.onDidChange(
      /**
       * @param {{ sessions?: Array<{ sessionId: string, isDraft: boolean, focused: boolean }> }} event
       */
      (event) => {
        const nextFocused = pickFocusedSessionId(event?.sessions ?? []);
        const changed = nextFocused !== focusedSessionId;
        focusedSessionId = nextFocused;
        if (changed && views.size > 0) {
          void reload({});
        } else if (changed) {
          notifyViews();
        }
      },
    ),
  );

  const tools = createSideChatTools({ ctx, reload });

  disposables.push(
    ctx.views.register(VIEW_ID, {
      entry: "./ui/index.html",
      /**
       * @param {{ notify(uri: string): void, onDidClose(listener: () => void): { dispose(): void } }} view
       */
      onDidOpen(view) {
        views.add(view);
        view.onDidClose(() => {
          views.delete(view);
        });
        void reload({});
      },
      tools,
      resources: {
        [stateUri]: {
          mimeType: "application/json",
          read() {
            const model = buildSideChatViewModel({
              locale,
              focusedSessionId,
              includeEmpty,
              phase,
              errorCode,
              rawItems,
              nowMs: Date.now(),
            });
            return JSON.stringify(model);
          },
        },
      },
    }),
  );

  return {
    dispose() {
      views.clear();
      for (const disposable of disposables) {
        disposable.dispose();
      }
      disposables.length = 0;
    },
  };
}
