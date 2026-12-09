import type { UniqueIdentifier } from "@dnd-kit/core";
import type { RefObject } from "react";

/** 被拖动或作为落点的目录标题。 */
export interface FolderDragData {
  dragType: "folder";
  folderId: string;
  /** 投影里的父目录 id；顶层为 null。同级排序只认 parentId 相同的目录。 */
  parentId: string | null;
  /**
   * 标题行元素。可排序的目录节点是整个子树，碰撞判定却要按标题行比距离，
   * 所以把标题行带在数据里，见 collision.ts 的 folderHeaderRect。
   */
  header: RefObject<HTMLElement | null>;
}

/**
 * 目录树里一次拖拽的数据标记。
 *
 * dnd-kit 只在同一个拖拽上下文内识别落点，整棵目录树共用一个上下文，
 * 靠这些标记区分「正在拖的是什么」「落在了什么上」。
 */
export type FolderTreeDragData =
  | FolderDragData
  | { dragType: "ungrouped" }
  | {
      dragType: "project";
      hostId: string;
      pinned: boolean;
      /** 所在容器的标识：目录 id，未归类为 UNGROUPED_SCOPE。置顶区不在目录树的上下文里，没有这个字段。 */
      folderScope?: string;
    };

/** 「未归类」作为容器与落点的标识。 */
export const UNGROUPED_SCOPE = "ungrouped";

/** 目录标题作为排序项与落点的 id；带前缀，避免与项目键撞名。 */
export function folderDragId(folderId: string): string {
  return `folder:${folderId}`;
}

export function isFolderDragData(value: unknown): value is FolderDragData {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<FolderTreeDragData>;
  return data.dragType === "folder" && typeof data.folderId === "string";
}

export function isUngroupedDrop(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return (value as Partial<FolderTreeDragData>).dragType === "ungrouped";
}

export function isProjectDragData(
  value: unknown,
): value is Extract<FolderTreeDragData, { dragType: "project" }> {
  if (!value || typeof value !== "object") return false;
  return (value as Partial<FolderTreeDragData>).dragType === "project";
}

/**
 * 被拖元素此刻在目标的上沿还是下沿。
 *
 * 同一个排序上下文里靠次序比较就够用；跨目录时次序来自两个不同的列表，
 * 只能比较实际位置。拖动中读不到矩形时按「落在下方」处理。
 * 落点提示与松手后的提交共用这一判定，避免提示的位置和实际落下的位置不一致。
 *
 * 比较的是顶边而不是中心：抓取点始终在标题行上，而标题行在元素的顶部。
 * 展开的项目下面挂着任务行，拿中心比会把抓取点算到任务行中间，前后就判反了；
 * 对没有展开的行，顶边比较与中心比较结果相同。
 */
export function relativeDropPosition(
  dragged: { top: number } | null | undefined,
  target: { top: number } | null | undefined,
): "before" | "after" {
  if (!dragged || !target) return "after";
  return dragged.top < target.top ? "before" : "after";
}

/**
 * 指针落在目标标题行的哪一段：上沿、中部还是下沿。
 *
 * 上沿与下沿表示在同级里排到它前面或后面，中部表示放进它（成为子目录）。
 * 分段按目标行的高度取三分之一：侧栏行高 32px，每段约 10px。
 *
 * 指针位置用被拖标题行的位置近似：抓取点就在标题行上，被拖的是整棵子树时
 * 只有标题行的位置能代表指针。
 */
export function folderDropZone(
  draggedHeader: { top: number; height: number } | null | undefined,
  targetHeader: { top: number; height: number } | null | undefined,
): "before" | "into" | "after" {
  if (!draggedHeader || !targetHeader || targetHeader.height <= 0) return "into";
  const pointer = draggedHeader.top + draggedHeader.height / 2;
  const ratio = (pointer - targetHeader.top) / targetHeader.height;
  if (ratio < 1 / 3) return "before";
  if (ratio > 2 / 3) return "after";
  return "into";
}

/** 一次拖拽结束时的落点；可能是目录标题、项目行或「未归类」标题。 */
export interface FolderTreeDropTarget {
  id: UniqueIdentifier;
  data: unknown;
  rect: { top: number; height: number } | null;
}
