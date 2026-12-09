// 面板页面的冒烟测试：用最小 DOM 桩在 Node 里驱动页面脚本。
//
// 覆盖：列表渲染、Markdown 片段渲染成富文本节点、搜索过滤（按纯文本而非源码）、
// 空态与未授权提示、点击重开。
//
// 零依赖：vitest（工程门禁跑的就是它）与 node:vm。桩在本文件内，与页面脚本一起加载。
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/**
 * 页面脚本：core 与 view 两段，按顺序执行（core 先定义 window.__rt）。
 * 与构建产物内联的顺序一致。
 */
const PAGE_SCRIPTS = ["extension/panel-core.mjs", "extension/panel-view.mjs"].map((file) =>
  readFileSync(join(PLUGIN_ROOT, file), "utf8"),
);

/** 页面里带 id 的元素。 */
const PAGE_IDS = [
  "tab-current",
  "tab-all",
  "search",
  "count",
  "include-empty",
  "include-empty-label",
  "refresh",
  "notice",
  "notice-text",
  "notice-action",
  "list",
];

// ---------------------------------------------------------------------------
// DOM 桩
// ---------------------------------------------------------------------------

/**
 * 最小 DOM 桩：只实现页面脚本用到的成员。
 * @param {string[]} ids
 */
function createDocument(ids) {
  const createElement = (tagName) => {
    const element = {
      tagName: String(tagName).toUpperCase(),
      className: "",
      text: "",
      children: [],
      parentNode: null,
      attrs: {},
      dataset: {},
      hidden: false,
      tabIndex: -1,
      title: "",
      lang: "",
      placeholder: "",
      checked: false,
      value: "",
      style: {
        values: {},
        setProperty(name, value) {
          this.values[name] = value;
        },
      },
      /** @type {Map<string, Array<(event: object) => void>>} */
      listeners: new Map(),
      appendChild(child) {
        child.parentNode = element;
        element.children.push(child);
        return child;
      },
      append(...nodes) {
        for (const node of nodes) element.appendChild(node);
      },
      replaceChildren(...nodes) {
        element.children = [];
        element.append(...nodes);
      },
      setAttribute(name, value) {
        element.attrs[name] = String(value);
      },
      addEventListener(type, listener) {
        element.listeners.set(type, [...(element.listeners.get(type) ?? []), listener]);
      },
      /**
       * 触发事件：像真实 DOM 一样沿祖先链冒泡。
       * @param {string} type
       * @param {object} [extra]
       */
      dispatch(type, extra) {
        const event = { target: element, preventDefault() {}, stopPropagation() {}, ...extra };
        let node = element;
        while (node) {
          for (const listener of node.listeners.get(type) ?? []) listener(event);
          node = node.parentNode;
        }
      },
    };
    // textContent：写入时替换子节点；读取时返回自身文字与子节点文字的拼接。
    Object.defineProperty(element, "textContent", {
      get() {
        if (element.children.length > 0) {
          return element.children.map((child) => child.textContent ?? "").join("");
        }
        return element.text;
      },
      set(value) {
        element.text = String(value);
        element.children = [];
      },
    });
    return element;
  };

  const byId = new Map();
  for (const id of ids) byId.set(id, createElement("div"));
  return {
    createElement,
    createTextNode(text) {
      return {
        nodeType: "text",
        text: String(text),
        textContent: String(text),
        children: [],
        parentNode: null,
      };
    },
    getElementById(id) {
      return byId.get(id) ?? null;
    },
    documentElement: createElement("html"),
  };
}

// ---------------------------------------------------------------------------
// 宿主桥桩
// ---------------------------------------------------------------------------

/**
 * 加载页面脚本并挂上宿主桥。
 *
 * 页面脚本跑在独立的 vm context 里：页面自己带一套 window/document，
 * 不污染 Node 的全局，也不用给 Node 补 window。
 *
 * @param {object} options
 * @param {unknown} options.model 视图模型
 * @param {Record<string, (args: unknown) => unknown>} [options.tools] 工具实现
 */
