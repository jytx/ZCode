import {
  closestCenter,
  type ClientRect,
  type CollisionDetection,
  type DroppableContainer,
} from "@dnd-kit/core";
import { verticalListSortingStrategy, type SortingStrategy } from "@dnd-kit/sortable";
import { isFolderDragData } from "@/project-sidebar/folders/drag/dragData.js";

/**
 * 目录标题在布局里的矩形：以拖动开始时冻结的子树矩形为基准，加上标题相对子树的偏移。
 *
 * 可排序的目录节点是整个子树，让位才让得出整个子树的高度。但展开的目录很高，
 * 拿子树矩形的中心去比距离会让落点偏向目录下方，所以碰撞判定换成标题行自己的矩形。
 * 标题与子树带着同一个让位位移，两者当前位置之差就是布局里的偏移。
 */
function folderHeaderRect(container: DroppableContainer, frozen: ClientRect): ClientRect | null {
  const data = isFolderDragData(container.data.current) ? container.data.current : null;
  const header = data?.header.current;
  const subtree = container.node.current;
  if (!header || !subtree) return null;
  const headerRect = header.getBoundingClientRect();
  const subtreeRect = subtree.getBoundingClientRect();
  const offsetX = headerRect.left - subtreeRect.left;
  const offsetY = headerRect.top - subtreeRect.top;
  return {
    left: frozen.left + offsetX,
    top: frozen.top + offsetY,
    right: frozen.left + offsetX + headerRect.width,
    bottom: frozen.top + offsetY + headerRect.height,
    width: headerRect.width,
    height: headerRect.height,
  };
}

function translateRect(rect: ClientRect, x: number, y: number): ClientRect {
  return {
    left: rect.left + x,
    top: rect.top + y,
    right: rect.right + x,
    bottom: rect.bottom + y,
    width: rect.width,
    height: rect.height,
  };
}

function isFolderContainer(container: DroppableContainer): boolean {
  return isFolderDragData(container.data.current);
}

/**
 * 按「正在拖的是什么」过滤落点，并让目录按标题行参与碰撞。
 *
 * 拖目录时只认同级目录标题：别的层级、自己的子孙目录和项目行都不会成为落点，
 * 所以拖动目录不会改变层级，也不可能把自己的祖先拖进自己的子树。
 * 拖项目时项目行与目录标题都可以落，只需要把目录的落点范围收窄到标题行。
 */
export const folderTreeCollisionDetection: CollisionDetection = (args) => {
  const containersById = new Map(args.droppableContainers.map((c) => [c.id, c] as const));
  const droppableRects: typeof args.droppableRects = new Map();
  for (const [id, rect] of args.droppableRects) {
    const container = containersById.get(id);
    droppableRects.set(
      id,
      rect && container && isFolderContainer(container)
        ? (folderHeaderRect(container, rect) ?? rect)
        : rect,
    );
  }
  // 被拖的目录也按标题行比距离：子树的中心可能远在指针下方。
  // 标题此刻的位置 = 布局里的标题矩形 + 子树当前的拖动位移。不能读元素在页面上的实际位置：
  // 有浮层时原元素留在原地作占位，读到的会一直是原位，落点就永远是自己。
  const dragged = isFolderDragData(args.active.data.current) ? args.active.data.current : null;
  const frozen = dragged ? args.droppableRects.get(args.active.id) : undefined;
  const activeContainer = containersById.get(args.active.id);
  const draggedHeader =
    dragged && frozen && activeContainer
      ? translateRect(
          folderHeaderRect(activeContainer, frozen) ?? frozen,
          args.collisionRect.left - frozen.left,
          args.collisionRect.top - frozen.top,
        )
      : args.collisionRect;
  return closestCenter({
    ...args,
    collisionRect: draggedHeader,
    droppableRects,
    droppableContainers: dragged
      ? args.droppableContainers.filter((container) => {
          const target = isFolderDragData(container.data.current) ? container.data.current : null;
          return target !== null && target.parentId === dragged.parentId;
        })
      : args.droppableContainers,
  });
};

/**
 * 被拖的对象不在这个排序上下文里时，本上下文的项不让位，只用插入线提示。
 *
 * 从别的目录拖项目过来时，被拖的项目还在原位，目标目录先空出位置会造成误读；
 * 拖目录经过项目列表时，项目行也不该跟着让位。
 */
export const withinContextStrategy: SortingStrategy = (args) =>
  args.activeIndex < 0 ? null : verticalListSortingStrategy(args);
