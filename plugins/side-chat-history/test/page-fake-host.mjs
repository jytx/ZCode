// 面板页面冒烟测试用的桩：最小 DOM、页面视角的宿主桥（window.zcode）与行查询辅助。
//
// 页面脚本取自构建产物 ui/index.html（按内联顺序执行），不是源文件：用户拿到的就是这份产物，
// 测试它才能同时守住「改了源文件忘了重新构建」这类漂移。
//
// 只实现页面脚本用到的成员，不负责样式与布局。所以「hidden 属性是否真的让元素不可见」这类
// 依赖浏览器渲染的问题在这里测不出来。
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 构建产物里内联的页面脚本，按出现顺序。
 * 源文件里的 `</script` 已被构建脚本转义，不会提前截断。
 */
export const PAGE_SCRIPTS = [
  ...readFileSync(join(PLUGIN_ROOT, "ui/index.html"), "utf8").matchAll(
    /<script>\n([\s\S]*?)\n<\/script>/gu,
  ),
].map((match) => match[1]);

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
 * 把构建产物里的页面脚本跑起来，并挂上宿主桥。
 *
 * 页面脚本跑在独立的 vm context 里：页面自己带一套 window/document，
 * 不污染 Node 的全局，也不用给 Node 补 window。
 *
 * @param {object} options
 * @param {unknown} options.model 视图模型（宿主资源 ui://<pluginId>/state 的内容）
 * @param {Record<string, (args: unknown) => unknown>} [options.tools] 工具实现
 * @returns {Promise<{doc: any, calls: Array<[string, unknown]>}>}
 */
export async function mount(options) {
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
  return { doc, calls };
}

// ---------------------------------------------------------------------------
// 行查询辅助
// ---------------------------------------------------------------------------

/**
 * 取列表里的第 n 行。
 * @param {any} doc
 * @param {number} index
 */
export function rowAt(doc, index) {
  return doc.getElementById("list").children[0].children[index];
}

/**
 * 列表里的行数：列表为空态时没有 ul，行数为 0。
 * @param {any} doc
 * @returns {number}
 */
export function rowCount(doc) {
  const listEl = doc.getElementById("list").children[0];
  return listEl && listEl.tagName === "UL" ? listEl.children.length : 0;
}

/**
 * 收集元素树里的节点标签：元素记标签名，文本节点记 TEXT。
 * @param {any} node
 * @returns {string[]}
 */
export function tagsOf(node) {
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
export function findTag(node, tagName) {
  for (const child of node.children ?? []) {
    if (child.tagName === tagName) return child;
    const found = findTag(child, tagName);
    if (found) return found;
  }
  return null;
}
