import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  DndContext,
  DragOverlay,
  type Active,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type Over,
} from "@dnd-kit/core";
import type { VirtualProject } from "@/project-sidebar/contract.js";
import type {
  ProjectFolder,
  ProjectFolderNode,
  ProjectFolderTreeNode,
} from "@/project-sidebar/folders/contract.js";
import { folderTreeCollisionDetection } from "@/project-sidebar/folders/drag/collision.js";
import {
  UNGROUPED_SCOPE,
  folderDropZone,
  isFolderDragData,
  relativeDropPosition,
} from "@/project-sidebar/folders/drag/dragData.js";
import { FolderDragOverlay } from "@/project-sidebar/folders/drag/FolderDragOverlay.js";
import { isFolderDescendant } from "@/project-sidebar/folders/drag/moves.js";
import { resolveFolderTreeDrop } from "@/project-sidebar/folders/drag/resolveDrop.js";
import { isFolderNode } from "@/project-sidebar/folders/folders.js";
import { FOLDER_HEADER_HEIGHT } from "@/project-sidebar/folders/FolderRow.js";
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

/** 树里的全部目录，扁平收集；用于判定子孙关系。 */
function collectFolders(nodes: readonly ProjectFolderNode[]): ProjectFolder[] {
  const result: ProjectFolder[] = [];
  for (const node of nodes) {
    if (!isFolderNode(node)) continue;
    result.push(node.folder, ...collectFolders(node.children));
  }
  return result;
}

/**
 * 指针此刻的纵坐标。
 *
 * 用「按下时的坐标 + 累计位移」算出真实的指针位置：被拖元素在有浮层时留在原地，
 * 读它的矩形只能读到原位，不代表指针。
 */
function pointerY(event: DragEndEvent | DragOverEvent): number | null {
  const activator = event.activatorEvent as Partial<PointerEvent> | undefined;
  if (typeof activator?.clientY !== "number") return null;
  const translated = event.active.rect.current.translated;
  const initial = event.active.rect.current.initial;
  if (!translated || !initial) return null;
  return activator.clientY + (translated.top - initial.top);
}

/** 拖动中的落点提示：哪个目录标题被命中、命中的是哪一段。 */
export interface FolderDropHint {
  overId: string | null;
  zone: "before" | "after" | "into" | null;
}

const NO_HINT: FolderDropHint = { overId: null, zone: null };

/**
 * 落点提示的上下文：目录标题行据此显示插入线或整行高亮。
 *
 * 提示只在这里算一次，各目录节点不再各自判断指针位置，提示与松手后的结果必然一致。
 */
export const FolderDropHintContext = createContext<FolderDropHint>(NO_HINT);

/** 目录标题行用的落点提示：命中自己时给出提示，否则为 null。 */
export function useFolderDropHint(dragId: string): "before" | "after" | "into" | null {
  const hint = useContext(FolderDropHintContext);
  return hint.overId === dragId ? hint.zone : null;
}

