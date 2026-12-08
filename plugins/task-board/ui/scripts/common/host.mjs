// 页面与宿主之间的部分：宿主桥、视图工具调用、动作包装、两个页面共用的渲染工具与启动顺序。
//
// 构建时内联在 shared.mjs、normalize.mjs 之后，把下面的成员补挂到同一个 window.__taskBoard 上。
// 页面只做投影，事实在扩展进程（设计文档第 3 节）：读数据走 getBoard，改数据走各写工具，都经这里转成
// 「成功给数据、失败给一句说明」的统一形态，页面脚本里不用到处 try / catch。
// 类型声明同样写在最外层（原因见 shared.mjs 文件头）。

"use strict";

/** @typedef {import("./shared.mjs").ViewId} ViewId */
/** @typedef {import("./normalize.mjs").NormalizedApi} NormalizedApi */

/**
 * 宿主注入沙箱页面的桥（packages/desktop/src/renderer/src/plugin-sandbox/aliasApi.ts 的 ZcodeAliasApi）
 * 里，页面用到的成员。
 * @typedef {object} HostBridge
 * @property {() => Promise<void>} ready 完成握手
 * @property {(listener: () => void) => () => void} subscribe 宿主状态变化（主题、语言等）时回调
 * @property {"light" | "dark" | null} theme
 * @property {string | null} locale
 * @property {{styles?: {variables?: unknown}} | null} hostContext
 * @property {(name: string, args: Record<string, unknown>) => Promise<ToolResult>} callTool
 */

/** 视图工具的结果，与 MCP 的 CallToolResult 同形。 @typedef {object} ToolResult
 * @property {unknown} content
 * @property {unknown} structuredContent
 * @property {boolean} isError 工具在扩展进程里抛错时为 true，原因在 content 的第一项
 */

/**
 * 本文件补挂到 window.__taskBoard 上的成员。
 * @typedef {object} HostApi
 * @property {(name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>} call
 * @property {(name: string, args: Record<string, unknown>) => Promise<unknown>} callRaw
 * @property {(data: Record<string, unknown>) => Record<string, unknown>} expectOk
 * @property {(key: string, run: () => Promise<void>) => Promise<boolean>} runAction
 * @property {(view: ViewId, load: () => Promise<unknown>) => Promise<void>} boot
 */

/** shared.mjs、normalize.mjs 与本文件一起提供的交接对象；后面的页面脚本按它读取挂载点。 @typedef {NormalizedApi & HostApi} BaseApi */

