// 看板页的列表部分：把 board-cards.mjs 建好的分组与卡片按签名复用进列表、处理列表里的点击与键盘，
// 并注册整页渲染、交给启动流程。卡片与展开区的构建在 board-cards.mjs。
//
// 卡片不是每次渲染都重建：reconcile 按签名复用节点，正在编辑的卡片无条件保留——所以每 5 秒一次的轮询
// 不会冲掉用户正在编辑的输入框。分组排序与可用操作的规则在 snapshot.mjs（纯函数），这里只负责装起来。
// 任务标题、详细说明、汇报文本都来自模型输出，全部经 el() 的 textContent 写入。

"use strict";

/** @typedef {import("./common/shared.mjs").TaskView} TaskView */
/** @typedef {import("./common/shared.mjs").ParentView} ParentView */
/** @typedef {import("./common/shared.mjs").BoardSnapshot} BoardSnapshot */
/** @typedef {import("./common/projection.mjs").TaskGroup} TaskGroup */
/** @typedef {import("./board-cards.mjs").CardsBase} CardsBase */

(() => {
  const base = /** @type {CardsBase} */ (
    /** @type {unknown} */ (Reflect.get(window, "__taskBoard"))
  );
  const {
    state,
    board,
    isRecord,
    $,
    el,
    t,
    render,
    sync,
    reconcile,
    actionButton,
    buildCard,
    cardSignature,
  } = base;

  /** 读不到主任务信息时的占位：主任务 id 来自任务数据，按它取 parents 可能取不到。 */
  const NO_PARENT = /** @type {ParentView} */ ({ title: "", missing: false, unreachable: false });
  /** 任务上的动作名 → board-core 里对应的写动作。「编辑说明」不改看板，在点击处理里单独做。 */
  const TASK_ACTIONS = /** @type {Record<string, (task: TaskView) => Promise<boolean>>} */ ({
    refine: base.refineTask,
    claim: base.claimTask,
    cancel: base.cancelTask,
    reopen: base.reopenTask,
    resend: base.resendReport,
    "save-edit": base.saveEdit,
  });

  /** 分组的节点缓存（键是主任务 id），以及每个分组里卡片的节点缓存（键是任务 id）。 */
  const groupCache = new Map();
  const cardCaches = new Map();

  // ---------------------------------------------------------------- 卡片与分组
  /** 分组头：主任务标题（点击打开它的会话）、失联与会话读不到的标记、重试按钮、任务数。 */
  const groupHead = (
    /** @type {TaskGroup} */ group,
    /** @type {ParentView} */ parent,
    /** @type {boolean} */ retrying,
  ) => {
    const title = /** @type {HTMLButtonElement} */ (
      el("button", "btn-link group-title", parent.title === "" ? t("untitledParent") : parent.title)
    );
    title.type = "button";
    title.dataset.action = "open-parent";
    title.dataset.sessionId = group.parentSessionId;
    /** @type {HTMLElement[]} */
    const nodes = [title];
    if (parent.unreachable) nodes.push(el("span", "tag tag-danger", t("groupUnreachable")));
    if (parent.missing) nodes.push(el("span", "tag tag-warning", t("parentMissing")));
    // 两种情况都能靠「重试」恢复：它重新读一次主任务的会话信息，标记也就清掉了。
    // 以前只有「汇报无法送达」那一种有按钮，会话读不到时面板上没有任何手动恢复的入口。
    if (parent.unreachable || parent.missing) {
      const retry = actionButton("retry-parent", t("retryParent"), retrying);
      retry.dataset.sessionId = group.parentSessionId;
      nodes.push(retry);
    }
    nodes.push(el("span", "topbar-state", t("taskCount", { n: String(group.tasks.length) })));
    return nodes;
  };

  /** 画一个分组的空壳：只有标题行与卡片列表两个容器，内容各自按签名更新。 */
  const buildGroup = (/** @type {TaskGroup} */ group) => {
    const node = el("section", "group", null);
    node.dataset.parent = group.parentSessionId;
    node.append(el("header", "group-head", null), el("ul", "cards", null));
    cardCaches.set(group.parentSessionId, new Map());
    return node;
  };

  /** 更新一个分组的标题行与卡片。 */
  const renderGroup = (
    /** @type {BoardSnapshot} */ snapshot,
    /** @type {TaskGroup} */ group,
    /** @type {Record<string, string>} */ labels,
  ) => {
    const cached = groupCache.get(group.parentSessionId);
    if (cached === undefined) return;
    const { node } = cached;
    const retrying = state.pending.has(`parent:${group.parentSessionId}`);
    // 先 hasOwn 再取：主任务 id 来自任务数据，按它取 parents 可能取到原型链上的成员
    // （例如 id 是 __proto__ 时会取到 Object.prototype）。
    const known = Object.hasOwn(snapshot.parents, group.parentSessionId);
    const info = known ? snapshot.parents[group.parentSessionId] : null;
    const parent = isRecord(info) ? info : NO_PARENT;
    const head = /** @type {HTMLElement} */ (node.children[0]);
    sync(head, JSON.stringify([parent, group.tasks.length, state.locale, retrying]), () => {
      head.replaceChildren(...groupHead(group, parent, retrying));
    });
    const cache = cardCaches.get(group.parentSessionId) ?? new Map();
    const rows = group.tasks.map((task) => {
      const cached = cache.get(task.id);
      const editing = board.editing?.taskId === task.id;
      // 已经在编辑态的卡片保留节点：输入框里的内容与焦点不能被每 5 秒一次的轮询冲掉。
      // 刚点「编辑说明」的那一次不保留——卡片要重建，编辑表单才会出现在里面。
      const keep = editing && cached !== undefined && cached.node.dataset.editing === "1";
      return { key: task.id, signature: cardSignature(task, labels), keep, data: { task, labels } };
    });
    reconcile(/** @type {HTMLElement} */ (node.children[1]), rows, buildCard, cache);
  };

  /** 画列表：加载态、空态，或分组与卡片。 */
  function renderList() {
    const snapshot = state.snapshot;
    const list = $("list");
    if (snapshot === null) {
      // 一次都没读到：加载中，或者读取失败（原因在提示条里，列表区不重复）。
      list.replaceChildren(
        ...(board.phase === "connecting" ? [el("div", "state", t("loading"))] : []),
      );
      return;
    }
    const labels = base.typeLabelMap(snapshot);
    const groups = base.groupTasks(base.visibleTasks(snapshot));
    if (groups.length === 0) {
      // 看板本来就没有任务，还是筛选后没有：两种空态的说法不同。
      const fresh = snapshot.tasks.length === 0;
      const empty = el("div", "state", null);
      empty.append(el("strong", "", t(fresh ? "emptyTitle" : "noMatch")));
      if (fresh) empty.append(el("span", "", t("emptyHint")));
      list.replaceChildren(empty);
      groupCache.clear();
      cardCaches.clear();
      return;
    }
    reconcile(
      list,
      groups.map((group) => ({
        key: group.parentSessionId,
        signature: "",
        keep: false,
        data: group,
      })),
      buildGroup,
      groupCache,
    );
    for (const key of cardCaches.keys()) {
      if (!groupCache.has(key)) cardCaches.delete(key);
    }
    for (const group of groups) renderGroup(snapshot, group, labels);
  }

  // ---------------------------------------------------------------- 事件
  /** 展开或收起一条任务。 */
  const toggleTask = (/** @type {string} */ taskId) => {
    if (!board.expanded.delete(taskId)) board.expanded.add(taskId);
  };

  /**
   * 列表里的点击：按最近那个带 data-action 的控件分发。会话类动作只认按钮上的 data-session-id；
   * 任务类动作从卡片上的任务 id 找回任务。
   * @param {MouseEvent} event
   */
  function onListClick(event) {
    const origin = event.target instanceof Element ? event.target : null;
    const control = /** @type {HTMLElement | null} */ (origin?.closest("[data-action]") ?? null);
    const action = control?.dataset.action ?? "";
    const sessionId = control?.dataset.sessionId ?? null;
    const taskId = origin?.closest("[data-task-id]")?.getAttribute("data-task-id") ?? null;
    const task =
      taskId === null ? null : (state.snapshot?.tasks.find((item) => item.id === taskId) ?? null);
    if (action === "toggle" && taskId !== null) toggleTask(taskId);
    else if (action === "open-parent" || action === "open-session") {
      if (sessionId !== null) void base.openSession(sessionId);
    } else if (action === "retry-parent") {
      if (sessionId !== null) void base.retryParent(sessionId);
    } else if (action === "cancel-edit") board.editing = null;
    else if (action === "edit" && task !== null) {
      board.editing = { taskId: task.id, details: task.details, acceptance: task.acceptance };
    } else if (task !== null && Object.hasOwn(TASK_ACTIONS, action)) {
      void TASK_ACTIONS[action](task);
    }
    render();
  }

  // ---------------------------------------------------------------- 启动：注册整页的渲染函数并交给启动流程
  base.setRender(() => {
    base.renderChrome();
    renderList();
  });
  $("list").addEventListener("click", onListClick);
  $("list").addEventListener("input", (event) => {
    // 编辑中的输入框：内容实时回写草稿，轮询重绘时草稿不丢。
    const area = event.target instanceof HTMLTextAreaElement ? event.target : null;
    const field = area?.dataset.field;
    if (
      board.editing !== null &&
      area !== null &&
      (field === "details" || field === "acceptance")
    ) {
      board.editing[field] = area.value;
    }
  });
  $("list").addEventListener("keydown", (event) => {
    // 卡片头部是 role=button 的 div：回车与空格也要能展开。
    const head =
      event.target instanceof Element && event.target.hasAttribute("data-action")
        ? event.target
        : null;
    const taskId = head?.closest("[data-task-id]")?.getAttribute("data-task-id") ?? null;
    if (taskId === null || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    toggleTask(taskId);
    render();
  });
  void base.boot("board", base.start);
})();
