// 面板页面的冒烟测试：用最小 DOM 桩驱动构建产物里的页面脚本。
//
// 覆盖：行内 Markdown 渲染成富文本、搜索按纯文本匹配、点击重开、未授权提示。
//
// 夹具里的条目只有 title / preview 原文——这是扩展进程一直在产出的视图模型形状。
// 页面每次打开都从磁盘重读，而扩展进程的代码只在进程重启时更新；页面渲染如果依赖
// 扩展进程新产出的字段，页面更新后、扩展进程重启前这段时间就会缺数据。
import { describe, expect, it } from "vitest";
import { findTag, mount, rowAt, rowCount, tagsOf } from "./page-fake-host.mjs";

const PREVIEW =
  "**3000 端口是 link-front 的 Vite 开发服务**，由项目脚本 `scripts/devlocal-vite.sh` 启动。";

/**
 * 视图模型夹具。
 * @param {object} [options]
 */
function model(options) {
  return {
    locale: "zh-CN",
    strings: {},
    focusedSessionId: "parent_1",
    includeEmpty: false,
    phase: "ready",
    errorCode: null,
    counts: { total: 1, current: 1 },
    items: [
      {
        childSessionId: "child_1",
        parentSessionId: "parent_1",
        parentTitle: "主会话 A",
        workspaceLabel: "project-a",
        title: "帮我查下3000这个端口现在是谁跑起来的",
        preview: PREVIEW,
        visibleMessageCount: 4,
        timeText: "2 分钟前",
        updatedAt: 1_750_000_000_000,
        isCurrentParent: true,
      },
    ],
    ...options,
  };
}

describe("面板页面渲染", () => {
  it("只凭视图模型里的原文，就把行内 Markdown 渲染成富文本节点", async () => {
    // 回归：页面曾经要求扩展进程额外产出片段字段，缺字段时整行预览直接不渲染。
    const { doc } = await mount({ model: model() });
    const row = rowAt(doc, 0);
    const title = row.children[0].children[0];
    expect(title.textContent).toBe("帮我查下3000这个端口现在是谁跑起来的");
    const preview = row.children[0].children[1];
    // 预览渲染成加粗与行内代码节点，界面上不再出现 ** 与反引号源码。
    expect(tagsOf(preview)).toEqual(["STRONG", "TEXT", "CODE", "TEXT"]);
    expect(findTag(preview, "STRONG").textContent).toBe("3000 端口是 link-front 的 Vite 开发服务");
    expect(findTag(preview, "CODE").textContent).toBe("scripts/devlocal-vite.sh");
    expect(preview.textContent).not.toContain("**");
    expect(preview.textContent).not.toContain("`");
  });

  it("标题里的行内 Markdown 同样渲染，没有预览的条目不渲染预览行", async () => {
    const { doc } = await mount({
      model: model({
        items: [{ ...model().items[0], title: "**这个端口**是谁的？", preview: "" }],
      }),
    });
    const body = rowAt(doc, 0).children[0];
    expect(tagsOf(body.children[0])).toEqual(["STRONG", "TEXT"]);
    expect(body.children[0].textContent).toBe("这个端口是谁的？");
    // 没有预览时行内只有标题与元信息两行，不留空的预览行。
    expect(body.children.map((child) => child.className)).toEqual(["row-title md", "row-meta"]);
  });

  it("搜索按纯文本匹配，不受 Markdown 标记影响", async () => {
    const { doc } = await mount({ model: model() });
    const search = doc.getElementById("search");
    // 搜「Vite 开发服务」：原文里这段在 ** ** 内部，纯文本匹配要能命中。
    search.value = "Vite 开发服务";
    search.listeners.get("input")[0]({ target: search });
    expect(rowCount(doc)).toBe(1);
    // 搜一个不存在的关键词：不再有行，只剩空态占位。
    search.value = "不存在的关键词";
    search.listeners.get("input")[0]({ target: search });
    expect(rowCount(doc)).toBe(0);
  });

  it("点击行调用 openSideChat 工具", async () => {
    const { doc, calls } = await mount({
      model: model(),
      tools: {
        openSideChat(args) {
          return { ok: true, echo: args };
        },
      },
    });
    rowAt(doc, 0).dispatch("click");
    await Promise.resolve();
    expect(calls.length).toBe(1);
    expect(calls[0][0]).toBe("openSideChat");
    expect(calls[0][1]).toEqual({ parentSessionId: "parent_1", childSessionId: "child_1" });
  });

  it("未授权时给出授权提示并提供授权按钮", async () => {
    const { doc, calls } = await mount({
      model: model({
        phase: "error",
        errorCode: "not-granted",
        items: [],
        counts: { total: 0, current: 0 },
      }),
      tools: {
        requestGrant() {
          return { ok: true, granted: ["sessions.write"] };
        },
      },
    });
    // 未授权走空态：提示文案与「去授权」按钮都在空态块里，不在顶部通知条里。
    const emptyState = doc.getElementById("list").children[0];
    expect(emptyState.className).toBe("state");
    expect(emptyState.textContent).toContain("授权");
    const grantButton = emptyState.children[emptyState.children.length - 1];
    expect(grantButton.className).toBe("btn btn-primary");
    grantButton.listeners.get("click")[0]({ target: grantButton });
    await Promise.resolve();
    expect(calls.map(([name]) => name)).toEqual(["requestGrant"]);
  });
});
