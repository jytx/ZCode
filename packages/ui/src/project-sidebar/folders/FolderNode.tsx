import { useState, type ReactNode } from "react";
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
import type { VirtualProject } from "@/project-sidebar/contract.js";
import { SortableProjects } from "@/project-sidebar/SortableProjects.js";
import type { ProjectFolderTreeNode } from "@/project-sidebar/folders/contract.js";
import {
  FolderHeader,
  FolderNameInput,
  NewFolderRow,
  folderIndent,
} from "@/project-sidebar/folders/FolderRow.js";
import {
  useFolderContext,
  useMenuClosedFolderDraft,
} from "@/project-sidebar/folders/FolderProvider.js";

/** 单个目录节点：标题行（折叠、名称、计数、菜单）+ 展开后的子目录与项目。 */
export function FolderNode({
  node,
  renderProject,
  onReorder,
}: {
  node: ProjectFolderTreeNode;
  renderProject(project: VirtualProject): ReactNode;
  onReorder(section: VirtualProject[], active: string, over: string): void;
}) {
  const { intl } = useZCodeIntl();
  const msg = (id: string) => intl.formatMessage({ id: `project.${id}` });
  const confirm = useConfirmDialog();
  const menuDraft = useMenuClosedFolderDraft();
  const { draftParentId, requestDraft, cancelDraft, submitDraft, setCollapsed, rename, remove } =
    useFolderContext();
  const [renaming, setRenaming] = useState(false);
  const folder = node.folder;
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
    <div data-testid="project-folder-node" data-folder-id={folder.id}>
      <ContextMenu modal={false}>
        <ContextMenuTrigger asChild>
          <FolderHeader
            level={node.depth}
            collapsed={folder.collapsed}
            count={node.projects.length}
            onToggle={() => setCollapsed(folder.id, !folder.collapsed)}
            testId="project-folder"
          >
            {renaming ? (
              <FolderNameInput
                initialValue={folder.name}
                placeholder={msg("folder.namePlaceholder")}
                onConfirm={(name) => {
                  setRenaming(false);
                  rename(folder.id, name);
                }}
                onCancel={() => setRenaming(false)}
              />
            ) : (
              <span
                className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground"
                data-testid="project-folder-name"
              >
                {folder.name}
              </span>
            )}
          </FolderHeader>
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
            style={{ left: 26 + folderIndent(node.depth) }}
          />
          {draftParentId === folder.id ? (
            <NewFolderRow
              level={node.depth + 1}
              placeholder={msg("folder.namePlaceholder")}
              onConfirm={submitDraft}
              onCancel={cancelDraft}
            />
          ) : null}
          {node.children.map((child) => (
            <FolderNode
              key={child.folder.id}
              node={child}
              renderProject={renderProject}
              onReorder={onReorder}
            />
          ))}
          {/* 目录内项目沿用既有拖拽排序；排序分区是本目录的项目集合。 */}
          {node.projects.length > 0 ? (
            <div style={{ paddingLeft: folderIndent(node.depth + 1) }}>
              <SortableProjects
                projects={node.projects}
                renderProject={renderProject}
                onReorder={(active, over) => onReorder(node.projects, active, over)}
              />
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
