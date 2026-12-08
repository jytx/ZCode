// 导航角标：把待处理任务数写到左侧导航入口的角标与悬停说明。
//
// 这里只做统计（buildCounts），不构建完整视图模型：视图模型要把几百行逐条做本地化格式化，
// 而角标只要四个数字。统计结果用计数键去重，数字没变就不重复写宿主（写宿主要走 IPC）。

import { buildCounts } from "./viewModel.mjs";
import { findEntry } from "./memory.mjs";
import { describeError } from "./tools.mjs";

/**
 * 角标刷新器。
 *
 * @param {object} deps
 * @param {{log: {warn(message: string): void},
 *           slots: {update(itemId: string, patch: {badge: number | null, tooltip: string}, scope: "app"): void}}} deps.ctx 宿主上下文（只用到日志与插槽）
 * @param {() => import("./taskList.mjs").TaskList} deps.getList 当前任务列表
 * @param {() => string} deps.getLocale 当前界面语言
 * @param {() => import("./memory.mjs").Memory} deps.getMemory 当前记忆
 * @param {string} deps.navItemId 导航入口条目 id
 * @returns {() => void} 刷新角标
 */
export function createBadgeRefresher(deps) {
  /** 上次写入的计数键；没变就不重复写宿主。 @type {string | null} */
  let lastCountsKey = null;
  return () => {
    const counts = buildCounts(deps.getList(), (key) => findEntry(deps.getMemory(), key));
    const countsKey = `${deps.getLocale()}|${counts.needsAttention}/${counts.running}/${counts.unseen}/${counts.unread}`;
    if (countsKey === lastCountsKey) return;
    lastCountsKey = countsKey;
    const zh = deps.getLocale().toLowerCase().startsWith("zh");
    const parts = [];
    if (counts.needsAttention > 0) {
      parts.push(zh ? `${counts.needsAttention} 个待处理` : `${counts.needsAttention} need attention`);
    }
    if (counts.running > 0) parts.push(zh ? `${counts.running} 个运行中` : `${counts.running} running`);
    if (counts.unseen > 0) parts.push(zh ? `${counts.unseen} 个有新进展` : `${counts.unseen} updated`);
    if (counts.unread > 0) parts.push(zh ? `${counts.unread} 个未读` : `${counts.unread} unread`);
    try {
      deps.ctx.slots.update(
        deps.navItemId,
        {
          badge: counts.needsAttention > 0 ? counts.needsAttention : null,
          tooltip:
            parts.length === 0
              ? zh
                ? "没有待处理或运行中的任务"
                : "No tasks need attention"
              : parts.join(zh ? "，" : ", "),
        },
        "app",
      );
    } catch (error) {
      // 角标只是辅助信息：更新失败不能影响列表本身，记一条告警即可。
      deps.ctx.log.warn(`[recent-tasks] 更新导航角标失败 ${describeError(error)}`);
    }
  };
}
