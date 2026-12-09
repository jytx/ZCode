import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useDndContext } from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Collapsible } from "@/components/ui/collapsible.js";
import { ProjectNodeContent, type ProjectNodeProps } from "@/project-sidebar/ProjectNodeContent.js";
import { buildRemoteHostWorkspaceIdentity } from "@/project-sidebar/contract.js";
import { ProjectTaskListContext } from "@/project-sidebar/ProjectTaskListContext.js";
import { projectKey } from "@/project-sidebar/view.js";
import { relativeDropPosition } from "@/project-sidebar/folders/drag/dragData.js";
import { DRAG_PLACEHOLDER_OPACITY } from "@/project-sidebar/folders/FolderRow.js";
import { parseWorkbenchSessionDragPayload } from "@/v4/workbenchDragDrop.js";

/**
 * 落点在目标行的上沿还是下沿。
 *
 * 同一个排序列表里沿用原有判定：活动项的次序随让位动画更新，比较次序就够用，
 * 次序为 -1 表示活动项不在本列表。跨目录时次序来自两个不同的列表，只能比较实际位置。
 */
function projectDropPosition({
  activeIndex,
  index,
  withinSameList,
  dragged,
  target,
}: {
  activeIndex: number;
  index: number;
  withinSameList: boolean;
  // 只用到顶边；库给出的矩形与浏览器的是两个同名类型，按结构接收。
  dragged: { top: number } | null;
  target: { top: number } | undefined;
}): "before" | "after" | null {
  if (withinSameList) return activeIndex < 0 ? null : activeIndex > index ? "before" : "after";
  return relativeDropPosition(dragged, target);
}

