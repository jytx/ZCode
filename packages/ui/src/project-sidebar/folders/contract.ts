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
  projects: VirtualProject[];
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
  /** 移动项目到目录；folderId 为 null 表示移回未归类。 */
  assign(projectKeyValue: string, folderId: string | null): void;
  /** 新建目录并返回新目录 id。 */
  create(name: string, parentId: string | null): string;
  rename(id: string, name: string): void;
  /** 删除目录：子目录提升为同级，目录内项目回到未归类。 */
  remove(id: string): void;
  setCollapsed(id: string, collapsed: boolean): void;
  /** 展开目录及其全部祖先；折叠目录下的项目行不渲染，定位任务前由侧栏直接调用。 */
  expandChain(folderId: string): void;
}

/** 目录上下文下发的命令：切片里除 expandChain 以外的部分，与偏好实现共用同一份签名。 */
export type FolderCommands = Pick<
  FolderPreferenceSlice,
  "assign" | "create" | "rename" | "remove" | "setCollapsed"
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
