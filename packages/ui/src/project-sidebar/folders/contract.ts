import type { VirtualProject } from "@/project-sidebar/contract.js";

/**
 * 项目目录（folder）契约：控制端视图层组织数据，不进入 Host 项目事实。
 *
 * 归属理由见 docs/project-folder-directory.md「所有权与边界」：项目显示顺序已经判定归
 * 控制端偏好，目录同属显示组织，不写远端 position、不改协议与 schema。
 */

/** 项目目录：可多级嵌套；id 由控制端生成，创建后不再变化。 */
export interface ProjectFolder {
  id: string;
  name: string;
  /** 父目录 id；null 表示顶层目录。 */
  parentId: string | null;
  /** 同级排序位，数值越小越靠前。 */
  order: number;
  /** 折叠状态；默认展开。 */
  collapsed: boolean;
}

/** 项目 → 目录归属；键与 projectKey 一致（JSON([hostId, projectId])）。 */
export type ProjectFolderAssignments = Readonly<Record<string, string>>;

/** 目录节点：可嵌套子目录与项目；子节点只能是目录。 */
export interface ProjectFolderTreeNode {
  type: "folder";
  folder: ProjectFolder;
  /** 深度从 0 起；用于缩进，视觉缩进上限由 UI 决定。 */
  depth: number;
  children: ProjectFolderTreeNode[];
  /** 直接归属这个目录的项目。 */
  projects: VirtualProject[];
  /**
   * 这个目录下的项目总数：自身直接归属的，加上所有子孙目录里的。
   * 父目录要显示「里面一共有多少项目」，不能只算自己这一层。
   */
  projectCount: number;
}

/** 未归类分组：没有归属的项目固定落在这里。 */
export interface ProjectUngroupedNode {
  type: "ungrouped";
  depth: number;
  projects: VirtualProject[];
}

/** 目录树节点。 */
export type ProjectFolderNode = ProjectFolderTreeNode | ProjectUngroupedNode;

/**
 * 偏好 owner 暴露的目录切片：当前数据与全部变更命令。
 *
 * 目录树、项目行菜单与侧栏定位都只通过这些命令发起变更，不直接读写偏好。
 */
export interface FolderPreferenceSlice {
  list: ProjectFolder[];
  assignments: Record<string, string>;
  /** 「未归类」分组是否折叠；没有任何目录时不显示这个分组，一律为 false。 */
  ungroupedCollapsed: boolean;
  /** 移动项目到目录；folderId 为 null 表示移回未归类。 */
  assign(projectKeyValue: string, folderId: string | null): void;
  /** 新建目录并返回新目录 id。 */
  create(name: string, parentId: string | null): string;
  rename(id: string, name: string): void;
  /** 删除目录：子目录提升为同级，目录内项目回到未归类。 */
  remove(id: string): void;
  setCollapsed(id: string, collapsed: boolean): void;
  /** 折叠或展开「未归类」分组；它与目录的折叠存在同一个偏好对象里。 */
  setUngroupedCollapsed(collapsed: boolean): void;
  /** 展开目录及其全部祖先；折叠目录下的项目行不渲染，定位任务前由侧栏直接调用。 */
  expandChain(folderId: string): void;
  /**
   * 把项目移到目标目录并排到指定位置，一次写回归属与全局顺序。
   * members 是目标目录现有成员的项目键（按显示顺序，不含被移动的项目）；folderId 为 null 表示未归类。
   */
  move(
    projectKeyValue: string,
    folderId: string | null,
    members: readonly string[],
    anchor: FolderDropAnchor | null,
  ): void;
  /** 在同级目录之间移动顺序；siblingIds 是同级目录按显示顺序的 id，position 落在目标前还是后。 */
  reorderFolders(
    siblingIds: readonly string[],
    activeId: string,
    overId: string,
    position: "before" | "after",
  ): void;
  /**
   * 把目录移进另一个目录（parentId 为 null 表示提到最外层）。
   * 落进自己或自己的子孙是非法操作，命令会忽略。目标目录折叠时一并展开，让结果立刻可见。
   */
  moveFolder(folderId: string, parentId: string | null): void;
}

/** 项目落到目录里的位置：某个项目的前后；没有锚点时追加到目录最后一名之后。 */
export interface FolderDropAnchor {
  key: string;
  position: "before" | "after";
}

/**
 * 侧栏偏好里与目录有关的切片，与顺序、视图等字段存在同一个偏好对象里。
 * 拖拽移动项目要同时改归属和全局顺序，所以这里也能读写 order。
 */
export interface FolderPreferenceData {
  folders: ProjectFolder[];
  /** 项目键 → 目录 id；未出现即未归类。 */
  assignments: Record<string, string>;
  /** 全局项目顺序，键与 projectKey 一致。 */
  order: string[];
  /** 「未归类」分组是否折叠；旧偏好里没有这个字段时视为展开。 */
  ungroupedCollapsed: boolean;
}

/** 目录上下文下发的命令：切片里除 expandChain 以外的部分，与偏好实现共用同一份签名。 */
export type FolderCommands = Pick<
  FolderPreferenceSlice,
  | "assign"
  | "create"
  | "rename"
  | "remove"
  | "setCollapsed"
  | "setUngroupedCollapsed"
  | "move"
  | "reorderFolders"
  | "moveFolder"
>;

/** 目录菜单里的一个可选目标（目录或未归类）。 */
export interface ProjectFolderTarget {
  /** 目录 id；未归类为 null。 */
  folderId: string | null;
  name: string;
  /** 层级缩进用的深度；未归类为 0。 */
  depth: number;
  /** 从顶层到自身的路径名，用于同名目录消歧。 */
  path: string;
}
