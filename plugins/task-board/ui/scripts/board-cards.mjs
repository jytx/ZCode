// 看板页的卡片与展开区：一张任务卡片的构建（头部、执行者入口、操作按钮、展开详情与编辑表单）。
// 卡片怎么按签名复用进列表、点击怎么分发在 board-view.mjs；分组排序与可用操作的规则在 snapshot.mjs（纯函数）。
//
// 卡片不是每次渲染都重建：reconcile 按签名复用节点，签名是本文件的 cardSignature——任何一项变了才重建。
// 任务标题、详细说明、汇报文本都来自模型输出，全部经 el() 的 textContent 写入。

"use strict";

/** @typedef {import("./common/shared.mjs").TaskView} TaskView */
/** @typedef {import("./common/shared.mjs").TaskStatus} TaskStatus */
/** @typedef {import("./board-chrome.mjs").ChromeBase} ChromeBase */

/** 画一张卡片要用的数据：任务本身加上分类显示名表。 @typedef {{task: TaskView, labels: Record<string, string>}} CardData */

/**
 * 本文件补挂到 window.__taskBoard 上的成员。
 * @typedef {object} CardsApi
 * @property {(data: CardData) => HTMLElement} buildCard
 * @property {(task: TaskView, labels: Record<string, string>) => string} cardSignature 卡片签名，变了才重建
 */

/** 前面几个文件与本文件一起提供的交接对象。 @typedef {ChromeBase & CardsApi} CardsBase */

