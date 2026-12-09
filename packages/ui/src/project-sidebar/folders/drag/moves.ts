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
 * 次序没有变化时返回原列表的副本。
 */
export function moveFolderOrder(
  folders: readonly ProjectFolder[],
  siblingIds: readonly string[],
  activeId: string,
  overId: string,
): ProjectFolder[] {
  const moved = moveItem(siblingIds, siblingIds.indexOf(activeId), siblingIds.indexOf(overId));
  if (moved.every((id, index) => id === siblingIds[index])) return [...folders];
  const position = new Map(moved.map((id, index) => [id, index] as const));
  return folders.map((folder) => {
    const order = position.get(folder.id);
    return order === undefined || order === folder.order ? folder : { ...folder, order };
  });
}
