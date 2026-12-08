// 看板设置页：分类管理、主任务的 brief、整页渲染与事件。运行参数表单与读看板的 load 在 settings-form.mjs，
// 它挂到 window.__taskBoard 上的成员这里直接取用。公共部分（宿主桥、渲染工具、判形）在前面的脚本里。
// 本页不轮询（设置不需要跟着看板实时变）。删除分类分两步：先重新读一次看板再看这个分类下还有没有任务（以最新数据为准），
// 仍有任务的不允许删除；没有任务才进入确认，用户点了「确认」才真正提交。
// 分类名、brief 的文字都来自用户或模型输出，只写进 textContent 与表单控件的 value。

"use strict";

/** @typedef {import("../../core/config.mjs").TaskType} TaskType */
/** @typedef {import("./common/shared.mjs").BoardSnapshot} BoardSnapshot */
/** @typedef {import("./settings-form.mjs").SettingsBase} SettingsBase */

(() => {
  const base = /** @type {SettingsBase} */ (
    /** @type {unknown} */ (Reflect.get(window, "__taskBoard"))
  );
  const {
    state,
    isRecord,
    load,
    renderRanges,
    saveRuntime,
    $,
    el,
    t,
    applyStaticTexts,
    showNotice,
    render,
    call,
    expectOk,
    sync,
    actionButton,
    runAction,
    select,
    input,
    area,
    button,
    parentItems,
    fillSelect,
  } = base;

  /** 待确认删除的分类 key。 @type {string | null} */
  let pendingDelete = null;

  // ---------------------------------------------------------------- 分类管理
  /**
   * 重新读看板；读到后给一条 info 提示。表单不回填：用户没保存的运行参数修改要留着。
   * @param {string} text
   * @returns {Promise<void>}
   */
  async function reloadWithNotice(text) {
    if (await load()) showNotice({ level: "info", text });
  }

  /** 添加分类：把新分类追加到当前分类表后整体提交。 @returns {Promise<boolean>} */
  function addType() {
    return runAction("add-type", async () => {
      const key = input("new-type-key").value.trim();
      const label = input("new-type-label").value.trim();
      if (key === "" || label === "") throw new Error(t("typeRequired"));
      const taskTypes = [...(state.snapshot?.config.taskTypes ?? []), { key, label }];
      expectOk(await call("saveConfig", { patch: { taskTypes } }));
      input("new-type-key").value = "";
      input("new-type-label").value = "";
      await reloadWithNotice(t("typeAdded", { label }));
    });
  }

  /**
   * 删除分类的第一步：重新读看板，这个分类下仍有任务就不允许删除（提示里写明有几个）；没有任务才进入确认。
   * @param {string} key
   * @returns {Promise<boolean>}
   */
  function requestDelete(key) {
    return runAction(`delete-type:${key}`, async () => {
      if (!(await load())) return;
      const snapshot = state.snapshot;
      const count = snapshot === null ? 0 : (base.countTasksByType(snapshot)[key] ?? 0);
      const label = snapshot?.config.taskTypes.find((type) => type.key === key)?.label ?? key;
      if (count > 0) throw new Error(t("typeInUse", { label, n: String(count) }));
      pendingDelete = key;
      render();
    });
  }

  /** 删除分类的第二步：用户点了「确认」，从分类表里去掉它后整体提交。 @returns {Promise<boolean>} */
  function confirmDelete() {
    const key = pendingDelete;
    if (key === null) return Promise.resolve(false);
    return runAction(`delete-type:${key}`, async () => {
      const types = state.snapshot?.config.taskTypes ?? [];
      expectOk(
        await call("saveConfig", {
          patch: { taskTypes: types.filter((type) => type.key !== key) },
        }),
      );
      pendingDelete = null;
      await reloadWithNotice(
        t("typeDeleted", { label: types.find((type) => type.key === key)?.label ?? key }),
      );
    });
  }

  /** 分类列表的一行：标识、显示名、任务数、删除按钮（点击由列表统一分发）。 @param {TaskType} type @param {number} count */
  const typeRow = (type, count) => {
    const row = el("li", "row", null);
    const remove = actionButton("delete-type", t("deleteType"), false);
    remove.dataset.key = type.key;
    row.append(
      el("span", "row-key", type.key),
      el("span", "row-label", type.label),
      el("span", "row-count", t("typeTaskCount", { n: String(count) })),
      remove,
    );
    return row;
  };

  /** 画分类列表、确认条与添加区。列表内容变了才重建（sync）。 @param {BoardSnapshot | null} snapshot */
  function renderTypes(snapshot) {
    const types = snapshot?.config.taskTypes ?? [];
    const counts = snapshot === null ? {} : base.countTasksByType(snapshot);
    const busy = [...state.pending].some((key) => key.startsWith("delete-type:"));
    sync($("type-list"), JSON.stringify([types, counts, busy, state.locale]), () => {
      const rows =
        types.length === 0
          ? [el("li", "empty-row", t("noTypes"))]
          : types.map((type) => typeRow(type, counts[type.key] ?? 0));
      $("type-list").replaceChildren(...rows);
    });
    const target = types.find((type) => type.key === pendingDelete) ?? null;
    $("type-confirm-text").textContent =
      target === null
        ? ""
        : `${t("typeUnused", { label: target.label })} ${t("confirmDeleteType", { label: target.label })}`;
    $("type-confirm").hidden = target === null;
    const max = snapshot?.limits.taskTypeCount?.max ?? null;
    const full = max !== null && types.length >= max;
    $("types-hint").textContent = full ? t("typeLimit", { max: String(max) }) : "";
    $("types-hint").hidden = !full;
    button("add-type").disabled = full || state.pending.has("add-type");
  }

  // ---------------------------------------------------------------- 主任务的 brief
  /** 把下拉框当前所选主任务的 brief 填进两个输入框。先判形：主任务 id 是外部数据，按它取可能取不到自己的条目。 */
  function fillBrief() {
    const sessionId = select("brief-parent").value;
    // 先 hasOwn 再取：主任务 id 是外部数据，按它取可能取到原型链上的成员（id 是 __proto__ 时会取到 Object.prototype）。
    const brief =
      state.snapshot !== null && Object.hasOwn(state.snapshot.briefs, sessionId)
        ? state.snapshot.briefs[sessionId]
        : null;
    const current = isRecord(brief) ? brief : null;
    area("brief-premise").value = current === null ? "" : String(current.premise ?? "");
    area("brief-conclusions").value = current === null ? "" : String(current.conclusions ?? "");
  }

  /**
   * 画主任务下拉（已有主任务加上当前焦点会话）。选中项变了才把它的 brief 填进输入框：选项只是重排、
   * 选中的主任务没变时不动输入框，用户没保存的修改不会丢。
   * @param {BoardSnapshot | null} snapshot
   */
  function renderBrief(snapshot) {
    const parents = snapshot === null ? [] : base.parentOptions(snapshot);
    const items = parentItems(parents);
    const before = select("brief-parent").value;
    fillSelect(select("brief-parent"), items, before, items[0]?.[0] ?? "");
    if (select("brief-parent").value !== before) fillBrief();
    select("brief-parent").disabled = items.length === 0;
    button("save-brief").disabled = items.length === 0 || state.pending.has("save-brief");
    $("brief-hint").textContent = items.length === 0 ? t("noParents") : "";
    $("brief-hint").hidden = items.length !== 0;
  }

  /** 保存所选主任务的 brief。成功后记进本地快照（返回新对象，不改旧的），下拉再切回来时显示的是刚保存的内容。 @returns {Promise<boolean>} */
  function saveBrief() {
    return runAction("save-brief", async () => {
      const parentSessionId = select("brief-parent").value;
      const premise = area("brief-premise").value;
      const conclusions = area("brief-conclusions").value;
      expectOk(await call("saveBrief", { parentSessionId, premise, conclusions }));
      const snapshot = state.snapshot;
      if (snapshot !== null) {
        // 用 fromEntries 重建：主任务 id 是外部数据，对象字面量里形如 __proto__ 的计算键会改掉对象的原型。
        const briefs = Object.fromEntries([
          ...Object.entries(snapshot.briefs),
          [parentSessionId, { premise, conclusions }],
        ]);
        state.snapshot = { ...snapshot, briefs };
      }
      showNotice({ level: "info", text: t("briefSaved") });
    });
  }

  // ---------------------------------------------------------------- 渲染与事件
  /** 画整页：静态文案、提示条、取值范围、分类区、brief 区。运行参数表单的输入框不在这里写。 */
  function renderSettings() {
    applyStaticTexts(document);
    document.title = $("heading").textContent; // 标签页标题跟随页首标题
    base.drawNotice();
    const snapshot = state.snapshot;
    $("settings-state").textContent =
      snapshot === null && state.loadError === null ? t("loading") : "";
    renderRanges(snapshot);
    renderTypes(snapshot);
    renderBrief(snapshot);
    button("save-runtime").disabled = state.pending.has("save-runtime");
    button("save-runtime").textContent = state.pending.has("save-runtime")
      ? t("saving")
      : t("save");
  }

  base.setRender(renderSettings);
  // 外层 form 只为回车提交与原生校验而设：提交被拦下来改走工具，页面自己不导航。
  $("runtime-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void saveRuntime();
  });
  $("type-list").addEventListener("click", (event) => {
    const target =
      event.target instanceof Element ? event.target.closest("[data-action='delete-type']") : null;
    const key = target?.getAttribute("data-key");
    if (key !== null && key !== undefined) void requestDelete(key);
  });
  button("type-confirm-yes").addEventListener("click", () => void confirmDelete());
  button("type-confirm-no").addEventListener("click", () => {
    pendingDelete = null;
    render();
  });
  button("add-type").addEventListener("click", () => void addType());
  select("brief-parent").addEventListener("change", () => {
    fillBrief();
    render();
  });
  button("save-brief").addEventListener("click", () => void saveBrief());
  button("notice-action").addEventListener("click", () => {
    if (state.notice === null && state.loadError !== null) void load();
    else showNotice(null);
  });
  void base.boot("settings", load);
})();
