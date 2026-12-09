import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  FolderCommands,
  ProjectFolder,
  ProjectFolderTarget,
} from "@/project-sidebar/folders/contract.js";
import { buildFolderTargets } from "@/project-sidebar/folders/folders.js";
import { ProjectTaskListContext } from "@/project-sidebar/ProjectTaskListContext.js";

/**
 * 新建目录的草稿：父级，以及建成后要移入的项目。
 *
 * 两者放在同一个对象里，提交和取消都整体清空，「新建目录并移入」不会在取消后
 * 留下待移动的项目去污染下一次新建的目录。
 */
interface FolderDraft {
  /** null 表示顶层目录。 */
  parentId: string | null;
  assignProjectKey: string | null;
}

/**
 * 项目目录的上下文：把目录偏好与草稿状态收敛到一处，
 * 让目录树、项目行菜单与工具栏共享同一份 owner（docs/project-folder-directory.md）。
 */
export interface FolderContextValue extends FolderCommands {
  folders: ProjectFolder[];
  /** 「未归类」分组是否折叠；与目录的折叠同属偏好 owner。 */
  ungroupedCollapsed: boolean;
  /** 目录能力在当前宿主不可用（手机远控没有目录数据）：入口整体隐藏。 */
  hidden: boolean;
  /** 目录菜单目标（按树前序，带缩进深度与路径名）。 */
  targets: ProjectFolderTarget[];
  /** 项目当前归属的目录 id；未归类为 null。 */
  currentFolderId(projectKeyValue: string): string | null;
  /** 草稿目录的父级 id；undefined 表示当前没有草稿，null 表示顶层草稿。 */
  draftParentId: string | null | undefined;
  /** 打开行内输入新建目录。 */
  requestDraft(parentId: string | null): void;
  /** 打开行内输入新建目录，建成后把指定项目移入（菜单里的「新建目录并移入」）。 */
  requestDraftForProject(projectKeyValue: string): void;
  /** 提交草稿名称；空名称等同于取消。 */
  submitDraft(name: string): void;
  cancelDraft(): void;
}

const FolderContext = createContext<FolderContextValue | null>(null);

export function FolderProvider({
  folders,
  assignments,
  ungroupedCollapsed,
  commands,
  children,
}: {
  folders: ProjectFolder[];
  assignments: Record<string, string>;
  ungroupedCollapsed: boolean;
  commands: FolderCommands;
  children: ReactNode;
}) {
  const {
    assign,
    create,
    rename,
    remove,
    setCollapsed,
    setUngroupedCollapsed,
    move,
    reorderFolders,
    moveFolder,
  } = commands;
  const [draft, setDraft] = useState<FolderDraft | null>(null);
  // 手机远控没有目录数据：沿用列表上下文的宿主判定，与项目行的拖拽禁用同源。
  const { isWebRemoteControl = false } = useContext(ProjectTaskListContext);
  const value = useMemo<FolderContextValue>(
    () => ({
      folders,
      ungroupedCollapsed,
      hidden: isWebRemoteControl,
      targets: buildFolderTargets(folders),
      currentFolderId: (projectKeyValue) => assignments[projectKeyValue] ?? null,
      assign,
      create,
      rename,
      remove,
      setCollapsed,
      setUngroupedCollapsed,
      move,
      reorderFolders,
      moveFolder,
      draftParentId: draft?.parentId,
      requestDraft: (parentId) => setDraft({ parentId, assignProjectKey: null }),
      requestDraftForProject: (projectKeyValue) =>
        setDraft({ parentId: null, assignProjectKey: projectKeyValue }),
      submitDraft: (name) => {
        const trimmed = name.trim();
        // 无论是否建成目录，草稿都在这里结束。
        if (trimmed && draft) {
          const id = create(trimmed, draft.parentId);
          if (draft.assignProjectKey) assign(draft.assignProjectKey, id);
        }
        setDraft(null);
      },
      cancelDraft: () => setDraft(null),
    }),
    [
      folders,
      ungroupedCollapsed,
      isWebRemoteControl,
      assignments,
      assign,
      create,
      rename,
      remove,
      setCollapsed,
      setUngroupedCollapsed,
      move,
      reorderFolders,
      moveFolder,
      draft,
    ],
  );
  return <FolderContext.Provider value={value}>{children}</FolderContext.Provider>;
}

/** 完整侧栏必须使用目录上下文。 */
export function useFolderContext(): FolderContextValue {
  const value = useContext(FolderContext);
  if (!value) throw new Error("project.folder-provider-required");
  return value;
}

/** 目录能力可选：没有目录树的场景（例如项目菜单的其它宿主）不应因此报错。 */
export function useOptionalFolderContext(): FolderContextValue | null {
  return useContext(FolderContext);
}

/**
 * 把菜单项发起的目录草稿推迟到菜单卸载之后。
 *
 * 菜单项被选中后菜单进入关闭动画，这期间 Radix 会多次转移焦点：指针随缩放离开菜单项时
 * 把焦点收回菜单容器，卸载后再把焦点还给触发行。紧接着挂载的行内输入框会在十毫秒内
 * 失焦，被当成提交了空名称而消失。与其逐个拦截，不如等菜单真正卸载后再让输入框出现。
 *
 * 用法：菜单项的 onSelect 里调用 afterMenuClose；菜单内容的 onCloseAutoFocus 接到
 * handleMenuCloseAutoFocus 上，它在菜单卸载后触发，是「菜单已不存在」的同步信号。
 * 与分组重命名交给右键菜单后的输入框是同一种做法。
 */
export function useMenuClosedFolderDraft() {
  const queued = useRef<(() => void) | null>(null);
  return useMemo(
    () => ({
      afterMenuClose(action: () => void) {
        queued.current = action;
      },
      handleMenuCloseAutoFocus(event: Event) {
        const action = queued.current;
        // 没有排队动作（例如按 Esc 关闭）时保持菜单默认的焦点恢复。
        if (!action) return;
        queued.current = null;
        action();
        // 焦点将交给随后出现的输入框，不再还给触发行。
        event.preventDefault();
      },
    }),
    [],
  );
}

export type MenuClosedFolderDraft = ReturnType<typeof useMenuClosedFolderDraft>;
