import "@/styles.css";
import { useMemo } from "react";
import { createRoot } from "react-dom/client";
import type { IBroadcastService } from "@zcode/services";
import type { VirtualProject } from "@/project-sidebar/contract.js";
import { ProjectSidebarNode } from "@/project-sidebar/ProjectSidebarNode.js";
import { PurposeSections } from "@/project-sidebar/PurposeSections.js";
import { useProjectSidebarPreferences } from "@/project-sidebar/useProjectSidebarPreferences.js";
import { FolderProvider } from "@/project-sidebar/folders/FolderProvider.js";
import { FolderTree } from "@/project-sidebar/folders/FolderTree.js";
import { buildFolderTree } from "@/project-sidebar/folders/folders.js";
import { resolveToggleAll } from "@/project-sidebar/folders/expansion/toggleAll.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { StoreContext } from "@/store/StoreProvider.js";
import { createZCodeStore } from "@/store/index.js";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";

const channel = new BroadcastChannel("project-folder-fixture");
const broadcast: IBroadcastService = {
  send: async (message) => channel.postMessage(message),
  onMessage(listener) {
    const receive = (event: MessageEvent) => listener(event.data);
    channel.addEventListener("message", receive);
    return { dispose: () => channel.removeEventListener("message", receive) };
  },
  acquireClaim: async () => ({ status: "unavailable" }),
  commitClaim: async () => {},
  releaseClaim: async () => {},
  tryClaim: async () => false,
};
const store = createZCodeStore(broadcast);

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
  roots: [{ rootPath: `/work/${id}`, position: 0, isPrimary: true }],
  position: 0,
  pinned: false,
  deleted: false,
  createdAt: 1,
  updatedAt: 1,
}));

const noop = () => {};
const refresh = async () => {};

/**
 * 项目行与项目分区都使用生产组件：排序外壳、插入线、右键与「更多」菜单、「新建目录」
 * 与「展开 / 收起全部项目」都走真实代码，验收覆盖的是实际行为而不是一份替身。
 * 只替换外部数据，做法与 project-device-visibility 验收页一致。
 */
function Fixture() {
  const projects = useMemo(() => PROJECTS, []);
  const preferences = useProjectSidebarPreferences(projects, false);
  const sorted = preferences.sort(projects);
  const nodes = buildFolderTree(sorted, preferences.folders.list, preferences.folders.assignments);
  const renderProject = (project: VirtualProject, folderScope?: string) => (
    <ProjectSidebarNode
      key={project.id}
      project={project}
      folderScope={folderScope}
      isDesktop
      availability={{ online: true }}
      tasks={[]}
      expanded={preferences.isExpanded(project)}
      onExpandedChange={preferences.setExpanded}
      onEdit={noop}
      onViewFiles={refresh}
      onCreateTask={noop}
      onSelect={noop}
      refresh={refresh}
      remoteActions={() => []}
    />
  );
  return (
    <FolderProvider
      folders={preferences.folders.list}
      assignments={preferences.folders.assignments}
      ungroupedCollapsed={preferences.folders.ungroupedCollapsed}
      commands={preferences.folders}
    >
      <div className="bg-background text-foreground" style={{ width: 280 }} data-testid="sidebar">
        <PurposeSections
          projects={
            <FolderTree
              nodes={nodes}
              renderProject={renderProject}
              onReorder={preferences.reorder}
            />
          }
          tasks={null}
          onAdd={noop}
          onCreate={noop}
          toggleAll={resolveToggleAll(nodes, sorted, {
            ungroupedCollapsed: preferences.folders.ungroupedCollapsed,
            isExpanded: preferences.isExpanded,
            setAllExpanded: preferences.setAllExpanded,
          })}
        />
      </div>
    </FolderProvider>
  );
}

const container = document.getElementById("root");
if (container)
  createRoot(container).render(
    <StoreContext.Provider value={store}>
      <ServiceProvider services={{} as never}>
        <ZCodeIntlProvider initialLocale="zh-CN">
          <TooltipProvider>
            <TabStoreProvider>
              <Fixture />
            </TabStoreProvider>
          </TooltipProvider>
        </ZCodeIntlProvider>
      </ServiceProvider>
    </StoreContext.Provider>,
  );
