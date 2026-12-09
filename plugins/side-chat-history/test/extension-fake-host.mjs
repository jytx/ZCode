// 扩展入口冒烟测试用的桩：mock 的扩展上下文（宿主注入的 ctx）。
//
// 只实现扩展入口与视图工具用到的成员。宿主返回的条目形状
// （sessions.listSelectionSideChats 的 items）以 docs/plugins/extension-host.md §19 为准，
// 夹具里保留 title / preview 原文，不在桩里做任何加工。
import { activate } from "../extension/index.mjs";

/**
 * 建一个 mock 扩展上下文。
 * @param {object} overrides 覆盖项，没有就传 {}
 * @param {unknown} [overrides.items] sessions.listSelectionSideChats 返回的条目
 * @param {(input: any) => Promise<unknown>} [overrides.onListSelectionSideChats] 覆盖列表查询
 * @param {(input: any) => Promise<unknown>} [overrides.onOpenSession] 覆盖 sessions.openSession
 * @param {(input: any) => Promise<unknown>} [overrides.onOpenSelectionSideChat] 覆盖 workbench.openSelectionSideChat
 * @param {string} [overrides.locale]
 * @param {Array<{sessionId: string, workspace: {workspacePath: string}, isDraft: boolean, focused: boolean}>} [overrides.visibleSessions]
 */
export function createMockContext(overrides) {
  const envListeners = new Set();
  const workbenchListeners = new Set();
  /** @type {Map<string, any>} */
  const registeredViews = new Map();
  const calls = {
    listSelectionSideChats: [],
    openSession: [],
    openSelectionSideChat: [],
    grantRequests: 0,
  };
  let visibleSessions = overrides.visibleSessions ?? [
    {
      sessionId: "parent_1",
      workspace: { workspacePath: "/work/demo" },
      isDraft: false,
      focused: true,
    },
  ];

  const ctx = {
    extension: { id: "side-chat-history", dataPath: "/tmp/side-chat-history" },
    env: {
      async get() {
        return { locale: overrides.locale ?? "zh-CN" };
      },
      onDidChange(listener) {
        envListeners.add(listener);
        return { dispose: () => envListeners.delete(listener) };
      },
    },
    workbench: {
      async visibleSessions() {
        return visibleSessions;
      },
      onDidChange(listener) {
        workbenchListeners.add(listener);
        return { dispose: () => workbenchListeners.delete(listener) };
      },
      async openSelectionSideChat(input) {
        calls.openSelectionSideChat.push(input);
        if (overrides.onOpenSelectionSideChat) {
          return overrides.onOpenSelectionSideChat(input);
        }
      },
    },
    sessions: {
      async listSelectionSideChats(input) {
        calls.listSelectionSideChats.push(input);
        if (overrides.onListSelectionSideChats) {
          return overrides.onListSelectionSideChats(input);
        }
        return { items: overrides.items ?? [] };
      },
      async openSession(input) {
        calls.openSession.push(input);
        if (overrides.onOpenSession) {
          return overrides.onOpenSession(input);
        }
        return { status: "opened" };
      },
    },
    grants: {
      async request() {
        calls.grantRequests += 1;
        return { granted: ["sessions.write"] };
      },
    },
    views: {
      register(viewId, definition) {
        registeredViews.set(viewId, definition);
        return { dispose: () => registeredViews.delete(viewId) };
      },
    },
  };

  return {
    ctx,
    calls,
    registeredViews,
    emitWorkbench(nextSessions) {
      visibleSessions = nextSessions;
      for (const listener of workbenchListeners) {
        listener({ sessions: nextSessions });
      }
    },
  };
}

/**
 * 激活扩展并打开一次视图，返回页面随后会读到的那份视图模型。
 *
 * 走的是真实链路：activate() 注册视图 → onDidOpen 触发拉取 → 页面读 state 资源的 JSON。
 * 契约测试用它把扩展的产出直接喂给页面。
 *
 * @param {ReturnType<typeof createMockContext>} mock
 * @param {(uri: string) => void} onNotify 视图收到变更通知时的回调；不关心时传空函数
 * @returns {Promise<any>}
 */
export async function readViewModelAfterOpen(mock, onNotify) {
  await activate(mock.ctx);
  const viewDef = mock.registeredViews.get("side-chat-history");
  viewDef.onDidOpen({
    id: "inst_contract",
    notify: onNotify,
    onDidClose: () => ({ dispose() {} }),
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  return JSON.parse(viewDef.resources["ui://side-chat-history/state"].read());
}
