import { ChevronRight, Folder } from "lucide-react";
import type { Active } from "@dnd-kit/core";
import { cn } from "@/components/lib/utils.js";
import type { VirtualProject } from "@/project-sidebar/contract.js";
import type {
  ProjectFolderNode,
  ProjectFolderTreeNode,
} from "@/project-sidebar/folders/contract.js";
import { isFolderDragData } from "@/project-sidebar/folders/drag/dragData.js";
import { FOLDER_ARROW_CENTER, folderIndent } from "@/project-sidebar/folders/FolderRow.js";
import { isFolderNode } from "@/project-sidebar/folders/folders.js";
import { projectKey } from "@/project-sidebar/projectKey.js";

const OVERLAY_CLASS =
  "pointer-events-none flex h-8 cursor-grabbing items-center rounded-lg border border-border bg-background text-ui-base text-foreground shadow-lg";
/** 项目行图标在 8px 行外边距 + 1px 按钮边框 + 10px 内边距处；浮层自带 1px 边框，再留 18px 即可对齐。 */
const PROJECT_ICON_LEFT = 18;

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

function findProject(
  nodes: readonly ProjectFolderNode[],
  projectKeyValue: string,
): VirtualProject | undefined {
  for (const node of nodes) {
    const project = node.projects.find((item) => projectKey(item) === projectKeyValue);
    if (project) return project;
    if (node.type === "folder") {
      const nested = findProject(node.children, projectKeyValue);
      if (nested) return nested;
    }
  }
  return undefined;
}

/**
 * 拖动时跟随指针的浮层。
 *
 * 可排序元素只在落点与它同属一个列表时才跟着指针走；跨目录时被拖的项目或目录会留在原位，
 * 用户看不到自己拖到了哪里。浮层始终跟随指针，原位置变成半透明占位。
 * 宽度取被拖元素的宽度，与侧栏里的行对齐；高度固定为一行，不随展开的子树或任务变高。
 */
export function FolderDragOverlay({
  nodes,
  active,
}: {
  nodes: readonly ProjectFolderNode[];
  active: Active | null;
}) {
  if (!active) return null;
  const width = active.rect.current.initial?.width;
  const data = active.data.current;
  if (isFolderDragData(data)) {
    const node = findFolderNode(nodes, data.folderId);
    if (!node) return null;
    return (
      // 浮层不占行外边距，左内边距补上那 8px，让箭头落在侧栏标题行的同一列。
      <div
        data-testid="project-folder-drag-overlay"
        className={OVERLAY_CLASS}
        style={{ width, paddingLeft: FOLDER_ARROW_CENTER + folderIndent(node.depth) }}
      >
        <span className="-ml-1 flex size-6 shrink-0 items-center justify-center text-foreground-subtle">
          <ChevronRight
            className={cn("size-4", !node.folder.collapsed && "rotate-90")}
            aria-hidden="true"
          />
        </span>
        <span className="min-w-0 flex-1 truncate px-1 font-medium">{node.folder.name}</span>
        <span className="pr-1 text-ui-sm text-foreground-subtlest">{node.projects.length}</span>
      </div>
    );
  }
  const project = findProject(nodes, String(active.id));
  if (!project) return null;
  return (
    <div
      data-testid="project-folder-drag-overlay"
      className={OVERLAY_CLASS}
      style={{ width, paddingLeft: PROJECT_ICON_LEFT }}
    >
      <Folder className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate px-1">{project.name}</span>
    </div>
  );
}