(() => {
  const base = /** @type {ChromeBase} */ (
    /** @type {unknown} */ (Reflect.get(window, "__taskBoard"))
  );
  const { state, board, el, t, actionButton, priorityLabel } = base;

  /** 状态的文案键。 */
  const STATUS_TEXT = /** @type {Record<TaskStatus, string>} */ ({
    todo: "statusTodo",
    claiming: "statusClaiming",
    running: "statusRunning",
    blocked: "statusBlocked",
    done: "statusDone",
    failed: "statusFailed",
    canceled: "statusCanceled",
  });

  /** 一张卡片的签名：任务的全部字段、分类显示名、语言、是否展开、是否在编辑、是否有动作在途——任何一项变了才重建。 */
  const cardSignature = (
    /** @type {TaskView} */ task,
    /** @type {Record<string, string>} */ labels,
  ) =>
    JSON.stringify([
      task,
      labels[task.type],
      state.locale,
      board.expanded.has(task.id),
      state.pending.has(task.id),
      board.editing?.taskId === task.id,
    ]);

  // ---------------------------------------------------------------- 展开区
  /** 造一个多行输入框：field 是它在编辑草稿里的字段名，输入时按它回写草稿。 */
  const fieldArea = (
    /** @type {string} */ field,
    /** @type {string} */ label,
    /** @type {string} */ value,
  ) => {
    const area = /** @type {HTMLTextAreaElement} */ (el("textarea", "area", null));
    area.value = value;
    area.rows = 4;
    area.dataset.field = field;
    const wrap = el("label", "field", null);
    wrap.append(el("span", "field-label", label), area);
    return wrap;
  };

  /** 详情里的一节：标题加正文；正文为空时用空态提示。 */
  const section = (
    /** @type {string} */ title,
    /** @type {string} */ text,
    /** @type {string} */ emptyText,
  ) => {
    const wrap = el("div", "field", null);
    const body =
      text === "" ? el("p", "field-text is-empty", emptyText) : el("p", "field-text", text);
    wrap.append(el("span", "field-label", title), body);
    return wrap;
  };

  /** 只读详情：说明与验收标准始终显示；结果与文档更新只对已结束的任务显示；有失败原因时一并列出。 */
  const readOnlyFields = (/** @type {TaskView} */ task) => [
    section(t("details"), task.details, t("detailsEmpty")),
    section(t("acceptance"), task.acceptance, t("acceptanceEmpty")),
    ...(task.status === "done" || task.status === "failed"
      ? [
          section(t("result"), task.resultSummary, t("resultEmpty")),
          section(t("docs"), task.docsNote, t(task.docsReported ? "docsNone" : "docsMissing")),
        ]
      : []),
    ...(task.lastError === "" ? [] : [section(t("taskErrorTitle"), task.lastError, "")]),
  ];

  /** 编辑表单：两个输入框加「保存」「取消」，内容取自草稿而不是任务——草稿才是用户正在写的。 */
  const editFields = (/** @type {TaskView} */ task) => {
    const row = el("div", "card-actions", null);
    row.append(
      actionButton("save-edit", t("saveEdit"), state.pending.has(task.id)),
      actionButton("cancel-edit", t("cancel"), false),
    );
    return [
      fieldArea("details", t("details"), board.editing?.details ?? ""),
      fieldArea("acceptance", t("acceptance"), board.editing?.acceptance ?? ""),
      row,
    ];
  };

  // ---------------------------------------------------------------- 卡片
  /**
   * 画一张卡片，自上而下：头部（编号、分类、优先级、标题、状态）、执行者入口、操作按钮、展开区。
   * 按钮都带 data-action，点击由列表统一分发。
   * @param {CardData} data
   * @returns {HTMLElement}
   */
  function buildCard(data) {
    const { task, labels } = data;
    const editing = board.editing?.taskId === task.id;
    const open = editing || board.expanded.has(task.id);
    const busy = state.pending.has(task.id);
    const card = el("li", "card", null);
    card.dataset.taskId = task.id;
    // 记下这张卡片是不是在编辑态：只有在编辑态的卡片才保留节点（见 board-view.mjs 的 renderGroup keep 判断），
    // 刚点「编辑说明」时卡片要重建，里面才有输入框。
    card.dataset.editing = editing ? "1" : "0";
    const head = el("div", "card-head", null);
    head.dataset.action = "toggle";
    head.tabIndex = 0;
    head.setAttribute("role", "button");
    head.setAttribute("aria-expanded", String(open));
    // 悬停提示说明点头部可以展开或收起；箭头符号本身不表意。
    head.title = t(open ? "collapse" : "expand");
    head.append(
      el("span", "caret", open ? "▾" : "▸"),
      el("span", "task-id", task.id),
      el("span", "tag", Object.hasOwn(labels, task.type) ? labels[task.type] : task.type),
      el("span", `prio prio-${task.priority}`, priorityLabel(task.priority)),
      el("span", "card-title", task.title),
      el("span", `card-status status-${task.status}`, t(STATUS_TEXT[task.status])),
    );
    /** 头部与展开区之间的各行：执行者入口、操作按钮（编辑时不显示）。 @type {HTMLElement[]} */
    const middle = [];
    if (task.assigneeSessionId !== null) {
      const openExecutor = actionButton("open-session", `${t("executor")} · ${t("open")}`, false);
      openExecutor.dataset.sessionId = task.assigneeSessionId;
      const meta = el("div", "card-meta", null);
      meta.append(openExecutor);
      middle.push(meta);
    }
    if (!editing) {
      const actions = base.actionsFor(task);
      const row = el("div", "card-actions", null);
      if (actions.refine !== "none") {
        row.append(
          actionButton(
            "refine",
            actions.refine === "running" ? t("refining") : t("refine"),
            busy || actions.refine === "running",
          ),
        );
      }
      if (actions.edit) row.append(actionButton("edit", t("edit"), busy));
      if (actions.claim) row.append(actionButton("claim", t("claim"), busy));
      if (actions.cancel) row.append(actionButton("cancel", t("cancel"), busy));
      if (actions.resend) row.append(actionButton("resend", t("resend"), busy));
      if (actions.reopen) row.append(actionButton("reopen", t("reopen"), busy));
      middle.push(row);
    }
    const body = el("div", "card-body", null);
    body.hidden = !open;
    body.append(...(editing ? editFields(task) : readOnlyFields(task)));
    card.append(head, ...middle, body);
    return card;
  }

  /** @type {CardsApi} */
  const extra = { buildCard, cardSignature };
  Object.assign(base, extra);
})();
