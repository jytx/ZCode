// 看板页的框架部分：顶栏（扫描状态与最近一次错误）、筛选栏、添加任务表单、提示条，以及列表要用的节点复用工具。
// 分组在 board-view.mjs，单条任务的卡片在 board-cards.mjs；按签名更新内容的 sync、下拉框与按钮的构造在
// host.mjs（设置页也用）。
//
// 每次渲染都从状态重画，但「重画」不等于「重建」：没变的内容原样保留，正在输入的标题、正打开的下拉都不会被
// 每 5 秒一次的轮询打断。输入框的值不在这里写（只有添加成功后清空标题）；表单里的选择记在 board.draft，
// 渲染时按它回填。

"use strict";

/** @typedef {import("./common/shared.mjs").Priority} Priority */
/** @typedef {import("./common/shared.mjs").BoardSnapshot} BoardSnapshot */
/** @typedef {import("./board-core.mjs").BoardBase} BoardBase */

/**
 * reconcile 的一行：键、签名、要不要无条件保留节点，以及渲染用的数据。
 * @template T
 * @typedef {{key: string, signature: string, keep: boolean, data: T}} Row
 */

/** reconcile 的节点缓存里的一项。 @typedef {{node: HTMLElement, signature: string}} Slot */

/**
 * 本文件补挂到 window.__taskBoard 上的成员。
 * @typedef {object} ChromeApi
 * @property {() => void} renderChrome
 * @property {<T>(container: HTMLElement, rows: Row<T>[], build: (data: T) => HTMLElement,
 *   cache: Map<string, Slot>) => void} reconcile
 * @property {(priority: Priority) => string} priorityLabel
 * @property {(snapshot: BoardSnapshot) => [string, string][]} typeOptions 分类下拉的选项，第一项是「全部分类」
 */

/** 前面几个文件与本文件一起提供的交接对象。 @typedef {BoardBase & ChromeApi} ChromeBase */

