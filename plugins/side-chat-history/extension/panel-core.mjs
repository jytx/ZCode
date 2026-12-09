// 辅助对话历史面板页面的「核心」部分：状态、纯函数与宿主桥。
//
// 构建时（scripts/build-panel.mjs）与 markdown.mjs、panel-view.mjs 一起按顺序内联进 ui/index.html。
// 与 view 分成两个文件是为了各自不超过 300 行：core 管状态与对外调用，view 管 DOM 渲染与事件分发；
// 两块通过 window.__rt 交接，view 用 setRender 注册渲染函数，core 的操作完成后借此重绘。
//
// 约定：相对时间与文案由扩展进程算好（见 extension/viewModel.mjs），这里不重复实现。
// 行内 Markdown 的解析则放在页面里（window.__md，来自 extension/markdown.mjs）：页面每次打开视图
// 都从磁盘重读，而扩展进程的代码只在进程重启时更新；渲染若依赖扩展进程新产出的字段，页面更新后、
// 扩展进程重启前这段时间就会缺数据。所以视图模型只传原文，页面自己解析。
"use strict";
(() => {
  // ---------------------------------------------------------------- 类型
  /** @typedef {{childSessionId: string, parentSessionId: string, parentTitle: string, workspaceLabel: string, title: string, preview: string, visibleMessageCount: number, timeText: string, updatedAt: number, isCurrentParent: boolean}} Item */
  /** @typedef {{strings: Record<string, string>, locale: string, focusedSessionId: string | null, includeEmpty: boolean, phase: string, errorCode: string | null, items: Item[], counts: {total: number, current: number}}} ViewModel */
  /** @typedef {{text: string, grant: boolean}} Notice */

  /** 行内 Markdown 解析器：构建时先于本脚本内联，挂在 window.__md 上。 */
  const md = window.__md;

  // ---------------------------------------------------------------- 状态（唯一来源；渲染只读它）
  const state = {
    /** @type {ViewModel | null} */ model: null,
    scope: "current",
    userPickedScope: false,
    query: "",
    openingId: "",
    /** @type {Notice | null} */ notice: null,
  };
  /** 视图模型资源的 URI，握手后从 resources/list 里找出来。 @type {string | null} */ let stateUri =
    null;

  // ---------------------------------------------------------------- 纯函数
  /**
   * 兜底文案：视图模型还没读到时（例如扩展进程是旧版本），界面也要能显示中文，
   * 而不是一串英文键名。完整文案由扩展进程的视图模型给出，这里只覆盖界面骨架。
   */
  const FALLBACK_STRINGS = {
    zh: {
      tabCurrent: "当前对话",
      tabAll: "全部对话",
      search: "搜索提问内容、父会话或目录",
      includeEmpty: "显示空对话",
      refresh: "刷新",
      open: "打开",
      opening: "打开中…",
      count: "{n} 条辅助对话",
      msgCount: "{n} 条消息",
      loading: "正在读取辅助对话历史…",
      emptyCurrentTitle: "当前对话暂无辅助对话",
      emptyCurrentHint: "在本对话划词提问、使用 /side 或从右侧新建辅助对话后会出现在这里。",
      emptyAllTitle: "还没有保存的辅助对话",
      emptyAllHint: "打开任意主会话发起辅助对话后，这里会自动汇总并支持一键重开。",
      noDraftSession: "当前处于新建草稿页，可切换到「全部对话」查看历史辅助对话。",
      noMatch: "没有匹配的辅助对话",
      needGrant: "需要授予会话权限后才能读取和重开辅助对话。",
      grant: "去授权",
      loadFailed: "读取辅助对话历史失败（{code}）。",
      openFailed: "无法打开该辅助对话：{detail}",
      openParentFailed: "切换到所属主会话失败：{detail}",
      retry: "重试",
    },
    en: {
      tabCurrent: "Current chat",
      tabAll: "All chats",
      search: "Search question, parent chat, or folder",
      includeEmpty: "Show empty",
      refresh: "Refresh",
      open: "Open",
      opening: "Opening…",
      count: "{n} side chats",
      msgCount: "{n} messages",
      loading: "Loading side chat history…",
      emptyCurrentTitle: "No side chats in this conversation",
      emptyCurrentHint: "Start a side chat from selection, /side, or the side pane.",
      emptyAllTitle: "No saved side chats yet",
      emptyAllHint: "Side chats from any conversation will appear here.",
      noDraftSession: "You are on a draft composer. Switch to All chats to browse history.",
      noMatch: "No matching side chats",
      needGrant: "Session permission is required to read and reopen side chats.",
      grant: "Authorize",
      loadFailed: "Failed to load side chat history ({code}).",
      openFailed: "Could not open side chat: {detail}",
      openParentFailed: "Could not switch to parent conversation: {detail}",
      retry: "Retry",
    },
  };

  /** 界面语言归一：locale 以 "zh" 开头用中文，否则英文。 @param {string | null | undefined} raw @returns {"zh" | "en"} */
  function langOf(raw) {
    return typeof raw === "string" && raw.toLowerCase().startsWith("zh") ? "zh" : "en";
  }

  /**
   * 文案模板：{name} 换成 values 里的值。优先用视图模型的文案，其次兜底文案，最后退回键名。
   * @param {string} key
   * @param {Record<string, string>} [values]
   * @returns {string}
   */
  function t(key, values) {
    const locale = state.model?.locale ?? window.zcode?.locale;
    const fallback = FALLBACK_STRINGS[langOf(locale)];
    // 视图模型缺这个键时也要落到页面兜底：旧版扩展进程的文案表比页面少，
    // 直接退回键名会让界面冒出一串英文。
    const template = state.model?.strings?.[key] ?? fallback[key] ?? key;
    return values ? template.replace(/\{(\w+)\}/g, (_match, name) => values[name] ?? "") : template;
  }

  /**
   * 过滤：按当前范围（当前对话 / 全部对话）与关键词筛条目。
   *
   * 关键词匹配的是纯文本而不是 Markdown 源码：用户在界面上看到的是渲染后的文字，
   * 按原文匹配会让「**加粗**」这类标记参与匹配，搜「加粗」反而搜不到。
   * @param {readonly Item[]} items
   * @returns {Item[]}
   */
  function filterItems(items) {
    const scoped = state.scope === "current" ? items.filter((item) => item.isCurrentParent) : items;
    const keyword = state.query.trim().toLowerCase();
    if (!keyword) return scoped;
    return scoped.filter(
      (item) =>
        plainText(item.title).toLowerCase().includes(keyword) ||
        plainText(item.preview ?? "")
          .toLowerCase()
          .includes(keyword) ||
        item.parentTitle.toLowerCase().includes(keyword) ||
        item.workspaceLabel.toLowerCase().includes(keyword),
    );
  }

  /**
   * 把一段行内 Markdown 还原成纯文本（去掉标记符，保留可见文字）。
   * @param {string} markdown
   * @returns {string}
   */
  function plainText(markdown) {
    return md.segmentsToPlainText(md.parseInlineMarkdown(markdown));
  }

  // ---------------------------------------------------------------- 宿主桥
  /** 工具结果里的结构化数据；工具报错（isError）时为 null。 @param {{isError?: boolean, structuredContent?: unknown}} result */
  function readData(result) {
    return result.isError === true ? null : /** @type {any} */ (result.structuredContent ?? null);
  }

  /**
   * 调一个工具；失败抛出，由调用方给出提示。
   * @param {string} name
   * @param {object} args
   * @returns {Promise<any>}
   */
  async function call(name, args) {
    const data = readData(await window.zcode.callTool(name, args));
    if (data === null) throw new Error("tool returned error");
    return data;
  }

  /**
   * 重新读取视图模型。
   * @returns {Promise<void>}
   */
  async function reload() {
    if (!stateUri) return;
    try {
      const result = await window.zcode.readResource(stateUri);
      state.model = JSON.parse(result.contents[0].text);
      if (!state.userPickedScope) {
        state.scope = state.model.focusedSessionId ? "current" : "all";
      }
    } catch (error) {
      state.notice = { text: String(error instanceof Error ? error.message : error), grant: false };
    }
    renderFn();
  }

  /**
   * 打开某个辅助对话：同父会话直接重开，跨会话先切主窗口到父会话。
   * @param {Item} item
   * @returns {Promise<void>}
   */
  async function openSideChat(item) {
    if (state.openingId) return;
    state.openingId = item.childSessionId;
    state.notice = null;
    renderFn();
    try {
      const data = await call("openSideChat", {
        parentSessionId: item.parentSessionId,
        childSessionId: item.childSessionId,
      });
      if (!data.ok) {
        if (data.code === "not-granted") {
          state.notice = { text: t("needGrant"), grant: true };
        } else {
          const key = data.stage === "parent" ? "openParentFailed" : "openFailed";
          state.notice = {
            text: t(key, { detail: data.message ?? data.code ?? "" }),
            grant: false,
          };
        }
      }
    } catch (error) {
      state.notice = {
        text: t("openFailed", { detail: String(error instanceof Error ? error.message : error) }),
        grant: false,
      };
    } finally {
      state.openingId = "";
      renderFn();
    }
  }

  /**
   * 请求授权后重读列表。
   * @returns {Promise<void>}
   */
  async function requestGrant() {
    try {
      await call("requestGrant", {});
      state.notice = null;
      await reload();
    } catch (error) {
      state.notice = { text: String(error instanceof Error ? error.message : error), grant: false };
      renderFn();
    }
  }

  // ---------------------------------------------------------------- 启动
  /** 入口：等宿主握手 → 找到视图模型资源并订阅 → 首次读取。控件事件由 view 绑定。 */
  async function boot() {
    renderFn();
    if (!window.zcode) return;
    try {
      await window.zcode.ready();
      window.zcode.subscribe(applyHost);
      applyHost();
      const listed = await window.zcode.listResources();
      const uris = listed.resources.map((resource) => resource.uri);
      stateUri = uris.find((uri) => uri.endsWith("/state")) ?? null;
      if (stateUri) {
        await window.zcode.subscribeResource(stateUri);
        window.zcode.onResourceUpdated((uri) => {
          if (uri === stateUri) void reload();
        });
        await reload();
      }
    } catch (error) {
      state.notice = { text: String(error instanceof Error ? error.message : error), grant: false };
      renderFn();
    }
  }

  /**
   * 跟随宿主：主题变量、明暗。宿主每次状态变化都会回调。
   * 主题变量写入根元素后要重绘，行内代码的背景色也跟着变。
   */
  function applyHost() {
    const host = window.zcode;
    const variables = host?.hostContext?.styles?.variables ?? {};
    for (const [name, value] of Object.entries(variables)) {
      if (typeof value === "string") document.documentElement.style.setProperty(name, value);
    }
    document.documentElement.dataset.theme = host?.theme === "dark" ? "dark" : "light";
    renderFn();
  }

  /** 渲染函数由 view 注册：core 的操作完成后要重绘，但渲染实现住在 view 里。 @type {() => void} */
  let renderFn = () => {};
  window.__rt = {
    state,
    t,
    filterItems,
    boot,
    call,
    reload,
    openSideChat,
    requestGrant,
    /** @param {() => void} fn */
    setRender(fn) {
      renderFn = fn;
    },
  };
})();
