import { moveItem } from "@/project-sidebar/projectOrder.js";
import type {
  FolderDropAnchor,
  FolderPreferenceData,
  ProjectFolder,
} from "@/project-sidebar/folders/contract.js";
import { assignProjectToFolder } from "@/project-sidebar/folders/folders.js";

export interface PlaceProjectInput {
  projectKeyValue: string;
  /** 目标目录；null 表示未归类。 */
  folderId: string | null;
  /** 目标目录现有成员的项目键，按显示顺序，不含被移动的项目。 */
  members: readonly string[];
  anchor: FolderDropAnchor | null;
}

/**
 * 把项目移到目标目录并排到指定位置，一次给出新的归属与全局顺序。
 *
 * 锚点或目录的最后一名不在全局顺序里时，只改归属、保持项目原来的位置。
 */
export function placeProjectInFolder(
  data: FolderPreferenceData,
  input: PlaceProjectInput,
): FolderPreferenceData {
  const rest = data.order.filter((key) => key !== input.projectKeyValue);
  const insertAt = insertionIndex(rest, input);
  return {
    folders: data.folders,
    order:
      insertAt < 0
        ? data.order
        : [...rest.slice(0, insertAt), input.projectKeyValue, ...rest.slice(insertAt)],
    assignments: assignProjectToFolder(data.assignments, input.projectKeyValue, input.folderId),
    // 拖动项目与「未归类」是否折叠无关，原样带过去。
    ungroupedCollapsed: data.ungroupedCollapsed,
  };
}

/** 插到锚点旁边；没有锚点时插到最后一名成员之后。无法确定时返回 -1。 */
function insertionIndex(rest: readonly string[], input: PlaceProjectInput): number {
  if (input.anchor) {
    const anchorIndex = rest.indexOf(input.anchor.key);
    return anchorIndex < 0 ? -1 : anchorIndex + (input.anchor.position === "after" ? 1 : 0);
  }
  const lastMember = input.members.at(-1);
  const memberIndex = lastMember ? rest.indexOf(lastMember) : -1;
  return memberIndex < 0 ? -1 : memberIndex + 1;
}

/**
 * 在同级目录的序列里移动，并按新次序重写排序位。
 *
 * position 决定落在目标的前面还是后面。次序没有变化时返回原列表的副本。
 */
export function moveFolderOrder(
  folders: readonly ProjectFolder[],
  siblingIds: readonly string[],
  activeId: string,
  overId: string,
  position: "before" | "after",
): ProjectFolder[] {
  const from = siblingIds.indexOf(activeId);
  const over = siblingIds.indexOf(overId);
  if (from < 0 || over < 0) return [...folders];
  // 移到目标的位置是「排在它前面」；「排在它后面」要再往后一位。
  const to = position === "after" ? over + 1 : over;
  const moved = moveItem(siblingIds, from, to);
  if (moved.every((id, index) => id === siblingIds[index])) return [...folders];
  const orderById = new Map(moved.map((id, index) => [id, index] as const));
  return folders.map((folder) => {
    const order = orderById.get(folder.id);
    return order === undefined || order === folder.order ? folder : { ...folder, order };
  });
}

/**
 * 目录是不是另一个目录的子孙（含自身）。
 *
 * 拖动目录时不能落进自己的子树，否则父子关系成环、目录树无法展开。
 * 沿 parentId 上溯，父链成环或断裂时走到头即停。
 */
export function isFolderDescendant(
  folders: readonly ProjectFolder[],
  candidateId: string,
  ancestorId: string,
): boolean {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const visited = new Set<string>();
  let current = byId.get(candidateId);
  while (current && !visited.has(current.id)) {
    if (current.id === ancestorId) return true;
    visited.add(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return false;
}

/**
 * 把目录移进另一个目录：改父级，并在新父级下排到最后。
 *
 * 落进自己或自己的子孙是非法操作，返回原列表。移进顶层目录（parentId 为 null）
 * 表示把目录提到最外层。
 */
export function moveFolderInto(
  folders: readonly ProjectFolder[],
  folderId: string,
  parentId: string | null,
): ProjectFolder[] {
  const target = folders.find((folder) => folder.id === folderId);
  if (!target) return [...folders];
  if (parentId !== null && isFolderDescendant(folders, parentId, folderId)) return [...folders];
  if (target.parentId === parentId) return [...folders];
  // 新父级下的排序位接在最后一个子目录之后；顶层同理。
  const siblings = folders.filter((folder) => folder.parentId === parentId);
  const order = siblings.reduce((max, folder) => Math.max(max, folder.order), -1) + 1;
  return folders.map((folder) =>
    folder.id === folderId ? { ...folder, parentId, order } : folder,
  );
}