(() => {
  const base = /** @type {NormalizedApi} */ (
    /** @type {unknown} */ (Reflect.get(window, "__taskBoard"))
  );
  const { state, isRecord, readString, normalizeLocale, describeError, showNotice, t, render } =
    base;

  /**
   * 取宿主桥。沙箱给每个插件页面注入 window.zcode；经这里拿而不用 window.zcode.xxx，
   * 是为了让类型检查不必假设它一定存在：桥缺失时返回 undefined，页面给出提示而不是抛 TypeError。
   * @returns {HostBridge | undefined}
   */
  function bridge() {
    const value = /** @type {unknown} */ (Reflect.get(window, "zcode"));
    return isRecord(value) ? /** @type {HostBridge} */ (value) : undefined;
  }

  /** 工具结果 content 里第一段文字：工具在扩展进程里抛错时，原因（中文说明）放在这里。 @param {Record<string, unknown>} result @returns {string | null} */
  function firstText(result) {
    const first = Array.isArray(result.content) ? result.content[0] : undefined;
    return isRecord(first) ? readString(first.text) : null;
  }

  /**
   * 调一个视图工具，取回结构化数据（设计文档 13.5）。失败有两种形态，都抛出带说明的 Error：
   * - 工具在扩展进程里抛错：宿主按 MCP 约定包成 isError 结果，不变成协议错误
   *   （packages/desktop/src/extension-host/viewServer.ts 的 tools/call 处理）。原因原样抛出，工具负责写成中文；
   * - 桥没连上、工具名不存在等：Promise 直接拒绝，包一层「操作没有完成」。
   *
   * callRaw 不把返回收窄成对象：形状不对（不是对象）时原样交回，由调用方判断。
   * 读看板用 callRaw：getBoard 返回的不是对象时要报错，不能当成空看板默默显示。
   * @param {string} name 工具名
   * @param {Record<string, unknown>} args 入参
   * @returns {Promise<unknown>} structuredContent 原样
   */
  async function callRaw(name, args) {
    const host = bridge();
    if (host === undefined) throw new Error(t("bridgeMissing"));
    /** @type {unknown} */
    let raw;
    try {
      raw = await host.callTool(name, args);
    } catch (error) {
      throw new Error(t("actionFailed", { detail: describeError(error) }));
    }
    const result = isRecord(raw) ? raw : {};
    if (result.isError === true) {
      throw new Error(firstText(result) ?? t("actionNotOk"));
    }
    return result.structuredContent;
  }

  /**
   * 调一个视图工具并把返回收窄成对象：不是对象时给空对象（写工具的返回一定是对象）。
   * @param {string} name 工具名
   * @param {Record<string, unknown>} args 入参
   * @returns {Promise<Record<string, unknown>>}
   */
  async function call(name, args) {
    const raw = await callRaw(name, args);
    return isRecord(raw) ? raw : {};
  }

  /**
   * 核对工具是否报告成功。13.5 的写工具都返回 { ok, ... }：ok 不是 true 就当作失败，
   * 原因取工具给的说明（error 或 message），没有就给一句通用提示。
   * @param {Record<string, unknown>} data 工具返回的结构化数据
   * @returns {Record<string, unknown>} 同一份 data，便于接着读其余字段
   */
  function expectOk(data) {
    if (data.ok === true) return data;
    const reason = readString(data.error) ?? readString(data.message);
    throw new Error(reason === null ? t("actionNotOk") : t("actionFailed", { detail: reason }));
  }

  // ---------------------------------------------------------------- 动作
  /**
   * 执行一个动作：登记忙碌键（期间相关按钮禁用，同一个键的重复点击直接忽略），失败时把说明显示在提示条。
   * 成功与否由返回值告诉调用方，调用方据此决定要不要清空输入。
   * @param {string} key 忙碌键
   * @param {() => Promise<void>} run 动作本身
   * @returns {Promise<boolean>} 动作是否成功
   */
  async function runAction(key, run) {
    if (state.pending.has(key)) return false;
    state.pending.add(key);
    render();
    try {
      await run();
      state.pending.delete(key);
      render();
      return true;
    } catch (error) {
      state.pending.delete(key);
      showNotice({ level: "error", text: describeError(error) });
      return false;
    }
  }

  // ---------------------------------------------------------------- 启动
  /** 当前页面的视图 id：宿主语言变化后要按它重新取文案。 @type {ViewId} */
  let activeView = "board";

  /**
   * 装入 getTexts 的返回：文案逐条判形后记下，并定下界面语言。
   * 语言优先级：工具返回的 locale → 宿主桥的 locale → 中文。
   * @param {Record<string, unknown>} data getTexts 的结构化数据
   */
  function applyTexts(data) {
    /** @type {[string, string][]} */
    const entries = [];
    if (isRecord(data.texts)) {
      for (const [key, value] of Object.entries(data.texts)) {
        if (typeof value === "string") entries.push([key, value]);
      }
    }
    // 用 fromEntries 重建：键来自工具返回，直接赋值时形如 __proto__ 的键会改掉对象的原型。
    state.texts = Object.fromEntries(entries);
    const locale = readString(data.locale) ?? readString(bridge()?.locale) ?? "zh";
    state.locale = normalizeLocale(locale);
    document.documentElement.lang = state.locale === "zh" ? "zh-CN" : "en";
  }

  /**
   * 取当前页面的文案；取不到时清空已装入的文案（界面退回兜底），不影响功能。
   * @returns {Promise<void>}
   */
  async function loadTexts() {
    try {
      applyTexts(await call("getTexts", { view: activeView }));
    } catch {
      applyTexts({});
    }
  }

  /**
   * 跟随宿主：把主题变量写到根元素、切换明暗；语言变了就重新取文案。
   * 宿主在主题、语言变化时回调，握手完成后也会回调一次。
   */
  function onHostChange() {
    const host = bridge();
    const variables = host?.hostContext?.styles?.variables;
    if (isRecord(variables)) {
      for (const [name, value] of Object.entries(variables)) {
        if (typeof value === "string") document.documentElement.style.setProperty(name, value);
      }
    }
    document.documentElement.dataset.theme = host?.theme === "dark" ? "dark" : "light";
    const locale = readString(host?.locale);
    if (locale !== null && normalizeLocale(locale) !== state.locale) {
      void loadTexts().then(() => render());
    }
  }

  /**
   * 页面入口：等宿主握手 → 取文案 → 交给页面自己的首次加载；之后跟随宿主的主题与语言变化。
   * 任何一步失败都只在提示条里说明原因，页面保持可读。
   * @param {ViewId} view 当前页面的视图 id，决定取哪一组文案
   * @param {() => Promise<unknown>} load 页面自己的首次加载（读看板数据）；它的返回值不用，所以不限定
   * @returns {Promise<void>}
   */
  async function boot(view, load) {
    activeView = view;
    render();
    const host = bridge();
    if (host === undefined) {
      state.notice = { level: "error", text: t("bridgeMissing") };
      render();
      return;
    }
    try {
      await host.ready();
      host.subscribe(onHostChange);
      onHostChange();
      await loadTexts();
      await load();
    } catch (error) {
      state.notice = { level: "error", text: t("bridgeFailed", { detail: describeError(error) }) };
      render();
    }
  }

  /** @type {HostApi} */
  const extra = { call, callRaw, expectOk, runAction, boot };
  Object.assign(base, extra);
})();
