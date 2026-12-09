// 辅助对话历史面板页面的「视图」部分：DOM 渲染与事件分发。
//
// 构建时（scripts/build-panel.mjs）紧随 panel-core.mjs 内联进 ui/index.html。
// core 暴露状态、纯函数与宿主桥（window.__rt），这里负责把它们画出来，并把交互转回 core。
//
// 分成两个文件是为了各自不超过 300 行；core 不 import 这里，靠 setRender 交接渲染函数。
"use strict";
(() => {
  const rt = window.__rt;
  const { state, t, filterItems } = rt;

  /** 取页面元素。 @param {string} id @returns {HTMLElement} */
  const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

  // ---------------------------------------------------------------- DOM 构造
  /**
   * 建一个元素。
   * @param {string} tag
   * @param {string} className
   * @param {string} [text]
   * @returns {HTMLElement}
   */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    // 只用 textContent 写入内容，标题等来自任务数据也不需要转义。
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /**
   * 把 Markdown 片段渲染成 DOM 节点并挂到容器里。
   *
   * 片段是扩展进程解析好的结构（见 extension/markdown.mjs），这里只做「种类 → 标签」映射。
   * 全程用 createElement + textContent，不用 innerHTML：正文来自模型输出，
   * 即便扩展进程做了转义，页面也不该有把任意字符串当 HTML 解析的路径。
   *
   * @param {HTMLElement} container
   * @param {readonly import("./panel-core.mjs").InlineSegment[]} segments
   */
  function renderSegments(container, segments) {
    for (const segment of segments) {
      switch (segment.kind) {
        case "strong":
          container.appendChild(el("strong", "", segment.text));
          break;
        case "em":
          container.appendChild(el("em", "", segment.text));
          break;
        case "strike":
          container.appendChild(el("s", "", segment.text));
          break;
        case "code":
          container.appendChild(el("code", "", segment.text));
          break;
        case "link":
          // 链接只保留可见文字：沙箱页面里的链接不由插件控制跳转行为，
          // 给它一个不可点的标签比做成看起来能点却点不动更诚实。
          container.appendChild(el("span", "", segment.text));
          break;
        default:
          container.appendChild(document.createTextNode(segment.text));
          break;
      }
    }
  }

  /**
   * 空态：标题 + 可选说明 + 可选动作按钮。
   * @param {HTMLElement} container
   * @param {string} title
   * @param {string} [hint]
   * @param {string} [actionLabel]
   * @param {(() => void) | null} [onAction]
   */
  function renderEmpty(container, title, hint, actionLabel, onAction) {
    const box = el("div", "state");
    box.appendChild(el("strong", "", title));
    if (hint) box.appendChild(el("span", "", hint));
    if (actionLabel && onAction) {
      const button = el("button", "btn btn-primary", actionLabel);
      button.type = "button";
      button.addEventListener("click", onAction);
      box.appendChild(button);
    }
    container.appendChild(box);
  }

  // ---------------------------------------------------------------- 渲染
  function render() {
    const model = state.model;
    const currentCount = model?.counts?.current ?? 0;
    const totalCount = model?.counts?.total ?? 0;
    $("tab-current").textContent =
      currentCount > 0 ? `${t("tabCurrent")} (${currentCount})` : t("tabCurrent");
    $("tab-all").textContent = totalCount > 0 ? `${t("tabAll")} (${totalCount})` : t("tabAll");
    $("tab-current").setAttribute("aria-pressed", String(state.scope === "current"));
    $("tab-all").setAttribute("aria-pressed", String(state.scope === "all"));
    $("search").placeholder = t("search");
    $("include-empty-label").textContent = t("includeEmpty");
    $("refresh").textContent = t("refresh");
    if (model) $("include-empty").checked = Boolean(model.includeEmpty);

    const notice = $("notice");
    const noticeAction = $("notice-action");
    if (state.notice) {
      notice.hidden = false;
      $("notice-text").textContent = state.notice.text;
      noticeAction.hidden = !state.notice.grant;
      noticeAction.textContent = t("grant");
    } else {
      notice.hidden = true;
    }

    const list = $("list");
    list.textContent = "";

    if (!model || model.phase === "loading") {
      $("count").textContent = "";
      renderEmpty(list, t("loading"));
      return;
    }
    if (model.phase === "error") {
      $("count").textContent = "";
      if (model.errorCode === "not-granted") {
        renderEmpty(list, t("needGrant"), "", t("grant"), () => void rt.requestGrant());
      } else {
        renderEmpty(
          list,
          t("loadFailed", { code: model.errorCode ?? "unknown" }),
          "",
          t("retry"),
          () => void rt.call("refresh", {}),
        );
      }
      return;
    }

    const items = filterItems(model.items ?? []);
    $("count").textContent = t("count", { n: String(items.length) });

    if (items.length === 0) {
      if (state.query.trim()) {
        renderEmpty(list, t("noMatch"));
      } else if (state.scope === "current" && !model.focusedSessionId) {
        renderEmpty(list, t("emptyCurrentTitle"), t("noDraftSession"), t("tabAll"), () => {
          state.scope = "all";
          state.userPickedScope = true;
          render();
        });
      } else if (state.scope === "current") {
        renderEmpty(list, t("emptyCurrentTitle"), t("emptyCurrentHint"));
      } else {
        renderEmpty(list, t("emptyAllTitle"), t("emptyAllHint"));
      }
      return;
    }

    const listEl = el("ul", "");
    for (const item of items) {
      listEl.appendChild(renderRow(item));
    }
    list.appendChild(listEl);
  }

  /**
   * 渲染一行：标题与预览按 Markdown 片段渲染，元信息与操作按钮在下面。
   * @param {import("./panel-core.mjs").Item} item
   * @returns {HTMLElement}
   */
  function renderRow(item) {
    const opening = state.openingId === item.childSessionId;
    const row = el("li", opening ? "row opening" : "row");
    row.tabIndex = 0;

    const body = el("div", "row-body");
    const title = el("div", "row-title md");
    renderSegments(title, item.titleSegments ?? []);
    body.appendChild(title);

    if (item.previewSegments && item.previewSegments.length > 0) {
      const preview = el("div", "row-preview md");
      renderSegments(preview, item.previewSegments);
      body.appendChild(preview);
    }

    const meta = el("div", "row-meta");
    if (state.scope === "all") {
      meta.appendChild(el("span", "row-parent", item.parentTitle));
      meta.appendChild(el("span", "pill", item.workspaceLabel));
    }
    meta.appendChild(el("span", "", t("msgCount", { n: String(item.visibleMessageCount) })));
    meta.appendChild(el("span", "", item.timeText));
    body.appendChild(meta);

    const action = el("button", "btn", opening ? t("opening") : t("open"));
    action.type = "button";
    action.addEventListener("click", (event) => {
      event.stopPropagation();
      void rt.openSideChat(item);
    });

    row.appendChild(body);
    row.appendChild(action);
    row.addEventListener("click", () => void rt.openSideChat(item));
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        void rt.openSideChat(item);
      }
    });
    return row;
  }

  // ---------------------------------------------------------------- 启动
  /** 绑定控件事件，然后启动宿主桥。 */
  function start() {
    $("tab-current").addEventListener("click", () => {
      state.scope = "current";
      state.userPickedScope = true;
      render();
    });
    $("tab-all").addEventListener("click", () => {
      state.scope = "all";
      state.userPickedScope = true;
      render();
    });
    $("search").addEventListener("input", (event) => {
      state.query = /** @type {HTMLInputElement} */ (event.target).value;
      render();
    });
    $("include-empty").addEventListener("change", (event) => {
      void rt.call("refresh", {
        includeEmpty: Boolean(/** @type {HTMLInputElement} */ (event.target).checked),
      });
    });
    $("refresh").addEventListener("click", () => void rt.call("refresh", {}));
    $("notice-action").addEventListener("click", () => void rt.requestGrant());
    rt.setRender(render);
    void rt.boot();
  }
  start();
})();
