import { withPluginTelemetry } from "@zcode/services";
import { useEffect, useMemo, useRef, useState } from "react";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useScopedPluginManagementStore } from "@/store/pluginManagementStore.js";
import {
  buildStoreItems,
  isItemBusy,
  resolveItemDisplayName,
  type StorePluginItem,
} from "@/settings/pluginStoreListing.js";
import { logger } from "@/logger.js";

/** 启动页「应用插件」区的一个入口：已安装插件的一个 UI 面板。 */
interface LauncherUiPluginEntry {
  pluginId: string;
  surfaceId: string;
  item: StorePluginItem;
}

/**
 * 启动页排序：用户安装与本地声明的插件在前，内置插件随后。
 * 用户组按安装时间倒序（ISO 串的字典序即时间序，缺安装时间的沉底），其余按本地化名称。
 */
function sortLauncherUiPlugins(
  items: readonly StorePluginItem[],
  locale: string,
): StorePluginItem[] {
  const isBuiltin = (item: StorePluginItem): boolean => item.info?.source === "official";
  const compareByName = (left: StorePluginItem, right: StorePluginItem): number =>
    resolveItemDisplayName(left, locale).localeCompare(
      resolveItemDisplayName(right, locale),
      locale,
    );
  return items.toSorted((left, right) => {
    const group = Number(isBuiltin(left)) - Number(isBuiltin(right));
    if (group !== 0) return group;
    if (isBuiltin(left)) return compareByName(left, right);
    const installedAt = (right.installedMeta?.installedAt ?? "").localeCompare(
      left.installedMeta?.installedAt ?? "",
    );
    return installedAt !== 0 ? installedAt : compareByName(left, right);
  });
}

/**
 * 只把已安装且带 UI 面板的插件展开成启动页入口，同一插件的面板相邻。
 * 暂停（当前项目未启用）仍算已安装；缺包与已卸载的内置插件由 installed 排除。
 * 启动页已有内置入口的插件（如「部署」）由调用方传入排除，避免同一面板出现两次。
 */
function buildLauncherUiPlugins(
  items: readonly StorePluginItem[],
  excludedPluginIds: readonly string[],
  locale: string,
): LauncherUiPluginEntry[] {
  const excluded = new Set(excludedPluginIds);
  const listed = items.filter(
    (item) => item.installed && (item.info?.uiSurfaces?.length ?? 0) > 0 && !excluded.has(item.id),
  );
  return sortLauncherUiPlugins(listed, locale).flatMap((item) =>
    (item.info?.uiSurfaces ?? []).map((surface) => ({
      pluginId: item.id,
      surfaceId: surface.id,
      item,
    })),
  );
}

/**
 * 启动页「应用插件」区的展示投影：只列已安装且带面板的插件。
 * 上游按服务端推荐名单曝光未安装插件；自建版不再读取该名单（2026-12-10 修订，
 * 规则见 docs/plugins/plugin-market-interactions-scope.md），发现与安装走「查看所有插件」。
 * 启用继续由现有管理 store 与 CLI 负责，本 hook 不保存安装或启用状态。
 */
export function useRecommendedUiPlugins(target: {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string | null;
  paneId?: string;
  remoteSessionId?: string | null;
  /** 启动页已有内置入口的插件，不在应用插件区重复列出。 */
  excludedPluginIds: readonly string[];
}) {
  const { pluginManagementService: service, pluginUiBridgeService: bridge } = useServices();
  const { locale } = useZCodeIntl();
  const store = useScopedPluginManagementStore(service);
  const state = store();
  const key = JSON.stringify([
    target.workspacePath,
    target.workspaceIdentity,
    target.sessionId,
    target.paneId,
    target.remoteSessionId,
  ]);
  const context = useMemo(() => ({ key, service }), [key, service]);
  const current = useRef<typeof context | null>(context);
  current.current = context;
  const [ready, setReady] = useState<typeof context>();
  const [failure, setFailure] = useState<{
    context: typeof context;
    message: string;
  }>();
  useEffect(() => {
    let active = true;
    current.current = context;
    setReady(undefined);
    if (service && target.sessionId !== null) {
      void store
        .getState()
        .initialize({
          workspacePath: target.workspacePath,
          workspaceIdentity: target.workspaceIdentity,
          pluginService: service,
        })
        .then(() => {
          if (active) setReady(context);
        });
    }
    return () => {
      active = false;
      current.current = null;
    };
  }, [context, service, store, target.workspaceIdentity, target.workspacePath, target.sessionId]);
  const items = ready === context ? buildStoreItems(state) : [];
  const entries = buildLauncherUiPlugins(items, target.excludedPluginIds, locale);
  const isCurrent = () => current.current === context;
  const prepare = async (item: StorePluginItem) => {
    // 读取 store 的即时状态，同插件重复点击被拦截，其他插件不受影响。
    if (!isCurrent() || !service || isItemBusy(item, store.getState())) return;
    setFailure(undefined);
    try {
      const operationService = withPluginTelemetry(service, {
        entry: "recommended_ui",
        client_kind: "desktop",
      });
      const succeeded = await store
        .getState()
        .setEnabled(item.id, true, operationService, "workspace");
      if (!succeeded) {
        const message = store.getState().error;
        if (message && isCurrent()) setFailure({ context, message });
        return;
      }
      // 成功只刷新启用态，不替用户打开面板；旧目标完成也不能打开新会话。
    } catch (error) {
      if (isCurrent()) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn("[plugin-ui] 启动页插件启用失败", { pluginId: item.id, message });
        setFailure({ context, message });
      }
    }
  };
  const resolveSurface = async (pluginId: string, surfaceId: string) => {
    if (!bridge) return null;
    try {
      const surfaces = await bridge.listSurfaces({
        workspacePath: target.workspacePath,
        workspaceIdentity: target.workspaceIdentity,
      });
      if (!isCurrent()) return undefined;
      return (
        surfaces.find((surface) => surface.pluginId === pluginId && surface.id === surfaceId) ??
        null
      );
    } catch (error) {
      if (!isCurrent()) return undefined;
      logger.warn("[plugin-ui] 启动页面板读取失败", { pluginId, message: String(error) });
      return null;
    }
  };
  return {
    entries,
    // 条目只依赖完整市场目录；目录就绪前保持骨架，不提前显示空态。
    loading: target.sessionId !== null && Boolean(service) && ready !== context,
    resolveSurface,
    prepare,
    isBusy: (item: StorePluginItem) => isItemBusy(item, state),
    error: failure?.context === context ? failure.message : null,
  };
}