/**
 * 目录树的拖拽上下文。
 *
 * 整棵树共用一个上下文，每个目录的项目列表与每一级的目录列表各是一个排序上下文。
 * 松手时把落点翻译成命令：同一容器内的排序仍走项目顺序命令，跨目录、目录排序与
 * 目录改层级走目录命令。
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
  const { move, reorderFolders, moveFolder } = useFolderContext();
  // 只用于渲染跟随指针的浮层。children 由父组件传入、引用稳定，这里的状态变化不会重渲染目录树。
  const [active, setActive] = useState<Active | null>(null);
  const [hint, setHint] = useState<FolderDropHint>(NO_HINT);
  // 目录树在拖动期间不变，用 ref 留住最新的目录列表：碰撞判定要靠它排除自己的子孙。
  const foldersRef = useRef<ProjectFolder[]>(collectFolders(nodes));
  foldersRef.current = collectFolders(nodes);
  const collisionDetection = useCallback(
    (args: Parameters<typeof folderTreeCollisionDetection>[0]) =>
      folderTreeCollisionDetection(args, {
        isDescendant: (candidateId: string, ancestorId: string) =>
          isFolderDescendant(foldersRef.current, candidateId, ancestorId),
      }),
    [],
  );
  /**
   * 落点落在目标目录标题的哪一段：上沿、中部还是下沿。
   *
   * 目标标题行的位置取落点容器的顶边：目录的可排序节点是整棵子树，而子树 div 的顶边
   * 就是标题行的顶边；落点容器的矩形是拖动开始时测量的，让位动画不会改变它。
   * 高度取标题行本身，展开的目录才不会把指针位置判到上半段去。
   */
  const zoneOf = useCallback((pointer: number | null, over: Over | null) => {
    if (pointer === null || !over) return "into" as const;
    const isDirectory = isFolderDragData(over.data.current);
    const zone = folderDropZone(
      { top: pointer, height: 0 },
      {
        top: over.rect.top,
        height: isDirectory ? FOLDER_HEADER_HEIGHT : over.rect.height,
      },
    );
    return zone;
  }, []);
  /**
   * 落点提示跟着指针更新。
   *
   * onDragOver 只在落点对象变化时触发，指针在同一个落点里移动不会触发，提示会停在
   * 第一次的位置。onDragMove 每次移动都触发，用它更新才跟得上指针；判定结果没变时
   * 返回原对象，不触发重渲染。
   */
  const updateHint = useCallback(
    (event: DragMoveEvent | DragOverEvent) => {
      setHint((current) => {
        const over = event.over;
        if (!over) return current.overId === null ? current : NO_HINT;
        const overId = String(over.id);
        const zone = zoneOf(pointerY(event), over);
        return current.overId === overId && current.zone === zone ? current : { overId, zone };
      });
    },
    [zoneOf],
  );
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      setActive(null);
      setHint(NO_HINT);
      // 库把两个对象的数据都放在 ref 的 current 里：被拖元素的矩形也在 ref 里，落点的矩形直接挂在对象上。
      // 两边都必须在这里取出内层值；漏掉任何一边，解析都认不出对象，整次拖拽会被静默当成无效落点。
      const dragged = active.rect.current.translated;
      const drop = resolveFolderTreeDrop({
        active: { id: active.id, data: active.data.current, rect: dragged },
        over: over && { id: over.id, data: over.data.current, rect: over.rect },
        position: relativeDropPosition(dragged, over?.rect),
        folderPosition: zoneOf(pointerY(event), over),
        membersOf: (scope) => membersOf(nodes, scope),
        siblingsOf: (folderId) => siblingsOf(nodes, folderId),
      });
      if (drop.kind === "sortProject") onReorder(drop.section, drop.active, drop.over);
      else if (drop.kind === "moveProject")
        move(drop.projectKeyValue, drop.folderId, drop.members, drop.anchor);
      else if (drop.kind === "sortFolder")
        reorderFolders(drop.siblingIds, drop.activeId, drop.overId, drop.position);
      else if (drop.kind === "moveFolder") moveFolder(drop.folderId, drop.parentId);
    },
    [nodes, onReorder, move, reorderFolders, moveFolder, zoneOf],
  );
  const hintValue = useMemo(() => hint, [hint]);
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={({ active }) => setActive(active)}
      onDragOver={updateHint}
      onDragMove={updateHint}
      onDragEnd={handleDragEnd}
      onDragCancel={() => {
        setActive(null);
        setHint(NO_HINT);
      }}
    >
      <FolderDropHintContext.Provider value={hintValue}>{children}</FolderDropHintContext.Provider>
      {/* 浮层高度固定为一行：被拖的目录或展开的项目本身可能有整个子树那么高，不能让库按它的尺寸缩放。 */}
      <DragOverlay adjustScale={false} dropAnimation={null}>
        <FolderDragOverlay nodes={nodes} active={active} />
      </DragOverlay>
    </DndContext>
  );
}
