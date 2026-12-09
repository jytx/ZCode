import type { VirtualProject } from "@/project-sidebar/contract.js";
import type { FolderDropAnchor } from "@/project-sidebar/folders/contract.js";
import { projectKey } from "@/project-sidebar/projectKey.js";
import {
  UNGROUPED_SCOPE,
  isFolderDragData,
  isProjectDragData,
  isUngroupedDrop,
  type FolderTreeDropTarget,
} from "@/project-sidebar/folders/drag/dragData.js";

/** 一次拖拽该产生什么变更；由拖拽结束时的落点决定。 */
export type FolderTreeDrop =
  | { kind: "none" }
  /** 同一容器内排序：沿用既有的项目顺序命令。 */
  | { kind: "sortProject"; section: VirtualProject[]; active: string; over: string }
  | {
      kind: "moveProject";
      projectKeyValue: string;
      folderId: string | null;
      members: string[];
      anchor: FolderDropAnchor | null;
    }
  | {
      kind: "sortFolder";
      siblingIds: readonly string[];
      activeId: string;
      overId: string;
      position: "before" | "after";
    }
  /** 把目录移进另一个目录；parentId 为 null 表示提到最外层。 */
  | { kind: "moveFolder"; folderId: string; parentId: string | null };

const NONE: FolderTreeDrop = { kind: "none" };

/**
 * 把拖拽结束时的落点翻译成命令。
 *
 * 拖目录：落在目录标题的中部表示放进它（成为子目录），落在上、下边缘表示在同级里排序。
 *   跨层级只有「放进��」一种结果，不同层级之间没有前后顺序可言。
 * 拖项目：落在目录或「未归类」标题上表示放进去并排到最后；落在项目行上，
 *   同一容器内按原顺序命令排序，跨容器则移过去并排在那一行的前后。
 */
export function resolveFolderTreeDrop(input: {
  active: FolderTreeDropTarget;
  over: FolderTreeDropTarget | null;
  /** 落在项目行的上沿还是下沿，只对跨容器的落点有意义。 */
  position: "before" | "after";
  /** 落在目录标题的上沿、中部还是下沿：排序的前后，或放进它。 */
  folderPosition: "before" | "after" | "into";
  /** 某个容器（目录 id 或「未归类」）当前成员，按显示顺序。 */
  membersOf(scope: string): VirtualProject[];
  /** 某个目录的同级目录 id，按显示顺序。 */
  siblingsOf(folderId: string): readonly string[];
}): FolderTreeDrop {
  const { active, over } = input;
  if (!over || over.id === active.id) return NONE;

  if (isFolderDragData(active.data)) {
    // 目录只能落在目录标题上：项目行不是目录的落点。
    if (!isFolderDragData(over.data)) return NONE;
    const sameLevel = over.data.parentId === active.data.parentId;
    // 跨层级时边缘位置没有前后顺序可言，一律当作放进它。
    const place = sameLevel ? input.folderPosition : "into";
    if (place === "into") {
      return { kind: "moveFolder", folderId: active.data.folderId, parentId: over.data.folderId };
    }
    return {
      kind: "sortFolder",
      siblingIds: input.siblingsOf(active.data.folderId),
      activeId: active.data.folderId,
      overId: over.data.folderId,
      position: place,
    };
  }

  // 既不是目录也不是项目行的对象（例如只作为落点的「未归类」标题）不产生变更。
  if (!isProjectDragData(active.data)) return NONE;

  const projectKeyValue = String(active.id);
  const sourceScope = active.data.folderScope ?? UNGROUPED_SCOPE;
  const targetFolderId = isFolderDragData(over.data)
    ? over.data.folderId
    : isUngroupedDrop(over.data)
      ? null
      : undefined;
  // 落在目录或「未归类」标题上：放进去并排到最后。
  if (targetFolderId !== undefined) {
    const scope = targetFolderId ?? UNGROUPED_SCOPE;
    if (scope === sourceScope) return NONE;
    return {
      kind: "moveProject",
      projectKeyValue,
      folderId: targetFolderId,
      members: input.membersOf(scope).map(projectKey),
      anchor: null,
    };
  }
  // 落在项目行上。
  const overKey = String(over.id);
  const overScope = isProjectDragData(over.data)
    ? (over.data.folderScope ?? UNGROUPED_SCOPE)
    : undefined;
  if (overScope === undefined) return NONE;
  if (overScope === sourceScope) {
    return {
      kind: "sortProject",
      section: input.membersOf(sourceScope),
      active: projectKeyValue,
      over: overKey,
    };
  }
  return {
    kind: "moveProject",
    projectKeyValue,
    folderId: overScope === UNGROUPED_SCOPE ? null : overScope,
    members: input.membersOf(overScope).map(projectKey),
    anchor: { key: overKey, position: input.position },
  };
}
