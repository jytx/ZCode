import { useEffect, useLayoutEffect, useRef } from "react";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import type {
  AppNavigationHandler,
  ProjectSidebarProps,
  ProjectTaskNavigation,
  ProjectTaskRef,
  ProjectTree,
} from "@/project-sidebar/contract.js";

/**
 * 桌面只登记既有导航 owner；手机共享目录/事件不会因此接收桌面导航。
 *
 * revealTask 是侧栏的定位能力（滚动到目标行、展开所在分组）。侧栏自己点击任务时
 * 目标本来就在视野里，不需要定位；从外部导航过来的任务（App 控制工具打开会话、
 * 扩展的 openSession）可能压根不在视野里，这时要让它滚到可见位置。
 */
export function useAppControlNavigation(
  props: Pick<ProjectSidebarProps, "isDesktop" | "isWebRemoteControl">,
  tree: ProjectTree,
  navigate: ProjectTaskNavigation,
  revealTask?: (target: ProjectTaskRef) => void,
): void {
  const platform = useOptionalPlatform();
  const latest = useRef({ tree, navigate, revealTask });
  useLayoutEffect(() => {
    latest.current = { tree, navigate, revealTask };
  });
  useEffect(() => {
    if (!props.isDesktop || props.isWebRemoteControl || !platform?.onAppControlNavigation) return;
    const lifetime = new AbortController();
    const handler: AppNavigationHandler = async (target, signal) => {
      const activeSignal = AbortSignal.any([signal, lifetime.signal]);
      if (activeSignal.aborted)
        return { status: "unavailable", reason: "project.navigation-cancelled" };
      const { tree, navigate, revealTask } = latest.current;
      const task = tree.tasks.find(
        (task) =>
          task.taskId === target.taskId &&
          (task.workspaceIdentity || task.workspacePath) ===
            (target.workspaceIdentity || target.workspacePath),
      );
      if (!task) return { status: "unavailable", reason: "project.task-not-found" };
      const result = await navigate(
        target.workspacePath,
        target.taskId,
        target.workspaceIdentity,
        undefined,
        task.unreadAt,
        { signal: activeSignal },
      );
      if (result.status === "opened" && !activeSignal.aborted) {
        // 导航已经提交（activeTaskId 与 tab 都已切换），这时定位才有意义：
        // revealTask 会核对目标是否就是当前激活任务，不匹配就自己放弃。
        revealTask?.({
          taskId: target.taskId,
          workspacePath: target.workspacePath,
          ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
        });
      }
      return activeSignal.aborted
        ? { status: "unavailable", reason: "project.navigation-cancelled" }
        : result;
    };
    const unregister = platform.onAppControlNavigation(handler);
    return () => {
      lifetime.abort();
      unregister();
    };
  }, [platform, props.isDesktop, props.isWebRemoteControl]);
}
