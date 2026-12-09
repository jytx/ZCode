import { useCallback, useState, type ReactNode } from "react";
import { DndContext, DragOverlay, type Active, type DragEndEvent } from "@dnd-kit/core";
import type { VirtualProject } from "@/project-sidebar/contract.js";
import type {
  ProjectFolderNode,
  ProjectFolderTreeNode,
} from "@/project-sidebar/folders/contract.js";
import { folderTreeCollisionDetection } from "@/project-sidebar/folders/drag/collision.js";
import { UNGROUPED_SCOPE, relativeDropPosition } from "@/project-sidebar/folders/drag/dragData.js";
import { FolderDragOverlay } from "@/project-sidebar/folders/drag/FolderDragOverlay.js";
import { resolveFolderTreeDrop } from "@/project-sidebar/folders/drag/resolveDrop.js";
import { isFolderNode } from "@/project-sidebar/folders/folders.js";
import { useFolderContext } from "@/project-sidebar/folders/FolderProvider.js";
import { useSidebarSortSensors } from "@/project-sidebar/SortableProjects.js";

function findFolderNode(
  nodes: readonly ProjectFolderNode[],
  folderId: string,
): ProjectFolderTreeNode | undefined {
  for (const node of nodes) {
    if (!isFolderNode(node)) continue;
    if (node.folder.id === folderId) return node;
    const nested = findFolderNode(node.children, folderId);
    if (nested) return nested;
  }
  return undefined;
}

/** 某个容器（目录或「未归类」）当前成员，按显示顺序。 */
function membersOf(nodes: readonly ProjectFolderNode[], scope: string): VirtualProject[] {
  if (scope === UNGROUPED_SCOPE) {
    return nodes.find((node) => node.type === "ungrouped")?.projects ?? [];
  }
  return findFolderNode(nodes, scope)?.projects ?? [];
}

/** 某个目录的同级目录 id，按显示顺序。 */
function siblingsOf(nodes: readonly ProjectFolderNode[], folderId: string): readonly string[] {
  const folders = nodes.filter(isFolderNode);
  const ids = folders.map((node) => node.folder.id);
  if (ids.includes(folderId)) return ids;
  for (const node of folders) {
    const nested = siblingsOf(node.children, folderId);
    if (nested.length > 0) return nested;
  }
  return [];
}

/**
 * 目录树的拖拽上下文。
 *
 * 整棵树共用一个上下文，每个目录的项目列表与每一级的目录列表各是一个排序上下文。
 * 松手时把落点翻译成命令：同一容器内的排序仍走项目顺序命令，跨目录与目录排序
 * 走目录命令。落点的上沿或下沿用拖动元素与目标行的实际位置判定，与插入线提示同源。
 */
export function FolderDndContext({
  nodes,
  onReorder,
  children,
}: {
  nodes: readonly ProjectFolderNode[];
  onReorder(section: VirtualProject[], active: string, over: string): void;
  children: ReactNode;
}) {
  const sensors = useSidebarSortSensors();
  const { move, reorderFolders } = useFolderContext();
  // 只用于渲染跟随指针的浮层。children 由父组件传入、引用稳定，这里的状态变化不会重渲染目录树。
  const [active, setActive] = useState<Active | null>(null);
  const handleDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      setActive(null);
      // 库把两个对象的数据都放在 ref 的 current 里：被拖元素的矩形也在 ref 里，落点的矩形直接挂在对象上。
      // 两边都必须在这里取出内层值；漏掉任何一边，解析都认不出对象，整次拖拽会被静默当成无效落点。
      const dragged = active.rect.current.translated;
      const drop = resolveFolderTreeDrop({
        active: { id: active.id, data: active.data.current, rect: dragged },
        over: over && { id: over.id, data: over.data.current, rect: over.rect },
        position: relativeDropPosition(dragged, over?.rect),
        membersOf: (scope) => membersOf(nodes, scope),
        siblingsOf: (folderId) => siblingsOf(nodes, folderId),
      });
      if (drop.kind === "sortProject") onReorder(drop.section, drop.active, drop.over);
      else if (drop.kind === "moveProject")
        move(drop.projectKeyValue, drop.folderId, drop.members, drop.anchor);
      else if (drop.kind === "sortFolder")
        reorderFolders(drop.siblingIds, drop.activeId, drop.overId);
    },
    [nodes, onReorder, move, reorderFolders],
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={folderTreeCollisionDetection}
      onDragStart={({ active }) => setActive(active)}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActive(null)}
    >
      {children}
      {/* 浮层高度固定为一行：被拖的目录或展开的项目本身可能有整个子树那么高，不能让库按它的尺寸缩放。 */}
      <DragOverlay adjustScale={false} dropAnimation={null}>
        <FolderDragOverlay nodes={nodes} active={active} />
      </DragOverlay>
    </DndContext>
  );
}
