import { useContext } from "react";
import { ProjectTaskListContext } from "@/project-sidebar/ProjectTaskListContext.js";
import type {
  ProjectSidebarProps,
  ProjectTree,
  RemoteProjectDirectory,
  VirtualProject,
} from "@/project-sidebar/contract.js";
import { selectProjectRows } from "@/project-sidebar/view.js";
import { ProjectTaskRows } from "@/project-sidebar/ProjectTaskRows.js";
import { PurposeSections } from "@/project-sidebar/PurposeSections.js";
import { FolderTree } from "@/project-sidebar/folders/FolderTree.js";
import type { RenderFolderProject } from "@/project-sidebar/folders/FolderRow.js";
import type { ProjectFolderNode } from "@/project-sidebar/folders/contract.js";
export function ProjectSections({
  tree,
  projects,
  directory,
  folderTreeNodes,
  renderProject,
  onSelect,
  refresh,
  onCreate,
  onAddProject,
  hasExpandedProjects,
  canToggleProjects,
  onToggleProjects,
  onReorder,
  loading,
}: {
  tree: ProjectTree;
  projects: VirtualProject[];
  directory: RemoteProjectDirectory;
  /** 目录树投影：目录分组视图，未归类项目由树自带。 */
  folderTreeNodes: ProjectFolderNode[];
  renderProject: RenderFolderProject;
  onSelect: ProjectSidebarProps["onSelectTask"];
  refresh(): Promise<void>;
  onCreate(): void;
  onAddProject(): void;
  hasExpandedProjects: boolean;
  canToggleProjects: boolean;
  onToggleProjects(): void;
  /** 排序分区是所在目录（或未归类）的项目集合；全局顺序仍由偏好 owner 维护。 */
  onReorder(section: VirtualProject[], active: string, over: string): void;
  loading: boolean;
}) {
  const foreignHosts = new Set(directory.hosts.map((host) => host.id));
  const reveal = useContext(ProjectTaskListContext).revealTask;
  const revealSection =
    reveal && !reveal.pinned
      ? reveal.projectId
        ? projects.some(
            (project) =>
              project.id === reveal.projectId &&
              project.hostId === reveal.hostId &&
              !project.pinned,
          )
          ? "projects"
          : undefined
        : "conversations"
      : undefined;
  const localTasks = selectProjectRows(tree, { kind: "project", projectId: null }).filter(
    (task) => task.hostId === "local" && !foreignHosts.has(task.hostId),
  );
  return (
    <PurposeSections
      revealSection={revealSection}
      onAdd={onAddProject}
      hasExpandedProjects={hasExpandedProjects}
      canToggleProjects={canToggleProjects}
      onToggleProjects={onToggleProjects}
      onCreate={onCreate}
      projects={
        <FolderTree nodes={folderTreeNodes} renderProject={renderProject} onReorder={onReorder} />
      }
      tasks={
        // 原因：任务分区遗漏项目内列表的左侧留白，导致整行背景和文字贴左；统一内缩 8px。
        <div className="pl-2">
          <ProjectTaskRows
            tasks={localTasks}
            onSelect={onSelect}
            refresh={refresh}
            showEmptyState={!loading}
          />
        </div>
      }
    />
  );
}