export function ProjectNode(props: ProjectNodeProps) {
  const { project, expanded, onExpandedChange, onMove, folderScope } = props;
  const { isWebRemoteControl = false } = useContext(ProjectTaskListContext);
  const online = props.availability?.online ?? true;
  const editable = online && !project.legacySingleRoot;
  const [sessionDropOver, setSessionDropOver] = useState(false);
  const dragDepth = useRef(0);
  const sessionDropTarget = editable && sessionDropOver;
  useEffect(() => {
    if (!editable) {
      dragDepth.current = 0;
      setSessionDropOver(false);
    }
    if (!sessionDropTarget) return;
    const clear = () => {
      dragDepth.current = 0;
      setSessionDropOver(false);
    };
    // Escape 或在其他区域松手时，源节点才收到 dragend；目标也要清除临时高亮。
    document.addEventListener("dragend", clear, true);
    document.addEventListener("drop", clear, true);
    return () => {
      document.removeEventListener("dragend", clear, true);
      document.removeEventListener("drop", clear, true);
    };
  }, [editable, sessionDropTarget]);
  // 主目录失效限制新建和文件入口，历史消息由独立存储读取；不能把目录存在性当作折叠开关。
  const canOpen = online;
  const isOpen = canOpen && expanded;
  // 排序 data 只随 hostId/pinned 与所在容器改变。folderScope 让同一拖拽状态下的行分得清
  // 「本目录内排序」与「从别的目录拖过来」，两者判断上沿、下沿的方式不同。
  const data = useMemo(
    () => ({
      hostId: project.hostId,
      pinned: project.pinned,
      dragType: "project" as const,
      folderScope,
    }),
    [project.hostId, project.pinned, folderScope],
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
    node,
  } = useSortable({
    id: projectKey(project),
    // 修复原因：共享项目行曾在手机注册排序手势，滑动列表会误拖；由入口统一禁用。
    disabled: isWebRemoteControl,
    data,
  });
  // 原因：仅有排序位移无法明确落点；直接读取同一拖拽状态，避免提示与提交目标分叉。
  const activeData = active?.data.current;
  const withinSameList = activeData?.folderScope === folderScope;
  const dropPosition =
    isOver && active && !isDragging && activeData?.pinned === project.pinned
      ? projectDropPosition({
          activeIndex,
          index,
          withinSameList,
          dragged: active.rect.current.translated,
          // 同一列表里不需要读布局；跨目录时才比较实际位置。
          target: withinSameList ? undefined : node.current?.getBoundingClientRect(),
        })
      : null;
  // 目录树用浮层跟随指针，被拖的行留在原位作占位；
  // 平铺列表没有浮层，被拖的行仍由自己跟随指针，外观与原来一致。
  const dragOverlayActive = useDndContext().dragOverlay.rect !== null;
  const draggingAsPlaceholder = isDragging && dragOverlayActive;
  return (
    <Collapsible
      asChild
      open={isOpen}
      onOpenChange={(value) => {
        if (canOpen) onExpandedChange(value);
      }}
    >
      <section
        ref={setNodeRef}
        style={{
          // 原因：项目高度不一致时 dnd-kit 会缩放活动项；只保留排序位移。
          transform: transform
            ? CSS.Transform.toString({ ...transform, scaleX: 1, scaleY: 1 })
            : undefined,
          transition,
          position: "relative",
          zIndex: dropPosition ? 20 : isDragging ? 10 : undefined,
          opacity: draggingAsPlaceholder ? DRAG_PLACEHOLDER_OPACITY : undefined,
        }}
        data-project-id={project.id}
        data-project-host={project.hostId}
        data-project-workspace-identity={
          project.hostId !== "local" && project.roots.length === 1
            ? buildRemoteHostWorkspaceIdentity(project.hostId, project.roots[0]!.rootPath)
            : undefined
        }
        data-connection-state={props.remoteHost?.connectionStatus}
        data-project-name={project.name}
        data-primary-root-status={project.primaryRootStatus}
        className={`min-w-0 rounded-xl ${sessionDropTarget ? "bg-accent" : ""}`}
        onDragEnter={(event) => {
          if (!editable || !parseWorkbenchSessionDragPayload(event.dataTransfer)) return;
          dragDepth.current++;
          setSessionDropOver(true);
        }}
        onDragLeave={() => {
          // 子节点切换也会发 enter/leave；只在退出整个项目时移除容器反馈。
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setSessionDropOver(false);
        }}
        onDragOver={(event) => {
          if (!editable) return;
          if (parseWorkbenchSessionDragPayload(event.dataTransfer)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
          }
        }}
        onDrop={(event) => {
          dragDepth.current = 0;
          setSessionDropOver(false);
          if (!editable) return;
          event.preventDefault();
          const task = parseWorkbenchSessionDragPayload(event.dataTransfer);
          if (task)
            onMove({
              workspacePath: task.workspacePath,
              workspaceIdentity: task.workspaceIdentity,
              taskId: task.sessionId,
            });
        }}
      >
        {sessionDropTarget && (
          <div
            aria-hidden="true"
            data-testid="project-session-drop-target"
            className="pointer-events-none absolute inset-0 z-10 rounded-xl border-2 border-icon-blue"
          />
        )}
        {dropPosition && (
          <div
            aria-hidden="true"
            data-testid="project-drop-indicator"
            data-drop-position={dropPosition}
            className={`pointer-events-none absolute left-5 right-2 z-20 h-0.5 bg-icon-blue ${dropPosition === "before" ? "top-0 -translate-y-1/2" : "bottom-0 translate-y-1/2"}`}
          >
            <span className="absolute -left-1 top-1/2 size-2 -translate-y-1/2 rounded-full border-2 border-icon-blue bg-sidebar" />
          </div>
        )}
        <ProjectNodeContent
          {...props}
          editable={editable}
          dragEnabled={!isWebRemoteControl}
          canOpen={canOpen}
          isOpen={isOpen}
          attributes={attributes}
          listeners={listeners}
          setActivatorNodeRef={setActivatorNodeRef}
        />
      </section>
    </Collapsible>
  );
}
