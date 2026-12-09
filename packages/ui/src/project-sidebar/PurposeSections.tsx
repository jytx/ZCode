import { useLayoutEffect, useState, type ReactNode } from "react";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  closestCenter,
  type Modifier,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  Plus,
  MessageCirclePlus,
  ListChevronsDownUp,
  ListChevronsUpDown,
  FolderPlus,
} from "lucide-react";
import { WorkspacePurposeSection } from "@/WorkspaceSidebar/WorkspacePurposeSection.js";
import {
  readSidebarPurposeSectionPreferences,
  persistSidebarPurposeSectionPreferences,
  reorderSidebarPurposeSections,
} from "@/lib/sidebarPurposeSectionPreferences.js";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useOptionalFolderContext } from "@/project-sidebar/folders/FolderProvider.js";
import type { ExpansionToggle } from "@/project-sidebar/folders/expansion/toggleAll.js";

// 原因：横向拖动会撑宽 overflow-y:auto 的侧栏并触发水平自动滚动；在碰撞计算前固定纵轴。
const sectionDragModifiers: Modifier[] = [({ transform }) => ({ ...transform, x: 0 })];

/** 折叠和分区顺序继续使用旧偏好；项目/任务数据始终由 Host 提供。 */
export function PurposeSections({
  projects,
  tasks,
  onAdd,
  onCreate,
  toggleAll,
  revealSection,
}: {
  projects: ReactNode;
  tasks: ReactNode;
  onAdd(): void;
  onCreate(): void;
  /** 「展开 / 收起全部项目」：同时作用于目录、未归类分组与项目行。 */
  toggleAll: ExpansionToggle;
  revealSection?: "projects" | "conversations";
}) {
  const { intl } = useZCodeIntl();
  const msg = (id: string) => intl.formatMessage({ id: `project.${id}` });
  // 目录是控制端视图层能力：没有目录上下文时不显示新建入口。
  const folderContext = useOptionalFolderContext();
  // 界面上有看得见的展开内容时显示「收起全部」，否则显示「展开全部」。
  const collapseAll = toggleAll.hasExpandedContent;
  const toggleLabel = msg(collapseAll ? "collapseAll" : "expandAll");
  const [preferences, setPreferences] = useState(readSidebarPurposeSectionPreferences);
  useLayoutEffect(() => {
    if (!revealSection) return;
    // 置顶项目位于分区之外，不为它展开无关项目分区。
    const property = revealSection === "projects" ? "projectsExpanded" : "conversationsExpanded";
    if (preferences[property]) return;
    const next = { ...preferences, [property]: true };
    setPreferences(next);
    persistSidebarPurposeSectionPreferences(next);
  }, [revealSection, preferences]);
  const update = (next: typeof preferences) => {
    setPreferences(next);
    persistSidebarPurposeSectionPreferences(next);
  };
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={sectionDragModifiers}
      onDragEnd={({ active, over }) => {
        if (over && active.id !== over.id)
          update({
            ...preferences,
            sectionOrder: reorderSidebarPurposeSections(
              preferences.sectionOrder,
              String(active.id),
              String(over.id),
            ),
          });
      }}
    >
      <SortableContext items={preferences.sectionOrder} strategy={verticalListSortingStrategy}>
        {/* 原因：auto 列被长标题的滚动副本撑宽，溢出检测反复增删副本导致整列闪动；
            单列使用 minmax(0, 1fr)，只由侧栏决定宽度，分页按钮才能稳定居中。 */}
        <div className="grid grid-cols-1 gap-3" data-purpose-section-list="true">
          {preferences.sectionOrder.map((id) => {
            const isProject = id === "projects";
            const title = msg(isProject ? "projects" : "tasks");
            const section = (
              <WorkspacePurposeSection
                sortableId={id}
                title={title}
                dragHandleLabel={intl.formatMessage(
                  { id: "workspaceSidebar.reorderSection" },
                  { section: title },
                )}
                testId={isProject ? "project-section" : "conversation-section"}
                open={isProject ? preferences.projectsExpanded : preferences.conversationsExpanded}
                onOpenChange={(open) =>
                  update({
                    ...preferences,
                    [isProject ? "projectsExpanded" : "conversationsExpanded"]: open,
                  })
                }
                action={
                  <>
                    {isProject && (
                      <ControlHintTooltip title={toggleLabel}>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="text-foreground-subtle hover:text-foreground"
                          data-testid="virtual-project-toggle-all"
                          aria-label={toggleLabel}
                          disabled={!toggleAll.canToggle}
                          onClick={toggleAll.onToggle}
                        >
                          {collapseAll ? (
                            <ListChevronsDownUp className="size-3.5" />
                          ) : (
                            <ListChevronsUpDown className="size-3.5" />
                          )}
                        </Button>
                      </ControlHintTooltip>
                    )}
                    {isProject && folderContext && !folderContext.hidden ? (
                      <ControlHintTooltip title={msg("folder.new")}>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="text-foreground-subtle hover:text-foreground"
                          data-testid="project-folder-add"
                          aria-label={msg("folder.new")}
                          onClick={() => folderContext.requestDraft(null)}
                        >
                          <FolderPlus className="size-3.5" />
                        </Button>
                      </ControlHintTooltip>
                    ) : null}
                    <ControlHintTooltip title={msg(isProject ? "new" : "createTask")}>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-foreground-subtle hover:text-foreground"
                        data-testid={isProject ? "virtual-project-add" : "virtual-project-new-task"}
                        aria-label={msg(isProject ? "new" : "createTask")}
                        onClick={isProject ? onAdd : onCreate}
                      >
                        {isProject ? (
                          <Plus className="size-3.5" />
                        ) : (
                          <MessageCirclePlus className="size-3.5" />
                        )}
                      </Button>
                    </ControlHintTooltip>
                  </>
                }
              >
                {isProject ? projects : tasks}
              </WorkspacePurposeSection>
            );
            return <div key={id}>{section}</div>;
          })}
        </div>
      </SortableContext>
    </DndContext>
  );
}
