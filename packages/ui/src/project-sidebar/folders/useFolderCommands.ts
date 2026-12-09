import { useCallback, useMemo } from "react";
import type { FolderPreferenceSlice, ProjectFolder } from "@/project-sidebar/folders/contract.js";
import {
  assignProjectToFolder,
  collapsedFolderChain,
  createFolder as createFolderEntry,
  createFolderId,
  deleteFolder,
  renameFolder,
  setFoldersCollapsed,
} from "@/project-sidebar/folders/folders.js";

/** 侧栏偏好里与目录有关的切片，与顺序、视图等字段存在同一个偏好对象里。 */
export interface FolderPreferenceData {
  folders: ProjectFolder[];
  /** 项目键 → 目录 id；未出现即未归类。 */
  assignments: Record<string, string>;
}

/**
 * 目录命令：状态仍由侧栏偏好 owner 持有，这里只把变更交给它，不另存一份数据。
 *
 * 命令引用保持稳定，避免目录结构以外的偏好变化穿透目录树与项目行菜单。
 */
export function useFolderCommands(
  data: FolderPreferenceData,
  change: (recipe: (previous: FolderPreferenceData) => FolderPreferenceData) => void,
): FolderPreferenceSlice {
  const { folders, assignments } = data;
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
      change((previous) => deleteFolder(previous.folders, previous.assignments, id));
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
  // 对外的切片把目录列表叫作 list：调用处读作 preferences.folders.list，比 folders.folders 清楚。
  return useMemo(
    () => ({
      list: folders,
      assignments,
      create,
      rename,
      remove,
      assign,
      setCollapsed,
      expandChain,
    }),
    [folders, assignments, create, rename, remove, assign, setCollapsed, expandChain],
  );
}
