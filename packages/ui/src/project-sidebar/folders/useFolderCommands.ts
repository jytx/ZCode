import { useCallback, useMemo } from "react";
import type {
  FolderDropAnchor,
  FolderPreferenceData,
  FolderPreferenceSlice,
} from "@/project-sidebar/folders/contract.js";
import {
  assignProjectToFolder,
  collapsedFolderChain,
  createFolder as createFolderEntry,
  createFolderId,
  deleteFolder,
  renameFolder,
  setFoldersCollapsed,
} from "@/project-sidebar/folders/folders.js";
import {
  moveFolderOrder,
  moveFolderInto,
  placeProjectInFolder,
} from "@/project-sidebar/folders/drag/moves.js";

/**
 * 目录命令：状态仍由侧栏偏好 owner 持有，这里只把变更交给它，不另存一份数据。
 *
 * 命令引用保持稳定，避免目录结构以外的偏好变化穿透目录树与项目行菜单。
 */
export function useFolderCommands(
  data: FolderPreferenceData,
  change: (recipe: (previous: FolderPreferenceData) => FolderPreferenceData) => void,
): FolderPreferenceSlice {
  const { folders, assignments, ungroupedCollapsed } = data;
  const create = useCallback(
    (name: string, parentId: string | null): string => {
      const id = createFolderId();
      change((previous) => ({
        ...previous,
        folders: createFolderEntry(previous.folders, { name, parentId, id }),
      }));
      return id;
    },
    [change],
  );
  const rename = useCallback(
    (id: string, name: string): void => {
      change((previous) => ({ ...previous, folders: renameFolder(previous.folders, id, name) }));
    },
    [change],
  );
  /** 删除目录：子目录提升为同级，目录内项目回到未归类。 */
  const remove = useCallback(
    (id: string): void => {
      change((previous) => ({
        ...previous,
        ...deleteFolder(previous.folders, previous.assignments, id),
      }));
    },
    [change],
  );
  /** 移动项目到目录；folderId 为 null 表示移回未归类。 */
  const assign = useCallback(
    (projectKeyValue: string, folderId: string | null): void => {
      change((previous) => ({
        ...previous,
        assignments: assignProjectToFolder(previous.assignments, projectKeyValue, folderId),
      }));
    },
    [change],
  );
  const setCollapsed = useCallback(
    (id: string, collapsed: boolean): void => {
      change((previous) => ({
        ...previous,
        folders: setFoldersCollapsed(previous.folders, [id], collapsed),
      }));
    },
    [change],
  );
  /** 折叠或展开「未归类」分组；状态没有变化时原样返回，不写入也不触发重渲染。 */
  const setUngroupedCollapsed = useCallback(
    (collapsed: boolean): void => {
      change((previous) =>
        previous.ungroupedCollapsed === collapsed
          ? previous
          : { ...previous, ungroupedCollapsed: collapsed },
      );
    },
    [change],
  );
  /** 展开目录及其全部祖先：折叠目录下的项目行不渲染，定位任务前调用。 */
  const expandChain = useCallback(
    (folderId: string): void => {
      change((previous) => {
        const chain = collapsedFolderChain(previous.folders, folderId);
        // 整条链已展开时原样返回，定位逻辑不会触发多余的目录树重渲染或写入。
        if (chain.length === 0) return previous;
        return { ...previous, folders: setFoldersCollapsed(previous.folders, chain, false) };
      });
    },
    [change],
  );
  // 拖拽移动项目：归属与全局顺序在同一次写回里一起改，不会出现「已换目录但位置还没到」的中间状态。
  const move = useCallback(
    (
      projectKeyValue: string,
      folderId: string | null,
      members: readonly string[],
      anchor: FolderDropAnchor | null,
    ): void => {
      change((previous) =>
        placeProjectInFolder(previous, { projectKeyValue, folderId, members, anchor }),
      );
    },
    [change],
  );
  const reorderFolders = useCallback(
    (
      siblingIds: readonly string[],
      activeId: string,
      overId: string,
      position: "before" | "after",
    ): void => {
      change((previous) => ({
        ...previous,
        folders: moveFolderOrder(previous.folders, siblingIds, activeId, overId, position),
      }));
    },
    [change],
  );
  // 拖动目录落进另一个目录：改父级、排到新父级最后，并展开目标目录让结果可见。
  const moveFolder = useCallback(
    (folderId: string, parentId: string | null): void => {
      change((previous) => {
        const folders = moveFolderInto(previous.folders, folderId, parentId);
        if (folders === previous.folders) return previous;
        const expanded =
          parentId && folders.some((folder) => folder.id === parentId && folder.collapsed)
            ? setFoldersCollapsed(folders, [parentId], false)
            : folders;
        return { ...previous, folders: expanded };
      });
    },
    [change],
  );
  // 对外的切片把目录列表叫作 list：调用处读作 preferences.folders.list，比 folders.folders 清楚。
  return useMemo(
    () => ({
      list: folders,
      assignments,
      ungroupedCollapsed,
      create,
      rename,
      remove,
      assign,
      setCollapsed,
      setUngroupedCollapsed,
      expandChain,
      move,
      reorderFolders,
      moveFolder,
    }),
    [
      folders,
      assignments,
      ungroupedCollapsed,
      create,
      rename,
      remove,
      assign,
      setCollapsed,
      setUngroupedCollapsed,
      expandChain,
      move,
      reorderFolders,
      moveFolder,
    ],
  );
}
