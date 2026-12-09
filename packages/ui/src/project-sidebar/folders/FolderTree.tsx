import { useState, type ReactNode } from "react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { VirtualProject } from "@/project-sidebar/contract.js";
import { SortableProjects } from "@/project-sidebar/SortableProjects.js";
import type {
  ProjectFolderNode,
  ProjectFolderTreeNode,
  ProjectUngroupedNode,
} from "@/project-sidebar/folders/contract.js";
import { FolderNode } from "@/project-sidebar/folders/FolderNode.js";
import { FolderHeader, NewFolderRow, folderIndent } from "@/project-sidebar/folders/FolderRow.js";
import { useFolderContext } from "@/project-sidebar/folders/FolderProvider.js";

/** 未归类分组：没有归属的项目始终可见，避免建目录后其它项目消失。 */
function UngroupedGroup({
  projects,
  renderProject,
  onReorder,
}: {
  projects: VirtualProject[];
  renderProject(project: VirtualProject): ReactNode;
  onReorder(section: VirtualProject[], active: string, over: string): void;
}) {
  const { intl } = useZCodeIntl();
  const [collapsed, setCollapsed] = useState(false);
  return (
    <div data-testid="project-folder-ungrouped">
      <FolderHeader
        level={0}
        collapsed={collapsed}
        count={projects.length}
        onToggle={() => setCollapsed((current) => !current)}
        testId="project-folder-ungrouped"
      >
        <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: "project.folder.ungrouped" })}
        </span>
      </FolderHeader>
      {collapsed ? null : (
        <div style={{ paddingLeft: folderIndent(1) }}>
          <SortableProjects
            projects={projects}
            renderProject={renderProject}
            onReorder={(active, over) => onReorder(projects, active, over)}
          />
        </div>
      )}
    </div>
  );
}

function isFolderNode(node: ProjectFolderNode): node is ProjectFolderTreeNode {
  return node.type === "folder";
}

/**
 * 项目目录树：顶层目录 + 未归类分组。
 *
 * 目录可多级嵌套（父级由 ProjectFolder.parentId 决定），层级不限；
 * 视觉缩进到上限后不再继续右移。
 *
 * 没有任何目录时不显示「未归类」标题，也不缩进：此时分组没有区分意义，
 * 项目列表与引入目录前完全一致。
 */
export function FolderTree({
  nodes,
  renderProject,
  onReorder,
}: {
  nodes: ProjectFolderNode[];
  renderProject(project: VirtualProject): ReactNode;
  onReorder(section: VirtualProject[], active: string, over: string): void;
}) {
  const { intl } = useZCodeIntl();
  const { hidden, draftParentId, submitDraft, cancelDraft } = useFolderContext();
  const folders = nodes.filter(isFolderNode);
  const ungrouped = nodes.find((node): node is ProjectUngroupedNode => node.type === "ungrouped");
  const placeholder = intl.formatMessage({ id: "project.folder.namePlaceholder" });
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
      {folders.map((node) => (
        <FolderNode
          key={node.folder.id}
          node={node}
          renderProject={renderProject}
          onReorder={onReorder}
        />
      ))}
      {ungrouped ? (
        folders.length > 0 ? (
          <UngroupedGroup
            projects={ungrouped.projects}
            renderProject={renderProject}
            onReorder={onReorder}
          />
        ) : (
          <SortableProjects
            projects={ungrouped.projects}
            renderProject={renderProject}
            onReorder={(active, over) => onReorder(ungrouped.projects, active, over)}
          />
        )
      ) : null}
    </div>
  );
}
