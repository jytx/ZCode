import { useCallback, useMemo, useRef, useState } from "react";
import { CSS } from "@dnd-kit/utilities";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { FolderPlus, Pencil, Trash2 } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import type { ProjectFolderTreeNode } from "@/project-sidebar/folders/contract.js";
import { withinContextStrategy } from "@/project-sidebar/folders/drag/collision.js";
import {
  folderDragId,
  isFolderDragData,
  type FolderDragData,
} from "@/project-sidebar/folders/drag/dragData.js";
import { useStableIds } from "@/project-sidebar/folders/drag/useStableIds.js";
import { projectKey } from "@/project-sidebar/projectKey.js";
import {
  DRAG_PLACEHOLDER_OPACITY,
  FOLDER_ARROW_CENTER,
  FolderHeader,
  FolderNameInput,
  NewFolderRow,
  folderIndent,
  type FolderHeaderDrop,
  type RenderFolderProject,
} from "@/project-sidebar/folders/FolderRow.js";
import {
  useFolderContext,
  useMenuClosedFolderDraft,
} from "@/project-sidebar/folders/FolderProvider.js";

/** 单个目录节点：标题行（折叠、名称、计数、菜单）+ 展开后的子目录与项目。 */
export function FolderNode({
  node,
  parentId,
  renderProject,
}: {
  node: ProjectFolderTreeNode;
  /** 投影里的父目录 id；顶层为 null。拖动目录时只有同级的目录标题才是落点。 */
  parentId: string | null;
  renderProject: RenderFolderProject;
}) {
  const { intl } = useZCodeIntl();
  const msg = (id: string) => intl.formatMessage({ id: `project.${id}` });
  const confirm = useConfirmDialog();
  const menuDraft = useMenuClosedFolderDraft();
  const {
    hidden,
    draftParentId,
    requestDraft,
    cancelDraft,
    submitDraft,
    setCollapsed,
    rename,
    remove,
  } = useFolderContext();
  const [renaming, setRenaming] = useState(false);
  const folder = node.folder;
  // 手机远控不提供拖拽；行内改名时暂停，避免选中文字的手势变成拖动。
  const dragDisabled = hidden || renaming;
  const headerRef = useRef<HTMLElement | null>(null);
  const dragId = folderDragId(folder.id);
  const dragData = useMemo<FolderDragData>(
    () => ({ dragType: "folder", folderId: folder.id, parentId, header: headerRef }),
    [folder.id, parentId],
  );
  const {
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging,
    active,
    activeIndex,
    index,
    isOver,
  } = useSortable({ id: dragId, data: dragData, disabled: dragDisabled });
  // 标题行同时是拖拽的激活点和碰撞判定用的矩形来源；排序节点仍是整个子树，让位才让得出子树的高度。
  const setTitleRef = useCallback(
    (element: HTMLElement | null) => {
      headerRef.current = element;
      setActivatorNodeRef(element);
    },
    [setActivatorNodeRef],
  );
  // 与子目录标题 useSortable 的 id 同源，理由同项目行。
  const childIds = useStableIds(node.children.map((child) => folderDragId(child.folder.id)));
  // 与项目行 useSortable 的 id 同源，否则排序上下文认不出这些行。
  const projectKeys = useStableIds(node.projects.map(projectKey));
  const draggingFolder = active !== null && isFolderDragData(active.data.current);
  // 目录只在同级之间排序，次序比较与让位动画一致；项目落到标题上则表示「放进去」。
  // 拖动刚开始时落点是自己，不算有效落点，不在自己身上画线。
  const drop: FolderHeaderDrop | null =
    !isOver || !active || isDragging || active.id === dragId
      ? null
      : draggingFolder
        ? activeIndex > index
          ? "before"
          : "after"
        : "into";
  const handleDelete = async () => {
    const ok = await confirm({
      title: msg("folder.deleteTitle"),
      description: intl.formatMessage(
        { id: "project.folder.deleteDescription" },
        { name: folder.name },
      ),
    });
    if (!ok) return;
    remove(folder.id);
  };
  return (
    <div
      ref={setNodeRef}
      style={{
        // 原因：高度不一致时 dnd-kit 会缩放活动项；只保留排序位移。
        transform: transform
          ? CSS.Transform.toString({ ...transform, scaleX: 1, scaleY: 1 })
          : undefined,
        transition,
        position: "relative",
        zIndex: isDragging ? 10 : undefined,
        // 跟随指针的是浮层，被拖的目录在原位置只作占位。
        opacity: isDragging ? DRAG_PLACEHOLDER_OPACITY : undefined,
      }}
      data-testid="project-folder-node"
      data-folder-id={folder.id}
    >
      <ContextMenu modal={false}>
        <ContextMenuTrigger asChild>
          <FolderHeader
            ref={setTitleRef}
            level={node.depth}
            collapsed={folder.collapsed}
            count={node.projects.length}
            onToggle={() => setCollapsed(folder.id, !folder.collapsed)}
            testId="project-folder"
            drag={dragDisabled ? null : { attributes, listeners }}
            drop={drop}
            name={
              <span
                className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground"
                data-testid="project-folder-name"
              >
                {folder.name}
              </span>
            }
            editing={
              renaming ? (
                <FolderNameInput
                  initialValue={folder.name}
                  placeholder={msg("folder.namePlaceholder")}
                  onConfirm={(name) => {
                    setRenaming(false);
                    rename(folder.id, name);
                  }}
                  onCancel={() => setRenaming(false)}
                />
              ) : undefined
            }
          />
        </ContextMenuTrigger>
        <ContextMenuContent
          className="max-w-(--radix-context-menu-content-available-width)"
          onCloseAutoFocus={menuDraft.handleMenuCloseAutoFocus}
        >
          <ContextMenuItem
            data-testid="project-folder-new-sub"
            onSelect={() => {
              menuDraft.afterMenuClose(() => {
                // 折叠的目录不渲染内容区，输入行要出现在内容区里，先展开。
                setCollapsed(folder.id, false);
                requestDraft(folder.id);
              });
            }}
          >
            <FolderPlus className="size-4 shrink-0" aria-hidden="true" />
            {msg("folder.newSub")}
          </ContextMenuItem>
          <ContextMenuItem
            data-testid="project-folder-rename"
            // 改名输入框和新建目录一样由菜单项触发，同样要等菜单卸载后再出现。
            onSelect={() => menuDraft.afterMenuClose(() => setRenaming(true))}
          >
            <Pencil className="size-4 shrink-0" aria-hidden="true" />
            {msg("folder.rename")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            data-testid="project-folder-delete"
            onSelect={() => {
              void handleDelete();
            }}
          >
            <Trash2 className="size-4 shrink-0" aria-hidden="true" />
            {msg("folder.delete")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {folder.collapsed ? null : (
        <div className="relative" data-testid="project-folder-content">
          {/* 层级参考线画在折叠箭头的正下方，只提示归属，不占布局也不拦截指针。 */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 w-px bg-border"
            style={{ left: FOLDER_ARROW_CENTER + folderIndent(node.depth) }}
          />
          {draftParentId === folder.id ? (
            <NewFolderRow
              level={node.depth + 1}
              placeholder={msg("folder.namePlaceholder")}
              onConfirm={submitDraft}
              onCancel={cancelDraft}
            />
          ) : null}
          <SortableContext items={childIds} strategy={verticalListSortingStrategy}>
            {node.children.map((child) => (
              <FolderNode
                key={child.folder.id}
                node={child}
                parentId={folder.id}
                renderProject={renderProject}
              />
            ))}
          </SortableContext>
          {/* 目录内项目沿用既有的排序与插入线；排序分区是本目录的项目集合。 */}
          {node.projects.length > 0 ? (
            <div style={{ paddingLeft: folderIndent(node.depth + 1) }}>
              <SortableContext items={projectKeys} strategy={withinContextStrategy}>
                {node.projects.map((project) => renderProject(project, folder.id))}
              </SortableContext>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
