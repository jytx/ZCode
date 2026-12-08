// 页面共用的渲染工具：按签名更新一块内容、填下拉框、造操作按钮、画顶部的提示条。
//
// 为什么单独成文件：这些工具两个页面都要用（看板页与设置页），但它们不属于「与宿主打交道」那一层
// （host.mjs 管工具调用与动作），也不属于判形（normalize.mjs）。放在两者之间，页面脚本按需取用。
// 关键约定：渲染只改 DOM，不改状态；「内容变了才重画」由签名判断，所以每 5 秒一次的轮询不会打断正在进行的输入。

"use strict";

/** @typedef {import("./host.mjs").BaseApi} HostBase */
/** @typedef {import("./shared.mjs").ParentOption} ParentOption */

/**
 * 本文件补挂到 window.__taskBoard 上的成员。
 * @typedef {object} RenderApi
 * @property {(container: HTMLElement, signature: string, build: () => void) => void} sync
 * @property {(target: HTMLSelectElement, options: [string, string][], selected: string, fallback: string) => void} fillSelect
 * @property {(action: string, label: string, disabled: boolean) => HTMLButtonElement} actionButton
 * @property {() => void} drawNotice
 * @property {(id: string) => HTMLSelectElement} select 取模板里的下拉框
 * @property {(id: string) => HTMLInputElement} input 取模板里的输入框
 * @property {(id: string) => HTMLTextAreaElement} area 取模板里的多行输入框
 * @property {(id: string) => HTMLButtonElement} button 取模板里的按钮
 * @property {(parents: readonly ParentOption[]) => [string, string][]} parentItems 主任务下拉的选项
 */

/** 本文件与前面几个文件一起提供的交接对象。 @typedef {HostBase & RenderApi} RenderBase */

(() => {
  const base = /** @type {HostBase} */ (
    /** @type {unknown} */ (Reflect.get(window, "__taskBoard"))
  );
  const { state, $, el, t } = base;

  // ---------------------------------------------------------------- 模板元素
  // 两个页面都要按 id 取模板元素；各写一份包装会漂移（例如一个页面改了类型另一个没改），所以放在这里共用。

  /**
   * 取模板里的下拉框。
   * @param {string} id
   * @returns {HTMLSelectElement}
   */
  const select = (id) => /** @type {HTMLSelectElement} */ ($(id));

  /**
   * 取模板里的输入框（文本框与复选框都是 input）。
   * @param {string} id
   * @returns {HTMLInputElement}
   */
  const input = (id) => /** @type {HTMLInputElement} */ ($(id));

  /**
   * 取模板里的多行输入框。
   * @param {string} id
   * @returns {HTMLTextAreaElement}
   */
  const area = (id) => /** @type {HTMLTextAreaElement} */ ($(id));

  /**
   * 取模板里的按钮。
   * @param {string} id
   * @returns {HTMLButtonElement}
   */
  const button = (id) => /** @type {HTMLButtonElement} */ ($(id));

  /**
   * 主任务下拉的选项：标题为空时用占位文案，当前焦点会话加上后缀。
   * 看板页的添加表单与设置页的 brief 下拉用的是同一份选项，文字的拼法只在这里一处。
   * @param {readonly ParentOption[]} parents 主任务候选
   * @returns {[string, string][]}
   */
  function parentItems(parents) {
    return parents.map(({ sessionId, title, focused }) => /** @type {[string, string]} */ ([
      sessionId,
      (title === "" ? t("untitledParent") : title) + (focused ? ` · ${t("focusSession")}` : ""),
    ]));
  }

  // ---------------------------------------------------------------- 渲染工具（两个页面共用）
  /**
   * 按「签名」更新一块内容：签名没变就什么都不做（保留节点，焦点与输入不丢），变了才调 build 重画。
   * 每次渲染都从状态重画，但「重画」不等于「重建」——否则每 5 秒一次的轮询会打断正在进行的输入。
   * @param {HTMLElement} container
   * @param {string} signature
   * @param {() => void} build 把新内容画进 container
   */
  function sync(container, signature, build) {
    if (container.dataset.signature === signature) return;
    container.dataset.signature = signature;
    build();
  }

  /**
   * 填一个下拉框。选项变了才重建——重建会收起用户正打开的下拉。
   * 选项没变时，用户自己选的值只要仍然合法就留着，不按草稿回填：回填会冲掉用户刚选、还没派生的选择
   * （例如用户先选了分类、还没改优先级时，一次重绘就把优先级按草稿改回去了）。
   * @param {HTMLSelectElement} target
   * @param {[string, string][]} options 值与文字
   * @param {string} selected 想选中的值（草稿里的值）
   * @param {string} fallback 草稿里的值不合法时用这个
   */
  function fillSelect(target, options, selected, fallback) {
    const signature = JSON.stringify([options, state.locale]);
    if (target.dataset.signature !== signature) {
      target.dataset.signature = signature;
      target.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
      target.value = options.some(([value]) => value === selected) ? selected : fallback;
      return;
    }
    if (!options.some(([value]) => value === target.value)) {
      target.value = options.some(([value]) => value === selected) ? selected : fallback;
    }
  }

  /**
   * 造一个列表里的操作按钮：动作名写在 data-action 上，点击由外层列表统一分发。
   * @param {string} action
   * @param {string} label
   * @param {boolean} disabled
   * @returns {HTMLButtonElement}
   */
  function actionButton(action, label, disabled) {
    const node = /** @type {HTMLButtonElement} */ (el("button", "btn btn-ghost", label));
    node.type = "button";
    node.dataset.action = action;
    node.disabled = disabled;
    return node;
  }

  /**
   * 画顶部的提示条（两个页面的模板里都有 notice、notice-text、notice-action 三个元素）。
   * 操作结果优先；没有操作结果时，读看板失败的原因也要在这里说清楚，并给一个「重试」入口。
   * 按钮按下之后做什么由各页面决定：这里只把动作名留在按钮的 data-action 上。
   * @returns {void}
   */
  function drawNotice() {
    /** @type {{level: "error" | "info", text: string, action: "close" | "retry"} | null} */
    const failure =
      state.loadError === null
        ? null
        : { level: "error", text: t("loadFailed", { detail: state.loadError }), action: "retry" };
    /** @type {{level: "error" | "info", text: string, action: "close" | "retry"} | null} */
    const notice =
      state.notice === null
        ? failure
        : { level: state.notice.level, text: state.notice.text, action: "close" };
    const line = $("notice");
    line.hidden = notice === null;
    line.classList.toggle("banner-danger", notice?.level === "error");
    line.classList.toggle("banner-info", notice?.level === "info");
    $("notice-text").textContent = notice?.text ?? "";
    const action = /** @type {HTMLButtonElement} */ ($("notice-action"));
    action.textContent = notice === null ? "" : t(notice.action);
    action.hidden = notice === null;
    action.dataset.action = notice?.action ?? "";
  }

  /** @type {RenderApi} */
  const extra = {
    sync,
    fillSelect,
    actionButton,
    drawNotice,
    select,
    input,
    area,
    button,
    parentItems,
  };
  Object.assign(base, extra);
})();
