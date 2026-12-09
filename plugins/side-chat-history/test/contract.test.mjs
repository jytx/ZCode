// 扩展与页面之间的契约测试：真实扩展产出的视图模型，直接喂给真实的构建产物页面。
//
// 为什么需要它：扩展进程与页面是两份独立更新的代码（页面每次打开视图重读，扩展进程的代码
// 只在进程重启时更新）。两边各测各的、中间用不到一起，就发现不了「页面要的字段扩展没给」
// 这类问题——2026-12-09 的预览与标题消失就是这么来的（页面依赖扩展新产出的片段字段，
// 而扩展进程还在跑旧代码）。这里不手写视图模型夹具，走完整链路。
import { describe, expect, it } from "vitest";
import { createMockContext, readViewModelAfterOpen } from "./extension-fake-host.mjs";
import { findTag, mount, rowAt, tagsOf } from "./page-fake-host.mjs";

/** 宿主 sessions.listSelectionSideChats 返回的条目（docs/plugins/extension-host.md §19 的形状）。 */
const HOST_ITEMS = [
  {
    childSessionId: "child_1",
    parentSessionId: "parent_1",
    parentTitle: "aj-report报表迁移",
    workspace: { workspacePath: "/work/link-front" },
    firstQuestion: "帮我查下3000这个端口现在是谁跑起来的",
    lastMessagePreview:
      "**3000 端口是 link-front 的 Vite 开发服务**，由项目脚本 `scripts/devlocal-vite.sh` 启动。",
    visibleMessageCount: 4,
    createdAt: 1_750_000_000_000,
    updatedAt: 1_750_000_000_000 - 120_000,
  },
  {
    childSessionId: "child_2",
    parentSessionId: "parent_2",
    parentTitle: "另一个主会话",
    workspace: { workspacePath: "/work/other" },
    firstQuestion: "**这个端口**是谁的？",
    visibleMessageCount: 2,
    createdAt: 1_750_000_000_000 - 200_000,
    updatedAt: 1_750_000_000_000 - 60_000,
  },
];

describe("扩展 → 页面 契约", () => {
  it("视图模型只传原文：条目字段固定，不带任何解析结果", async () => {
    // 形状保持稳定，页面才能不依赖扩展进程的版本。要加字段先读 viewModel.mjs 顶部说明。
    const mock = createMockContext({ items: HOST_ITEMS });
    const model = await readViewModelAfterOpen(mock, () => {});
    expect(Object.keys(model.items[0]).sort()).toEqual(
      [
        "childSessionId",
        "isCurrentParent",
        "parentSessionId",
        "parentTitle",
        "preview",
        "timeText",
        "title",
        "updatedAt",
        "visibleMessageCount",
        "workspaceLabel",
      ].sort(),
    );
    expect(model.items[0].title).toBe(HOST_ITEMS[0].firstQuestion);
    expect(model.items[0].preview).toBe(HOST_ITEMS[0].lastMessagePreview);
  });

  it("旧扩展进程产出的视图模型（带片段字段）喂给页面也正常", async () => {
    // 升级过程里两种扩展进程会并存：更新插件后扩展进程还没重启时，它仍在产出带片段字段的旧形状。
    // 页面只认 title / preview 原文，两种形状都要能渲染，不能出现「标题与预览整行消失」。
    const mock = createMockContext({ items: HOST_ITEMS });
    const model = await readViewModelAfterOpen(mock, () => {});
    const legacyModel = {
      ...model,
      items: model.items.map((item) => ({
        ...item,
        titleSegments: [{ kind: "strong", text: item.title }],
        previewSegments: [{ kind: "text", text: item.preview }],
      })),
    };
    const { doc } = await mount({ model: legacyModel });
    const body = rowAt(doc, 0).children[0];
    expect(body.children[0].textContent).toBe(HOST_ITEMS[0].firstQuestion);
    // 预览渲染后是去掉标记的纯文本，节点仍是加粗 + 行内代码。
    expect(body.children[1].textContent).toBe(
      "3000 端口是 link-front 的 Vite 开发服务，由项目脚本 scripts/devlocal-vite.sh 启动。",
    );
    expect(tagsOf(body.children[1])).toEqual(["STRONG", "TEXT", "CODE", "TEXT"]);
  });

  it("真实扩展产出的视图模型喂给真实页面：标题与预览都渲染成富文本", async () => {
    const mock = createMockContext({ items: HOST_ITEMS });
    const model = await readViewModelAfterOpen(mock, () => {});
    const { doc } = await mount({ model });
    // 第二条属于别的主会话：切到「全部对话」范围，两条都在列表里。
    const allTab = doc.getElementById("tab-all");
    allTab.listeners.get("click")[0]({ target: allTab });

    expect(rowAt(doc, 0).children[0].children.map((child) => child.className)).toEqual([
      "row-title md",
      "row-preview md",
      "row-meta",
    ]);
    const [firstTitle, firstPreview] = rowAt(doc, 0).children[0].children;
    expect(firstTitle.textContent).toBe("帮我查下3000这个端口现在是谁跑起来的");
    expect(tagsOf(firstPreview)).toEqual(["STRONG", "TEXT", "CODE", "TEXT"]);
    expect(findTag(firstPreview, "STRONG").textContent).toBe(
      "3000 端口是 link-front 的 Vite 开发服务",
    );
    expect(findTag(firstPreview, "CODE").textContent).toBe("scripts/devlocal-vite.sh");

    // 标题里的加粗同样生效；没有预览的条目只有标题与元信息两行。
    const secondBody = rowAt(doc, 1).children[0];
    expect(tagsOf(secondBody.children[0])).toEqual(["STRONG", "TEXT"]);
    expect(secondBody.children[0].textContent).toBe("这个端口是谁的？");
    expect(secondBody.children.map((child) => child.className)).toEqual([
      "row-title md",
      "row-meta",
    ]);
  });
});
