import { useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { VirtualProject } from "@/project-sidebar/contract.js";
import type {
  ProjectFolderNode,
  ProjectUngroupedNode,
} from "@/project-sidebar/folders/contract.js";
import { withinContextStrategy } from "@/project-sidebar/folders/drag/collision.js";
import {
  UNGROUPED_SCOPE,
  folderDragId,
  isProjectDragData,
  type FolderTreeDragData,
} from "@/project-sidebar/folders/drag/dragData.js";
import { FolderDndContext } from "@/project-sidebar/folders/drag/FolderDndContext.js";
import { useStableIds } from "@/project-sidebar/folders/drag/useStableIds.js";
import { FolderNode } from "@/project-sidebar/folders/FolderNode.js";
import {
  FolderHeader,
  NewFolderRow,
  folderIndent,
  type RenderFolderProject,
} from "@/project-sidebar/folders/FolderRow.js";
import { useFolderContext } from "@/project-sidebar/folders/FolderProvider.js";
import { isFolderNode } from "@/project-sidebar/folders/folders.js";
import { projectKey } from "@/project-sidebar/projectKey.js";
import { SortableProjects } from "@/project-sidebar/SortableProjects.js";

const UNGROUPED_DATA: FolderTreeDragData = { dragType: "ungrouped" };

interface FolderTreeProps {
  onReorder(section: VirtualProject[], active: string, over: string): void;
  renderProject: RenderFolderProject;
}

/**
 * 「未归类」分组：没有归属的项目始终可见，避免建目录后其它项目消失。
 * 标题行是落点，项目拖上来就移回未归类；它固定排在最后，不参与目录排序。
 */
function UngroupedGroup({
  projects,
  renderProject,
}: FolderTreeProps & { projects: VirtualProject[] }) {
  const { intl } = useZCodeIntl();
  const [collapsed, setCollapsed] = useState(false);
  const { setNodeRef, isOver, active } = useDroppable({
    id: folderDragId(UNGROUPED_SCOPE),
    data: UNGROUPED_DATA,
  });
  const projectKeys = useStableIds(projects.map(projectKey));
  // 拖目录时碰撞检测不会给出这个落点；这里仍然只认项目，不依赖那一层过滤。
  const dropInto = isOver && active !== null && isProjectDragData(active.data.current);
  return (
    <div data-testid="project-folder-ungrouped">
      <FolderHeader
        ref={setNodeRef}
        level={0}
        collapsed={collapsed}
        count={projects.length}
        onToggle={() => setCollapsed((current) => !current)}
        testId="project-folder-ungrouped"
        drop={dropInto ? "into" : null}
        name={
          <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
            {intl.formatMessage({ id: "project.folder.ungrouped" })}
          </span>
        }
      />
      {collapsed ? null : (
        <div style={{ paddingLeft: folderIndent(1) }}>
          <SortableContext items={projectKeys} strategy={withinContextStrategy}>
            {projects.map((project) => renderProject(project, UNGROUPED_SCOPE))}
          </SortableContext>
        </div>
      )}
    </div>
  );
}

/**
 * 项目目录树：顶层目录 + 未归类分组。
 *
 * 有目录时整棵树在一个拖拽上下文里：每一级的目录列表、每个目录的项目列表各是一个
 * 排序上下文，项目可以拖到目录标题上归类，目录可以在同级之间排序。
 *
 * 没有任何目录时不显示「未归类」标题，也不缩进：此时分组没有区分意义，
 * 项目列表与引入目录前完全一致，仍用原来的排序容器。
 */
export function FolderTree({
  nodes,
  renderProject,
  onReorder,
}: FolderTreeProps & { nodes: readonly ProjectFolderNode[] }) {
  const { intl } = useZCodeIntl();
  const { hidden, draftParentId, submitDraft, cancelDraft } = useFolderContext();
  const folders = nodes.filter(isFolderNode);
  const ungrouped = nodes.find((node): node is ProjectUngroupedNode => node.type === "ungrouped");
  const placeholder = intl.formatMessage({ id: "project.folder.namePlaceholder" });
  // 与目录标题 useSortable 的 id 同源：排序位移要求被拖项和落点都在这份列表里。
  const topIds = useStableIds(folders.map((node) => folderDragId(node.folder.id)));
  return (
    <div data-testid="project-folder-tree">
      {draftParentId === null && !hidden ? (
        <NewFolderRow
          level={0}
          placeholder={placeholder}
          onConfirm={submitDraft}
          onCancel={cancelDraft}
        />
      ) : null}
      {folders.length > 0 ? (
        <FolderDndContext nodes={nodes} onReorder={onReorder}>
          <SortableContext items={topIds} strategy={verticalListSortingStrategy}>
            {folders.map((node) => (
              <FolderNode
                key={node.folder.id}
                node={node}
                parentId={null}
                renderProject={renderProject}
              />
            ))}
          </SortableContext>
          {ungrouped ? (
            <UngroupedGroup
              projects={ungrouped.projects}
              renderProject={renderProject}
              onReorder={onReorder}
            />
          ) : null}
        </FolderDndContext>
      ) : ungrouped ? (
        <SortableProjects
          projects={ungrouped.projects}
          renderProject={(project) => renderProject(project, UNGROUPED_SCOPE)}
          onReorder={(active, over) => onReorder(ungrouped.projects, active, over)}
        />
      ) : null}
    </div>
  );
}