async function mount(options) {
  const doc = createDocument(PAGE_IDS);
  const calls = [];
  const sandbox = {
    document: doc,
    window: {
      zcode: {
        locale: "zh-CN",
        theme: "light",
        hostContext: { styles: { variables: {} } },
        async ready() {},
        subscribe() {},
        async listResources() {
          return { resources: [{ uri: "ui://side-chat-history/state" }] };
        },
        async subscribeResource() {},
        onResourceUpdated() {},
        async readResource() {
          return { contents: [{ text: JSON.stringify(options.model) }] };
        },
        async callTool(name, args) {
          calls.push([name, args]);
          const impl = options.tools?.[name];
          if (!impl) return { structuredContent: { ok: true } };
          return { structuredContent: impl(args) };
        },
      },
    },
    JSON,
    Object,
    Promise,
    Error,
    String,
    Boolean,
    Math,
  };
  sandbox.window.window = sandbox.window;
  sandbox.globalThis = sandbox;
  const context = createContext(sandbox);
  for (const [index, source] of PAGE_SCRIPTS.entries()) {
    runInContext(source, context, { filename: `panel-${index}.mjs` });
  }
  // boot 是异步的（等握手 → 读资源 → 渲染）；让出一个宏任务把微任务链跑完。
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { doc, calls, context };
}

/**
 * 取列表里的第 n 行。
 * @param {any} doc
 * @param {number} index
 */
function rowAt(doc, index) {
  return doc.getElementById("list").children[0].children[index];
}

/**
 * 列表里的行数：列表为空态时没有 ul，行数为 0。
 * @param {any} doc
 * @returns {number}
 */
function rowCount(doc) {
  const list = doc.getElementById("list");
  const listEl = list.children[0];
  return listEl && listEl.tagName === "UL" ? listEl.children.length : 0;
}

/**
 * 收集元素树里的节点标签：元素记标签名，文本节点记 TEXT。
 * @param {any} node
 * @returns {string[]}
 */
function tagsOf(node) {
  const tags = [];
  for (const child of node.children ?? []) {
    tags.push(child.tagName ?? "TEXT");
    tags.push(...tagsOf(child));
  }
  return tags;
}

/**
 * 找到元素树里第一个指定标签的节点。
 * @param {any} node
 * @param {string} tagName
 * @returns {any}
 */
function findTag(node, tagName) {
  for (const child of node.children ?? []) {
    if (child.tagName === tagName) return child;
    const found = findTag(child, tagName);
    if (found) return found;
  }
  return null;
}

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
        titleSegments: [{ kind: "text", text: "帮我查下3000这个端口现在是谁跑起来的" }],
        preview:
          "**3000 端口是 link-front 的 Vite 开发服务**，由项目脚本 `scripts/devlocal-vite.sh` 启动。",
        previewSegments: [
          { kind: "strong", text: "3000 端口是 link-front 的 Vite 开发服务" },
          { kind: "text", text: "，由项目脚本 " },
          { kind: "code", text: "scripts/devlocal-vite.sh" },
          { kind: "text", text: " 启动。" },
        ],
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
  it("渲染列表行，并把 Markdown 片段渲染成富文本节点", async () => {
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
    const calls = [];
    const { doc } = await mount({
      model: model(),
      tools: {
        openSideChat(args) {
          calls.push(args);
          return { ok: true };
        },
      },
    });
    rowAt(doc, 0).dispatch("click");
    await Promise.resolve();
    expect(calls.length).toBe(1);
    expect(calls[0].childSessionId).toBe("child_1");
    expect(calls[0].parentSessionId).toBe("parent_1");
  });

  it("未授权时给出授权提示并提供授权按钮", async () => {
    const calls = [];
    const { doc } = await mount({
      model: model({
        phase: "error",
        errorCode: "not-granted",
        items: [],
        counts: { total: 0, current: 0 },
      }),
      tools: {
        requestGrant() {
          calls.push("requestGrant");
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
    expect(calls).toEqual(["requestGrant"]);
  });
});
