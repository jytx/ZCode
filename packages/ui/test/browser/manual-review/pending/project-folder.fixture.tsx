import "@/styles.css";
import { useMemo } from "react";
import { createRoot } from "react-dom/client";
import type { VirtualProject } from "@/project-sidebar/contract.js";
import { ProjectFolderIcon } from "@/project-sidebar/ProjectFolderIcon.js";
import { useProjectSidebarPreferences } from "@/project-sidebar/useProjectSidebarPreferences.js";
import {
  FolderProvider,
  useFolderContext,
  useMenuClosedFolderDraft,
} from "@/project-sidebar/folders/FolderProvider.js";
import { FolderTree } from "@/project-sidebar/folders/FolderTree.js";
import { FolderAssignMenu } from "@/project-sidebar/folders/FolderAssignMenu.js";
import { buildFolderTree } from "@/project-sidebar/folders/folders.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";

const PROJECTS: VirtualProject[] = [
  ["crm-a", "CRM-A"],
  ["crm-b", "CRM-B"],
  ["other", "OTHER"],
  ["long", "名称很长的项目，用来检查目录行与项目行的截断是否一致"],
].map(([id, name]) => ({
  id,
  hostId: "local",
  name,
  nameOverridden: true,
  roots: [],
  position: 0,
  pinned: false,
  deleted: false,
  createdAt: 1,
  updatedAt: 1,
}));

function NewFolderEntry() {
  const { hidden, requestDraft } = useFolderContext();
  return hidden ? null : (
    <button type="button" data-testid="project-folder-new" onClick={() => requestDraft(null)}>
      新建目录
    </button>
  );
}

/**
 * 项目行只保留真实行的布局骨架（行外边距、图标槽、名称）与「移动到目录」入口，
 * 用来核对目录行与项目行的对齐；真实项目行的其余部分不在本用例范围。
 */
function MockProjectRow({ project: item }: { project: VirtualProject }) {
  // 与真实项目行一致：「新建目录并移入」要等菜单卸载后才挂载输入框。
  const menuDraft = useMenuClosedFolderDraft();
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>
        <div
          data-testid="mock-project"
          data-project-id={item.id}
          className="mx-2 flex h-8 min-w-0 items-center gap-1 rounded-lg pr-1 hover:bg-surface-hover"
        >
          <span className="flex min-w-0 flex-1 shrink-0 pl-2.5">
            <span className="flex size-4 shrink-0 items-center justify-center">
              <ProjectFolderIcon
                rootCount={item.roots.length}
                className="size-4 shrink-0 text-foreground-subtle"
              />
            </span>
            <span className="truncate pl-2 text-ui-base text-foreground-subtle">{item.name}</span>
          </span>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={menuDraft.handleMenuCloseAutoFocus}>
        <FolderAssignMenu project={item} afterMenuClose={menuDraft.afterMenuClose} context />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function Fixture() {
  const projects = useMemo(() => PROJECTS, []);
  const preferences = useProjectSidebarPreferences(projects, false);
  const sorted = preferences.sort(projects);
  const nodes = buildFolderTree(sorted, preferences.folders.list, preferences.folders.assignments);
  return (
    <ZCodeIntlProvider initialLocale="zh-CN">
      <FolderProvider
        folders={preferences.folders.list}
        assignments={preferences.folders.assignments}
        commands={preferences.folders}
      >
        <div className="bg-background text-foreground" style={{ width: 280 }} data-testid="sidebar">
          <NewFolderEntry />
          <FolderTree
            nodes={nodes}
            renderProject={(item) => <MockProjectRow key={item.id} project={item} />}
            onReorder={() => {}}
          />
        </div>
      </FolderProvider>
    </ZCodeIntlProvider>
  );
}

const container = document.getElementById("root");
if (container) createRoot(container).render(<Fixture />);