(() => {
  const base = /** @type {BoardBase} */ (
    /** @type {unknown} */ (Reflect.get(window, "__taskBoard"))
  );
  const {
    state,
    board,
    SEGMENTS,
    PRIORITIES,
    readChoice,
    $,
    el,
    t,
    applyStaticTexts,
    showNotice,
    render,
    sync,
    fillSelect,
    select,
    input,
    button,
    parentItems,
  } = base;

  /** 优先级的文案键。 */
  const PRIORITY_TEXT = /** @type {Record<Priority, string>} */ ({
    high: "priorityHigh",
    medium: "priorityMedium",
    low: "priorityLow",
  });

  // ---------------------------------------------------------------- 节点复用
  /**
   * 让容器里的子节点与 rows 一致（cache 是上一次的节点缓存，由这里维护）：键相同且签名没变的节点原样留着；
   * 签名变了就重建一个（重建前要把旧节点从 DOM 里去掉，否则新旧两份会同时留在页面上）；
   * 不在 rows 里的节点移除。位置不变的节点不重新插入：移动节点会让里面的输入框失去焦点。
   * @template T
   * @param {HTMLElement} container
   * @param {Row<T>[]} rows 目标列表，顺序即显示顺序
   * @param {(data: T) => HTMLElement} build
   * @param {Map<string, Slot>} cache
   */
  function reconcile(container, rows, build, cache) {
    const used = new Set();
    rows.forEach((row, index) => {
      used.add(row.key);
      const cached = cache.get(row.key);
      let node;
      if (cached !== undefined && (cached.signature === row.signature || row.keep)) {
        node = cached.node;
      } else {
        node = build(row.data);
        cached?.node.remove();
        cache.set(row.key, { node, signature: row.signature });
      }
      if (container.children[index] !== node)
        container.insertBefore(node, container.children[index] ?? null);
    });
    for (const [key, slot] of cache) {
      if (!used.has(key)) {
        slot.node.remove();
        cache.delete(key);
      }
    }
  }

  /** 分类下拉的选项：第一项是「全部分类」（值为空串）。 @param {BoardSnapshot} snapshot @returns {[string, string][]} */
  const typeOptions = (snapshot) => /** @type {[string, string][]} */ ([
    ["", t("allTypes")],
    ...snapshot.config.taskTypes.map(({ key, label }) => [key, label]),
  ]);

  // ---------------------------------------------------------------- 顶栏
  /**
   * 扫描状态的一句话：扫描中 / 下次扫描的时刻 / 尚未扫描。时刻按界面语言显示时分。
   * @param {BoardSnapshot} snapshot
   * @returns {string}
   */
  function scanStateText(snapshot) {
    const scheduler = snapshot.scheduler;
    if (scheduler.running) return t("scanning");
    if (scheduler.nextScanAt === null)
      return scheduler.lastScanAt === null ? t("neverScanned") : "";
    if (scheduler.nextScanAt <= Date.now()) return t("scanOverdue");
    const time = new Date(scheduler.nextScanAt).toLocaleTimeString(
      state.locale === "zh" ? "zh-CN" : "en-US",
      { hour: "2-digit", minute: "2-digit" },
    );
    return t("nextScan", { time });
  }

  // ---------------------------------------------------------------- 筛选栏与添加表单
  /** 画七个状态分段与各自的计数（计数跟随分类筛选，见 snapshot.mjs 的 segmentCounts）。 @param {BoardSnapshot} snapshot */
  function drawSegments(snapshot) {
    const counts = base.segmentCounts(snapshot, board.typeFilter);
    sync(
      $("status-filter"),
      JSON.stringify([[...counts], board.statusFilter, state.locale]),
      () => {
        $("status-filter").replaceChildren(
          ...SEGMENTS.map((segment) => {
            const item = /** @type {HTMLButtonElement} */ (el("button", "segment", null));
            item.type = "button";
            item.dataset.status = segment.key;
            item.setAttribute("aria-pressed", String(segment.key === board.statusFilter));
            item.append(
              el("span", "", t(segment.text)),
              el("span", "segment-count", String(counts.get(segment.key))),
            );
            return item;
          }),
        );
      },
    );
  }

  /**
   * 让添加表单的三个选择落在现有选项上：分类被删、主任务消失时退回第一个；主任务第一次默认取当前焦点会话。
   * 没有主任务或没有分类时无法添加：原因写在表单下面，按钮禁用。
   * @param {BoardSnapshot} snapshot
   */
  function drawComposer(snapshot) {
    const types = snapshot.config.taskTypes.map(
      ({ key, label }) => /** @type {[string, string]} */ ([key, label]),
    );
    const parents = base.parentOptions(snapshot);
    const parentChoices = parentItems(parents);
    const parentIds = parents.map((parent) => parent.sessionId);
    const focusId = snapshot.focusSession?.sessionId ?? "";
    const draft = board.draft;
    if (!types.some(([key]) => key === draft.type)) draft.type = types[0]?.[0] ?? "";
    if (!parentIds.includes(draft.parentSessionId)) {
      draft.parentSessionId = parentIds.includes(focusId) ? focusId : (parentIds[0] ?? "");
    }
    const priorities = PRIORITIES.map((item) => /** @type {[string, string]} */ ([
      item,
      t(PRIORITY_TEXT[item]),
    ]));
    fillSelect(select("new-type"), types, draft.type, draft.type);
    fillSelect(select("new-priority"), priorities, draft.priority, draft.priority);
    fillSelect(select("new-parent"), parentChoices, draft.parentSessionId, draft.parentSessionId);
    const blocked = parentIds.length === 0 ? t("noParent") : types.length === 0 ? t("noTypes") : "";
    $("composer-hint").textContent = blocked;
    $("composer-hint").hidden = blocked === "";
    button("add-task").disabled =
      blocked !== "" || state.pending.has("add") || input("new-title").value.trim() === "";
  }

  /** 画顶栏、筛选栏、添加表单与提示条。还没读到看板时只画不依赖快照的部分。 */
  function renderChrome() {
    applyStaticTexts(document);
    // 标签页标题跟随页首标题：文案取不到时它仍是模板里预置的中文。
    document.title = $("heading").textContent;
    const snapshot = state.snapshot;
    base.drawNotice();
    const lastError = snapshot?.scheduler.lastError ?? "";
    $("scan-state").textContent = snapshot === null ? "" : scanStateText(snapshot);
    $("scan-error").hidden = lastError === "";
    $("scan-error").children[0].textContent =
      lastError === "" ? "" : t("lastError", { detail: lastError });
    button("scan-now").disabled = state.pending.has("scan");
    button("grant").disabled = state.pending.has("grant");
    if (snapshot === null) return;
    drawSegments(snapshot);
    fillSelect(select("type-filter"), typeOptions(snapshot), board.typeFilter, "");
    $("task-count").textContent = t("taskCount", { n: String(base.visibleTasks(snapshot).length) });
    drawComposer(snapshot);
    // 添加在途时按钮换成进行中的说法（静态文案每次渲染都会先写一遍「添加任务」，这里紧接着覆盖）。
    button("add-task").textContent = state.pending.has("add") ? t("adding") : t("newTask");
  }

  // ---------------------------------------------------------------- 事件
  /**
   * 添加任务：标题取输入框，其余三个取下拉框当前的值（表单里的值就是用户看到的，比草稿可靠）。
   * 成功后清空标题；失败时输入原样保留。
   * @returns {Promise<void>}
   */
  async function onAdd() {
    const title = input("new-title").value.trim();
    if (title === "") {
      showNotice({ level: "error", text: t("titleRequired") });
      return;
    }
    const added = await base.addTask({
      parentSessionId: select("new-parent").value,
      type: select("new-type").value,
      title,
      priority: select("new-priority").value,
    });
    if (added) input("new-title").value = "";
  }

  /** 表单里某个下拉框的选择变了：记进草稿并重绘（渲染按草稿回填下拉框，两边始终一致）。 @param {"type" | "priority" | "parentSessionId"} field */
  const onDraftChange = (field) => () => {
    const sources = { type: "new-type", priority: "new-priority", parentSessionId: "new-parent" };
    board.draft[field] = select(sources[field]).value;
    render();
  };

  /** @type {ChromeApi} */
  const extra = {
    renderChrome,
    reconcile,
    priorityLabel: (item) => t(PRIORITY_TEXT[item]),
    typeOptions,
  };
  Object.assign(base, extra);

  // ---------------------------------------------------------------- 事件绑定：提示条按钮按 data-action 分发
  button("scan-now").addEventListener("click", () => void base.scanNow());
  button("grant").addEventListener("click", () => void base.requestGrant());
  $("status-filter").addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("[data-status]") : null;
    const status = readChoice(
      target?.getAttribute("data-status"),
      SEGMENTS.map((segment) => segment.key),
    );
    if (status === null) return;
    board.statusFilter = status;
    render();
  });
  select("type-filter").addEventListener("change", () => {
    board.typeFilter = select("type-filter").value;
    render();
  });
  input("new-title").addEventListener("input", () => render());
  input("new-title").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void onAdd();
    }
  });
  select("new-type").addEventListener("change", onDraftChange("type"));
  select("new-priority").addEventListener("change", onDraftChange("priority"));
  select("new-parent").addEventListener("change", onDraftChange("parentSessionId"));
  button("add-task").addEventListener("click", () => void onAdd());
  button("notice-action").addEventListener("click", () => {
    if ($("notice-action").dataset.action === "retry") void base.refresh();
    else showNotice(null);
  });
})();
