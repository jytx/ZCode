// 辅助对话历史扩展的运行时逻辑验证：用 mock 的扩展上下文跑通
// 「列出 → 切换范围 → 打开 → 授权」链路。
//
// 断言用 vitest：仓库的工程门禁（scripts/engineering-test-files.json）跑的就是它，
// 与 subtask-panel、task-board 等插件保持同一套写法。
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { activate } from "../extension/index.mjs";
import {
  buildSideChatViewModel,
  extractWorkspaceLabel,
  formatRelativeTime,
} from "../extension/viewModel.mjs";

const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function createMockContext(overrides = {}) {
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

describe("side-chat-history 插件清单与视图模型", () => {
  it("plugin.json 声明 ^1.5.0、sessions.write 以及双入口插槽", async () => {
    const raw = await readFile(join(PLUGIN_ROOT, ".zcode-plugin", "plugin.json"), "utf8");
    const manifest = JSON.parse(raw);
    expect(manifest.name).toBe("side-chat-history");
    expect(manifest.extension.engines.zcode).toBe("^1.5.0");
    expect(manifest.extension.grants).toEqual(["sessions.write"]);
    expect(manifest.slots["nav.primary"][0].target.view).toBe("side-chat-history");
    expect(manifest.slots["sidePane.launcher"][0].target.view).toBe("side-chat-history");
  });

  it("viewModel 正确统计当前对话与全部对话数量，并回退空问题占位文案", () => {
    const now = 1_750_000_000_000;
    const model = buildSideChatViewModel({
      locale: "zh-CN",
      focusedSessionId: "parent_1",
      includeEmpty: true,
      phase: "ready",
      errorCode: null,
      nowMs: now,
      rawItems: [
        {
          childSessionId: "child_1",
          parentSessionId: "parent_1",
          parentTitle: "主会话 A",
          workspace: { workspacePath: "/Users/dev/project-a" },
          firstQuestion: "这个报错是什么原因？",
          lastMessagePreview: "是端口冲突导致的。",
          visibleMessageCount: 4,
          createdAt: now - 300_000,
          updatedAt: now - 120_000,
        },
        {
          childSessionId: "child_2",
          parentSessionId: "parent_2",
          parentTitle: "主会话 B",
          workspace: { workspacePath: "/Users/dev/project-b/" },
          firstQuestion: "",
          visibleMessageCount: 0,
          createdAt: now - 7_200_000,
          updatedAt: now - 7_200_000,
        },
      ],
    });
    expect(model.counts.total).toBe(2);
    expect(model.counts.current).toBe(1);
    expect(model.items[0].isCurrentParent).toBe(true);
    expect(model.items[0].workspaceLabel).toBe("project-a");
    expect(model.items[0].timeText).toBe("2 分钟前");
    expect(model.items[1].isCurrentParent).toBe(false);
    expect(model.items[1].title).toBe("未发送消息的辅助对话");
    expect(extractWorkspaceLabel("/a/b/c/")).toBe("c");
    expect(formatRelativeTime(now - 30_000, now, model.strings)).toBe("刚刚");
  });
});

describe("side-chat-history 扩展交互与重开编排", () => {
  it("同父会话点击直接调用 workbench.openSelectionSideChat，不重复切主会话", async () => {
    const { ctx, calls, registeredViews } = createMockContext({
      items: [
        {
          childSessionId: "child_1",
          parentSessionId: "parent_1",
          parentTitle: "主会话 1",
          workspace: { workspacePath: "/work/demo" },
          firstQuestion: "帮我解释这段代码",
          visibleMessageCount: 2,
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
    });
    await activate(ctx);
    const viewDef = registeredViews.get("side-chat-history");
    expect(viewDef).toBeTruthy();

    const notified = [];
    viewDef.onDidOpen({
      id: "inst_1",
      notify: (uri) => notified.push(uri),
      onDidClose: () => ({ dispose() {} }),
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(calls.listSelectionSideChats.length).toBe(1);
    expect(calls.listSelectionSideChats[0]).toEqual({ includeEmpty: false, limit: 200 });
    expect(notified[0]).toBe("ui://side-chat-history/state");

    const openResult = await viewDef.tools.openSideChat.run({
      parentSessionId: "parent_1",
      childSessionId: "child_1",
    });
    expect(openResult).toEqual({ ok: true });
    expect(calls.openSession.length).toBe(0);
    expect(calls.openSelectionSideChat).toEqual([
      { parentSessionId: "parent_1", childSessionId: "child_1" },
    ]);
  });

  it("跨会话点击时先调用 sessions.openSession 切父会话，再重开右侧辅助对话", async () => {
    const order = [];
    const { ctx, calls, registeredViews } = createMockContext({
      onOpenSession: async (input) => {
        order.push(`parent:${input.sessionId}`);
        return { status: "opened" };
      },
      onOpenSelectionSideChat: async (input) => {
        order.push(`side:${input.parentSessionId}:${input.childSessionId}`);
      },
    });
    await activate(ctx);
    const viewDef = registeredViews.get("side-chat-history");

    const openResult = await viewDef.tools.openSideChat.run({
      parentSessionId: "parent_other",
      childSessionId: "child_9",
    });
    expect(openResult).toEqual({ ok: true });
    expect(calls.openSession).toEqual([{ sessionId: "parent_other" }]);
    expect(order).toEqual(["parent:parent_other", "side:parent_other:child_9"]);
  });

  it("未授权读取失败时返回 errorCode=not-granted，requestGrant 后自动重新加载", async () => {
    let granted = false;
    const { ctx, calls, registeredViews } = createMockContext({
      onListSelectionSideChats: async () => {
        if (!granted) {
          const err = new Error("needs sessions.read");
          err.code = "not-granted";
          throw err;
        }
        return { items: [] };
      },
    });
    await activate(ctx);
    const viewDef = registeredViews.get("side-chat-history");
    viewDef.onDidOpen({
      id: "inst_2",
      notify: () => {},
      onDidClose: () => ({ dispose() {} }),
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    const stateBefore = JSON.parse(viewDef.resources["ui://side-chat-history/state"].read());
    expect(stateBefore.phase).toBe("error");
    expect(stateBefore.errorCode).toBe("not-granted");

    granted = true;
    const grantResult = await viewDef.tools.requestGrant.run({});
    expect(grantResult.ok).toBe(true);
    expect(calls.grantRequests).toBe(1);

    const stateAfter = JSON.parse(viewDef.resources["ui://side-chat-history/state"].read());
    expect(stateAfter.phase).toBe("ready");
    expect(stateAfter.errorCode).toBe(null);
  });

  it("主会话切换时自动重新拉取并通知打开中的视图", async () => {
    const { ctx, calls, registeredViews, emitWorkbench } = createMockContext();
    await activate(ctx);
    const viewDef = registeredViews.get("side-chat-history");
    const notified = [];
    viewDef.onDidOpen({
      id: "inst_3",
      notify: (uri) => notified.push(uri),
      onDidClose: () => ({ dispose() {} }),
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const countBefore = calls.listSelectionSideChats.length;

    emitWorkbench([
      {
        sessionId: "parent_2",
        workspace: { workspacePath: "/work/demo2" },
        isDraft: false,
        focused: true,
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(calls.listSelectionSideChats.length).toBe(countBefore + 1);
    expect(notified.length).toBeGreaterThanOrEqual(2);
  });
});
