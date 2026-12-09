// 辅助对话历史扩展的运行时逻辑验证：用 mock 的扩展上下文跑通
// 「列出 → 切换范围 → 打开 → 授权」链路。
//
// 断言用 vitest：仓库的工程门禁（scripts/engineering-test-files.json）跑的就是它，
// 与 subtask-panel、task-board 等插件保持同一套写法。
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createMockContext, readViewModelAfterOpen } from "./extension-fake-host.mjs";
import {
  buildSideChatViewModel,
  extractWorkspaceLabel,
  formatRelativeTime,
} from "../extension/viewModel.mjs";

const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

describe("side-chat-history 插件清单与视图模型", () => {
  it("plugin.json 声明 ^1.5.0、sessions.write 以及双入口插槽", async () => {
    const manifest = JSON.parse(
      await readFile(join(PLUGIN_ROOT, ".zcode-plugin", "plugin.json"), "utf8"),
    );
    expect(manifest.extension.engines.zcode).toBe("^1.5.0");
    expect(manifest.extension.grants).toEqual(["sessions.write"]);
    expect(manifest.slots["nav.primary"][0].target.view).toBe("side-chat-history");
    expect(manifest.slots["sidePane.launcher"][0].target.view).toBe("side-chat-history");
  });

  it("清单与 package.json 的版本号一致", async () => {
    // 安装路径带版本号：版本一变，扩展声明才变，扩展进程才会重新加载代码。
    const manifest = JSON.parse(
      await readFile(join(PLUGIN_ROOT, ".zcode-plugin", "plugin.json"), "utf8"),
    );
    const pkg = JSON.parse(await readFile(join(PLUGIN_ROOT, "package.json"), "utf8"));
    expect(pkg.version).toBe(manifest.version);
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
    await readViewModelAfterOpen({ ctx, registeredViews }, () => {});
    const viewDef = registeredViews.get("side-chat-history");

    expect(calls.listSelectionSideChats).toEqual([{ includeEmpty: false, limit: 200 }]);

    const openResult = await viewDef.tools.openSideChat.run({
      parentSessionId: "parent_1",
      childSessionId: "child_1",
    });
    expect(openResult).toEqual({ ok: true });
    expect(calls.openSession).toEqual([]);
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
    await readViewModelAfterOpen({ ctx, registeredViews }, () => {});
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
    const stateBefore = await readViewModelAfterOpen({ ctx, registeredViews }, () => {});
    expect(stateBefore.phase).toBe("error");
    expect(stateBefore.errorCode).toBe("not-granted");

    granted = true;
    const grantResult = await registeredViews.get("side-chat-history").tools.requestGrant.run({});
    expect(grantResult.ok).toBe(true);
    expect(calls.grantRequests).toBe(1);

    const stateAfter = JSON.parse(
      registeredViews.get("side-chat-history").resources["ui://side-chat-history/state"].read(),
    );
    expect(stateAfter.phase).toBe("ready");
    expect(stateAfter.errorCode).toBe(null);
  });

  it("主会话切换时自动重新拉取并通知打开中的视图", async () => {
    const { ctx, calls, registeredViews, emitWorkbench } = createMockContext({});
    const notified = [];
    await readViewModelAfterOpen({ ctx, registeredViews }, (uri) => notified.push(uri));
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
