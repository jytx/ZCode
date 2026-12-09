import type { VirtualProject } from "@/project-sidebar/contract.js";
import type { ProjectFolderNode } from "@/project-sidebar/folders/contract.js";
import { isFolderNode } from "@/project-sidebar/folders/folders.js";
import { projectKey } from "@/project-sidebar/projectKey.js";

/** 「展开 / 收起全部项目」按钮的三样东西：显示哪一种、是否可用、点击做什么。 */
export interface ExpansionToggle {
  /** 界面上有看得见的展开内容；为 true 时按钮显示「收起全部项目」。 */
  hasExpandedContent: boolean;
  /** 既没有在线项目也没有目录时禁用。 */
  canToggle: boolean;
  /** 有看得见的展开内容就全部收起，否则全部展开。 */
  onToggle(): void;
}

/** 按钮的判定与写回只走侧栏偏好 owner，这里不另存状态。 */
export interface ExpansionPreference {
  ungroupedCollapsed: boolean;
  /** 项目行自己的展开状态；旧偏好的兜底规则由偏好 owner 决定。 */
  isExpanded(project: VirtualProject): boolean;
  /** 一次写回项目行、所有目录与「未归类」分组的展开状态。 */
  setAllExpanded(items: VirtualProject[], expanded: boolean): void;
}

/**
 * 界面上有没有看得见的展开内容。
 *
 * 目录折叠时项目行不渲染，它们是否展开在界面上看不出来。按钮若按它们判断，目录全部
 * 折叠后仍会显示「收起全部项目」，点了却没有任何变化。所以只认渲染得出来的东西：
 * 展开的目录、展开的「未归类」分组、平铺列表里展开的项目行，以及始终可见的置顶项目。
 */
function hasVisibleExpansion(
  nodes: readonly ProjectFolderNode[],
  /** 不在目录树里、始终可见的在线项目：置顶的。 */
  pinned: readonly VirtualProject[],
  ungroupedCollapsed: boolean,
  isExpanded: (project: VirtualProject) => boolean,
): boolean {
  // 「未归类」标题只在有目录时显示；没有任何目录时项目平铺，项目行直接可见。
  const grouped = nodes.some(isFolderNode);
  for (const node of nodes) {
    if (isFolderNode(node)) {
      // 目录展开着，里面的内容就看得见；折叠的目录连同子树都不渲染，不必往下找。
      if (!node.folder.collapsed) return true;
    } else if (grouped ? !ungroupedCollapsed : node.projects.some(isExpanded)) {
      return true;
    }
  }
  return pinned.some(isExpanded);
}

/**
 * 给出「展开 / 收起全部项目」按钮的当前状态与动作。
 *
 * @param nodes 目录树投影，不含置顶项目
 * @param expandableProjects 在线项目，含置顶；离线项目没有可展开的任务行。原样交给
 *   setAllExpanded 写回，所以是可变数组
 */
export function resolveToggleAll(
  nodes: readonly ProjectFolderNode[],
  expandableProjects: VirtualProject[],
  preferences: ExpansionPreference,
): ExpansionToggle {
  const expandable = new Set(expandableProjects.map(projectKey));
  // 离线项目即使存着展开状态，界面上也没有它的任务行，不参与判定。
  const isExpanded = (project: VirtualProject): boolean =>
    expandable.has(projectKey(project)) && preferences.isExpanded(project);
  const hasExpandedContent = hasVisibleExpansion(
    nodes,
    expandableProjects.filter((project) => project.pinned),
    preferences.ungroupedCollapsed,
    isExpanded,
  );
  return {
    hasExpandedContent,
    // 空目录也能折叠，所以没有项目时按钮仍然可用。
    canToggle: expandable.size > 0 || nodes.some(isFolderNode),
    onToggle: () => preferences.setAllExpanded(expandableProjects, !hasExpandedContent),
  };
}
