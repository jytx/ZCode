import type { VirtualProject } from "@/project-sidebar/contract.js";

/**
 * 项目身份键：Host 与项目 id 的组合。
 *
 * 单独成模块是为了让目录树等纯逻辑模块不必加载 view.ts 的整条任务查询依赖链。
 */
export function projectKey(project: Pick<VirtualProject, "id" | "hostId">): string {
  return JSON.stringify([project.hostId, project.id]);
}
