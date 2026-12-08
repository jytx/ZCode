// tasks 表的读取：列清单与行映射。
//
// 单独成文件是为了让 project-repository.ts 留在行数上限内；这里只管「怎么读」，
// 不含写入与业务规则。
import type { DatabaseSync } from "node:sqlite";
import {
  generateTraceId,
  isRemoteWorkspaceIdentity,
  resolveWorkspaceKey,
  ZCODE_AGENT_PROVIDER,
} from "@zcode/shared";
import type { ProjectTask, ProjectTaskRef } from "#src/project-storage/contract.js";

/**
 * tasks 表的读取列：库的实际列，去掉正文索引。
 *
 * searchable_text 存的是聊天正文全文：本地实测 820 行合计 60MB，单行最大 10MB。
 * 项目库的任务读取只用得到元数据，早年的 SELECT * 每次都要把这 60MB 从磁盘搬上来
 * 再原样丢掉——实测单次 206ms，改成显式列后 25ms；导航校验那种只要一行的场景更甚。
 *
 * 列清单按库的实际结构取，不写死：迁移会加列（如 worktree_root 是 3.18、
 * unarchived_at 是 4.0.1 才加的），写死的清单在旧库上会直接报 no such column。
 */
const taskReadColumnsCache = new WeakMap<DatabaseSync, string>();

export function taskReadColumns(db: DatabaseSync): string {
  const cached = taskReadColumnsCache.get(db);
  if (cached !== undefined) return cached;
  const list = db
    .prepare("SELECT * FROM tasks LIMIT 0")
    .columns()
    .map((column) => column.name)
    .filter((name) => name !== "searchable_text")
    .join(", ");
  taskReadColumnsCache.set(db, list);
  return list;
}

export function readTasks(db: DatabaseSync): ProjectTask[] {
  // 迁移后的旧后端行也有 CLI 时间；沿用列表的 provider 边界，避免展示 Controller 无法操作的会话。
  return db
    .prepare(
      `SELECT ${taskReadColumns(db)} FROM tasks WHERE provider=? AND deleted=0 AND coalesce(cli_deleted,0)=0 AND cli_created_at IS NOT NULL ORDER BY cli_updated_at DESC,task_id`,
    )
    .all(ZCODE_AGENT_PROVIDER)
    .map((row) => {
      const meta = typeof row.meta_json === "string" ? JSON.parse(row.meta_json) : {};
      return {
        ...meta,
        taskId: String(row.task_id),
        traceId: meta.traceId ?? generateTraceId(String(row.task_id)),
        // workspacePath 是任务所属 workspace；worktree 任务的 cwd 另由 cwd 给出
        // （docs/git/worktree.md §6.6.1）。普通任务两列相同，行为不变。
        workspacePath: String(row.workspace_path),
        ...(typeof row.worktree_root === "string" ? { worktreeRoot: row.worktree_root } : {}),
        ...(row.root_path && row.root_path !== row.workspace_path
          ? { cwd: String(row.root_path) }
          : {}),
        workspaceIdentity:
          row.workspace_identity === row.workspace_key
            ? String(row.workspace_identity)
            : isRemoteWorkspaceIdentity(String(row.workspace_key))
              ? String(row.workspace_key)
              : undefined,
        title: String(row.title_overridden === 1 ? row.title : (row.cli_title ?? "")),
        titleOverridden: row.title_overridden === 1 || row.cli_title_source === "custom",
        createdAt: Number(row.cli_created_at),
        updatedAt: Number(row.cli_updated_at),
        status:
          row.cli_last_outcome === "error"
            ? "error"
            : row.cli_last_outcome
              ? "completed"
              : undefined,
        mode: meta.mode ?? "default",
        pinned: row.pinned === 1,
        archived: row.archived === 1,
        unreadAt: row.unread_at == null ? undefined : Number(row.unread_at),
        projectId: row.project_id == null ? null : String(row.project_id),
        hostId: String(row.host_id),
      };
    });
}

export function readTask(db: DatabaseSync, task: ProjectTaskRef) {
  return db
    .prepare(`SELECT ${taskReadColumns(db)} FROM tasks WHERE workspace_key=? AND task_id=?`)
    .get(resolveWorkspaceKey(task), task.taskId);
}
