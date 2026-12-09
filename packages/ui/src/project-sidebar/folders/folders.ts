import type { VirtualProject } from "@/project-sidebar/contract.js";
import { projectKey } from "@/project-sidebar/projectKey.js";
import type {
  ProjectFolder,
  ProjectFolderAssignments,
  ProjectFolderNode,
  ProjectFolderTarget,
  ProjectFolderTreeNode,
} from "@/project-sidebar/folders/contract.js";

/**
 * 项目目录的纯函数实现：投影、增删改与归属迁移。
 *
 * 这些函数只读写入参，绝不修改入参或全局状态；持久化由控制端侧栏偏好 owner 负责
 * （见 docs/project-folder-directory.md「所有权与边界」）。
 */

/** 目录 id：控制端本地生成，创建后不再变化。 */
export function createFolderId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `folder-${uuid}`;
  return `folder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 目录树节点里的目录（另一种是固定的「未归类」分组）。 */
export function isFolderNode(node: ProjectFolderNode): node is ProjectFolderTreeNode {
  return node.type === "folder";
}

/** 同级排序：order 优先，name 与 id 用于并列时保持稳定顺序。 */
function compareFolders(left: ProjectFolder, right: ProjectFolder): number {
  if (left.order !== right.order) return left.order - right.order;
  const byName = left.name.localeCompare(right.name);
  if (byName !== 0) return byName;
  return left.id.localeCompare(right.id);
}

/**
 * 计算每个目录的有效父级。
 *
 * 父级缺失时视为顶层；父链成环时把环上最靠近起点的节点提为顶层，其余仍挂在它下面，
 * 避免两个目录同时被提到顶层造成重复显示。
 */
function resolveEffectiveParents(
  folders: readonly ProjectFolder[],
): ReadonlyMap<string, string | null> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const resolved = new Map<string, string | null>();
  const resolve = (startId: string): string | null => {
    const path: string[] = [];
    let currentId: string | null = startId;
    while (currentId) {
      const cached = resolved.get(currentId);
      if (cached !== undefined) {
        // currentId 的有效父级已解析：链上每个节点的父级就是链上的前一个节点。
        let parent = currentId;
        for (const id of [...path].reverse()) {
          resolved.set(id, parent);
          parent = id;
        }
        return resolved.get(startId) ?? null;
      }
      if (path.includes(currentId)) {
        // 成环：当前节点提为顶层，路径上其余节点依次挂回它下面。
        resolved.set(currentId, null);
        let parent: string | null = null;
        for (const id of path) {
          resolved.set(id, parent);
          parent = id;
        }
        return resolved.get(startId) ?? null;
      }
      path.push(currentId);
      currentId = byId.get(currentId)?.parentId ?? null;
    }
    let parent: string | null = null;
    for (const id of [...path].reverse()) {
      resolved.set(id, parent);
      parent = id;
    }
    return resolved.get(startId) ?? null;
  };
  for (const folder of folders) resolve(folder.id);
  return resolved;
}

/** 目录索引：有效父级、同级子目录与目录本身，供投影与菜单共用。 */
interface FolderIndex {
  effectiveParents: ReadonlyMap<string, string | null>;
  childrenOf: ReadonlyMap<string | null, ProjectFolder[]>;
  byId: ReadonlyMap<string, ProjectFolder>;
}

function buildFolderIndex(folders: readonly ProjectFolder[]): FolderIndex {
  const effectiveParents = resolveEffectiveParents(folders);
  const childrenOf = new Map<string | null, ProjectFolder[]>();
  for (const folder of folders) {
    const parentId = effectiveParents.get(folder.id) ?? null;
    const siblings = childrenOf.get(parentId);
    if (siblings) siblings.push(folder);
    else childrenOf.set(parentId, [folder]);
  }
  for (const siblings of childrenOf.values()) siblings.sort(compareFolders);
  return {
    effectiveParents,
    childrenOf,
    byId: new Map(folders.map((folder) => [folder.id, folder])),
  };
}

/**
 * 投影目录树。
 *
 * `projects` 需已按全局顺序排好；目录内与未归类的项目保持输入顺序，
 * 因此目录只提供分组视图，不引入第二套顺序源。
 */
export function buildFolderTree(
  projects: readonly VirtualProject[],
  folders: readonly ProjectFolder[],
  assignments: ProjectFolderAssignments,
): ProjectFolderNode[] {
  const index = buildFolderIndex(folders);
  const projectsOf = new Map<string, VirtualProject[]>();
  const ungrouped: VirtualProject[] = [];
  for (const project of projects) {
    const folderId = assignments[projectKey(project)];
    if (folderId && index.byId.has(folderId)) {
      const members = projectsOf.get(folderId);
      if (members) members.push(project);
      else projectsOf.set(folderId, [project]);
    } else {
      // 归属指向已删除的目录时回落到未归类，不让项目凭空消失。
      ungrouped.push(project);
    }
  }
  // 自底向上构建：先拿到子目录的计数，再算自己这一层的总数。
  const buildLevel = (parentId: string | null, depth: number): ProjectFolderTreeNode[] =>
    (index.childrenOf.get(parentId) ?? []).map((folder) => {
      const children = buildLevel(folder.id, depth + 1);
      const projects = projectsOf.get(folder.id) ?? [];
      const descendants = children.reduce((sum, child) => sum + child.projectCount, 0);
      return {
        type: "folder",
        folder,
        depth,
        children,
        projects,
        // 父目录显示的是「这一支里一共有多少项目」，包含子目录里的。
        projectCount: projects.length + descendants,
      };
    });
  const nodes = buildLevel(null, 0);
  if (ungrouped.length === 0) return nodes;
  return [...nodes, { type: "ungrouped", depth: 0, projects: ungrouped }];
}

/** 菜单用的目录目标列表：按树前序排列，带缩进深度与完整路径名。 */
export function buildFolderTargets(folders: readonly ProjectFolder[]): ProjectFolderTarget[] {
  const index = buildFolderIndex(folders);
  const targets: ProjectFolderTarget[] = [];
  const visit = (parentId: string | null, depth: number, trail: string[]): void => {
    for (const folder of index.childrenOf.get(parentId) ?? []) {
      const path = [...trail, folder.name];
      targets.push({
        folderId: folder.id,
        name: folder.name,
        depth,
        path: path.join(" / "),
      });
      visit(folder.id, depth + 1, path);
    }
  };
  visit(null, 0, []);
  return targets;
}

/** 新建目录：同级排在最后。id 由调用方生成，便于同批次把项目移入新目录。 */
export function createFolder(
  folders: readonly ProjectFolder[],
  input: { name: string; parentId: string | null; id: string },
): ProjectFolder[] {
  const siblings = folders.filter((folder) => folder.parentId === input.parentId);
  const order = siblings.reduce((max, folder) => Math.max(max, folder.order), -1) + 1;
  const folder: ProjectFolder = {
    id: input.id,
    name: input.name.trim(),
    parentId: input.parentId,
    order,
    collapsed: false,
  };
  return [...folders, folder];
}

/** 重命名目录；名称为空时忽略。 */
export function renameFolder(
  folders: readonly ProjectFolder[],
  id: string,
  name: string,
): ProjectFolder[] {
  const trimmed = name.trim();
  if (!trimmed) return [...folders];
  return folders.map((folder) => (folder.id === id ? { ...folder, name: trimmed } : folder));
}

/**
 * 删除目录：子目录提升为被删目录的同级，目录内项目回到未归类。
 * 项目本身不受影响。
 */
export function deleteFolder(
  folders: readonly ProjectFolder[],
  assignments: ProjectFolderAssignments,
  id: string,
): { folders: ProjectFolder[]; assignments: Record<string, string> } {
  const target = folders.find((folder) => folder.id === id);
  if (!target) return { folders: [...folders], assignments: { ...assignments } };
  const nextFolders = folders
    .filter((folder) => folder.id !== id)
    .map((folder) => (folder.parentId === id ? { ...folder, parentId: target.parentId } : folder));
  const nextAssignments: Record<string, string> = {};
  for (const [key, folderId] of Object.entries(assignments)) {
    if (folderId !== id) nextAssignments[key] = folderId;
  }
  return { folders: nextFolders, assignments: nextAssignments };
}

/** 移动项目到目录；folderId 为 null 表示移回未归类。 */
export function assignProjectToFolder(
  assignments: ProjectFolderAssignments,
  key: string,
  folderId: string | null,
): Record<string, string> {
  const next = { ...assignments };
  if (folderId === null) delete next[key];
  else next[key] = folderId;
  return next;
}

/**
 * 目录自身及其全部祖先里处于折叠状态的 id。
 *
 * 折叠目录下的项目行不渲染，定位任务前要先展开整条目录链。
 * 沿原始 parentId 上溯，父链成环或断裂时走到头即停。
 */
export function collapsedFolderChain(
  folders: readonly ProjectFolder[],
  folderId: string,
): string[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const collapsed: string[] = [];
  const visited = new Set<string>();
  let current = byId.get(folderId);
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.collapsed) collapsed.push(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return collapsed;
}

/** 批量设置折叠状态；不在 ids 里的目录原样保留，便于引用比较时跳过无关更新。 */
export function setFoldersCollapsed(
  folders: readonly ProjectFolder[],
  ids: readonly string[],
  collapsed: boolean,
): ProjectFolder[] {
  const target = new Set(ids);
  return folders.map((folder) =>
    target.has(folder.id) && folder.collapsed !== collapsed ? { ...folder, collapsed } : folder,
  );
}

/** 从持久化数据读取目录列表；损坏数据退回空列表。 */
export function readFolders(input: unknown): ProjectFolder[] {
  if (!Array.isArray(input)) return [];
  const folders: ProjectFolder[] = [];
  for (const item of input) {
    const candidate = item as Partial<ProjectFolder> | null;
    if (!candidate || typeof candidate.id !== "string" || !candidate.id) continue;
    if (typeof candidate.name !== "string") continue;
    folders.push({
      id: candidate.id,
      name: candidate.name,
      parentId: typeof candidate.parentId === "string" ? candidate.parentId : null,
      order: typeof candidate.order === "number" ? candidate.order : 0,
      collapsed: candidate.collapsed === true,
    });
  }
  return folders;
}

/** 从持久化数据读取归属表；损坏数据退回空表。 */
export function readAssignments(input: unknown): Record<string, string> {
  if (!input || typeof input !== "object") return {};
  const assignments: Record<string, string> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (typeof value === "string" && value) assignments[key] = value;
  }
  return assignments;
}
