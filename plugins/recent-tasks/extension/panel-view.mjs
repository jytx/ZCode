// 面板页面的「视图」部分：DOM 渲染与事件分发。
//
// 构建时（scripts/build-panel.mjs）紧随 panel-core.mjs 内联进 ui/index.html。
// core 暴露状态、纯函数与宿主桥（window.__rt），这里负责把它们画出来，并把交互转回 core。
//
// 分成两个文件是为了各自不超过 300 行；core 不 import 这里，靠 setRender 交接渲染函数。
"use strict";
(() => {
  const rt = window.__rt;
  const { state, t, filterTasks } = rt;
  /**
   * 一次最多渲染多少行。
   * 宿主投影有几百行，每行要建七八个 DOM 节点——全量渲染会一次性造出几千个节点，
   * 把主界面的渲染线程占满，表现就是点哪儿都没反应。搜索发生在过滤之后，
   * 命中通常很少，所以这个上限不影响「搜得到」，只影响「一次铺多少」。
   */
  const RENDER_LIMIT = 100;
  /** 时间桶的固定顺序：今天、3 天内、更早。空桶不显示。 */
  const BUCKET_ORDER = ["today", "recent", "older"];
  /**
   * 取一行的时间桶。
   *
   * 正常路径用扩展进程算好的 bucket（扩展进程是旧版本时这个字段还没有）；
   * 旧版本下用行里的更新时间自己算一次兜底，算法与扩展侧一致：本地时区的今天零点，
   * 往前 72 小时算第二档，再早的都算第三档。
   * @param {import("./panel-core.mjs").Task} task
   * @returns {string}
   */
  function bucketOf(task) {
    if (typeof task.bucket === "string") return task.bucket;
    const stamp = Date.parse(task.updatedAt ?? "");
    if (!Number.isFinite(stamp)) return "older";
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayStart = startOfToday.getTime();
    if (stamp >= todayStart) return "today";
    return stamp >= todayStart - 3 * 24 * 60 * 60 * 1000 ? "recent" : "older";
  }
  /**
   * 按时间桶分组，保持桶的固定顺序。
   * @param {import("./panel-core.mjs").Task[]} tasks
   * @returns {{key: string, tasks: import("./panel-core.mjs").Task[]}[]}
   */
  function groupTasks(tasks) {
    /** @type {Map<string, import("./panel-core.mjs").Task[]>} */
    const groups = new Map(BUCKET_ORDER.map((key) => [key, []]));
    for (const task of tasks) {
      const bucket = bucketOf(task);
      const key = BUCKET_ORDER.includes(bucket) ? bucket : "older";
      groups.get(key).push(task);
    }
    return BUCKET_ORDER.map((key) => ({ key, tasks: groups.get(key) })).filter((group) => group.tasks.length > 0);
  }
  /** 取页面元素。 @param {string} id @returns {HTMLElement} */
  const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

  // ---------------------------------------------------------------- DOM 构造
  /** @param {string} tag @param {string} className @param {string | null} text @returns {HTMLElement} */
  function el(tag, className, text) {
    // 只用 textContent 写入内容，标题等来自任务数据也不需要转义。
    return Object.assign(document.createElement(tag), { className, textContent: text });
  }
  /** 一行的小标签：标题旁放状态，次要行放标记。 @param {import("./panel-core.mjs").Task} task */
  function taskTags(task) {
    /** @type {HTMLElement[]} */ const head = [];
    /** @type {HTMLElement[]} */ const meta = [];
    if (task.status === "running") head.push(el("span", "tag tag-info", t("running")));
    if (task.status === "needs_attention") head.push(el("span", "tag tag-warning", t("attention")));
    if (task.pinned) head.push(el("span", "tag", t("pinned")));
    if (task.unseen) meta.push(el("span", "tag tag-new", t("unseen")));
    if (task.lastOpened) meta.push(el("span", "tag", t("lastOpened")));
    if (task.remote) meta.push(el("span", "tag", t("remote")));
    if (task.offline) meta.push(el("span", "tag", t("offline")));
    if (task.timeText) meta.push(el("span", "", task.timeText));
    return { head, meta };
  }

  // ---------------------------------------------------------------- 渲染
  /**
   * 这一行算不算未读。
   *
   * 宿主给了未读标记就用它（精确：宿主在任务后台跑完、用户还没看时写标记）。
   * 发布版宿主不下发这个字段，这时用近似判定：任务已经跑完（不是运行中、不是等处理）、
   * 该工作区上次打开之后它又更新过、而且不是上次看的那一条——即「跑完了没点」。
   * @param {import("./panel-core.mjs").Task} task
   * @returns {boolean}
   */
  function isUnread(task) {
    if (task.unread === true) return true;
    if (task.status !== "idle") return false;
    return task.unseen === true && task.lastOpened !== true;
  }

  /**
   * 行首的状态点：未读是实心蓝点，已读是空心点。
   * 两行（标题、次要信息）都在行首留同样宽的槽位，标题与目录名才左右对齐。
   * @param {import("./panel-core.mjs").Task} task
   * @returns {HTMLElement}
   */
  function renderDotSlot(task) {
    const slot = el("span", "row-dot", null);
    const unread = isUnread(task);
    const mark = el("span", unread ? "dot-unread" : "dot-read", null);
    mark.title = t(unread ? "unread" : "read");
    slot.appendChild(mark);
    return slot;
  }

  /** 渲染一行任务。 @param {import("./panel-core.mjs").Task} task @returns {HTMLLIElement} */
  function renderRow(task) {
    const row = el("li", "row", null);
    row.dataset.sessionId = task.sessionId;
    // 远端任务打不开（app-control 单 Host 绑定，扩展连的是本机 host）：行上记一笔，点击时直接说清。
    if (task.remote) row.dataset.remote = task.offline ? "offline" : "online";
    const tags = taskTags(task);
    const head = el("span", "row-head", null);
    head.appendChild(renderDotSlot(task));
    head.appendChild(el("span", "row-title", task.title || t("untitled")));
    for (const tag of tags.head) head.appendChild(tag);
    const meta = el("span", "row-meta", null);
    // 次要行先放一个等宽的空槽，目录名才和标题左对齐。
    meta.appendChild(el("span", "row-dot", null));
    // 目录名放在次要行开头：跨项目时这是分辨「这条属于哪个项目」的唯一依据。
    if (task.workspaceLabel) meta.appendChild(el("span", "workspace", task.workspaceLabel));
    // 正在打开的行给出等待提示：宿主那边的打开要一秒多，没有反馈像是没点上。
    if (state.openingSessionId === task.sessionId) {
      row.classList.add("opening");
      meta.appendChild(el("span", "tag tag-info", t("opening")));
    }
    for (const tag of tags.meta) meta.appendChild(tag);
    row.append(head, meta);
    return row;
  }
  /** 渲染说明性状态块。 @param {string} title @param {string} [hint] */
  function renderState(title, hint) {
    const block = el("div", "state", null);
    block.appendChild(el("strong", "", title));
    if (hint) block.appendChild(el("span", "", hint));
    $("list").replaceChildren(block);
  }
  /** 提示条。 @param {import("./panel-core.mjs").Notice | null} notice */
  function renderNotice(notice) {
    $("notice").hidden = notice === null;
    $("notice-text").textContent = notice === null ? "" : t(notice.key, notice.values);
    $("notice-action").textContent = t(notice !== null && notice.key === "listFailed" ? "retry" : "grant");
    $("notice-action").hidden = notice === null || notice.grant !== true;
  }
  /**
   * 当前该显示的提示条：操作结果优先；没有操作结果时，列表订阅失败的原因也要说清楚
   * （未授权时用户要在这里看到「授权」按钮）。
   * @returns {import("./panel-core.mjs").Notice | null}
   */
  function currentNotice() {
    if (state.notice !== null) return state.notice;
    const list = state.model?.list;
    if (!list || list.phase !== "failed") return null;
    return list.errorCode === "not-granted"
      ? { key: "needGrant", grant: true }
      : { key: "listFailed", values: { code: list.errorCode ?? "" }, grant: true };
  }
  /** 全量重渲染。输入控件的值不在这里写，避免打断输入。 */
  function render() {
    const model = state.model;
    $("count").textContent = "";
    document.title = t("title");
    document.documentElement.lang = model?.locale?.startsWith("zh") ? "zh-CN" : "en";
    $("heading").textContent = t("title");
    $("grouped-label").textContent = t("grouped");
    $("search").placeholder = t("search");
    $("archived-label").textContent = t("showArchived");
    // 视图模型里的分组开关是权威值（扩展进程存在宿主设置里，关掉面板、重启都保留）。
    // 用户刚勾选、扩展侧还没把设置写回去时，本地值领先于模型：这时不用模型覆盖勾选框，
    // 否则勾选会被弹回去。模型跟上来（值一致）后交还控制权。
    const modelGrouped = model?.grouped === true;
    if (state.grouped === modelGrouped) {
      state.groupedPending = false;
    } else if (!state.groupedPending) {
      state.grouped = modelGrouped;
    }
    $("grouped").checked = state.grouped === true;
    renderNotice(currentNotice());
    if (!model || (model.list.phase === "connecting" && model.counts.total === 0)) { renderState(t("connecting")); return; }
    // 订阅失败（未授权等）：原因和入口都在提示条里，列表区不再显示误导性的空态文案。
    if (model.list.phase === "failed") { $("list").replaceChildren(); return; }
    const tasks = filterTasks(model.flat);
    const visible = tasks.slice(0, RENDER_LIMIT);
    const more = tasks.length - visible.length;
    $("count").textContent =
      t("count", { n: String(tasks.length) }) +
      (more > 0 ? ` · ${t("more", { n: String(more) })}` : "") +
      (model.truncated ? ` · ${t("truncated")}` : "");
    if (tasks.length === 0) {
      renderState(t(model.counts.total === 0 ? "emptyTitle" : "noMatch"), model.counts.total === 0 ? t("emptyHint") : undefined);
      return;
    }
    const list = el("ul", "", null);
    if (state.grouped === true) {
      // 分组视图：组头 + 组内任务行。分组只改变渲染结构，不影响每行的点击行为。
      for (const group of groupTasks(visible)) {
        const item = el("li", "group", null);
        const groupHead = el("div", "group-head", null);
        groupHead.appendChild(el("span", "group-name", t(group.key)));
        groupHead.appendChild(el("span", "group-count", String(group.tasks.length)));
        item.appendChild(groupHead);
        const inner = el("ul", "", null);
        for (const task of group.tasks) inner.appendChild(renderRow(task));
        item.appendChild(inner);
        list.appendChild(item);
      }
    } else {
      for (const task of visible) list.appendChild(renderRow(task));
    }
    $("list").replaceChildren(list);
  }

  // ---------------------------------------------------------------- 事件
  /**
   * 保存分组开关：写进宿主的插件设置，扩展进程负责持久化。
   * 保存失败要如实说，并把勾选框弹回原值（模型里的值才是权威）。
   * @param {boolean} value
   */
  async function saveGrouped(value) {
    let saved = false;
    try {
      // rt.call 已经把工具结果解包成结构化内容，这里不要再解一次。
      const data = await rt.call("setGrouped", { grouped: value });
      saved = data !== null && data.ok === true;
      if (!saved) state.notice = { key: "groupedSaveFailed" };
    } catch {
      state.notice = { key: "groupedSaveFailed" };
    }
    if (!saved) {
      // 没存上：交还控制权，勾选框弹回模型里的值。
      state.groupedPending = false;
      state.grouped = state.model?.grouped === true;
      render();
    }
  }

  /**
   * 列表区的点击：点一行就打开它。
   *
   * 同一时刻只允许一条在打开：宿主那边的打开要一秒多（它每次都要全量读一遍项目树），
   * 连点只会把等待叠加得更久，还会让导航互相顶掉。
   *
   * 远端任务例外：宿主那边必然拒，所以直接说清原因，不发注定失败的调用。
   * @param {MouseEvent} event
   */
  async function onListClick(event) {
    const target = /** @type {HTMLElement} */ (event.target);
    const row = target.closest("[data-session-id]");
    const sessionId = row?.dataset.sessionId;
    if (!sessionId) return;
    const remote = row.dataset.remote;
    if (remote) {
      state.notice = { key: remote === "offline" ? "remoteOffline" : "remoteOnly" };
      render();
      return;
    }
    if (state.openingSessionId === sessionId) return;
    state.openingSessionId = sessionId;
    render();
    try {
      await rt.openTask(sessionId);
    } finally {
      state.openingSessionId = "";
      render();
    }
  }

  // ---------------------------------------------------------------- 启动
  /** 绑定控件与列表事件，然后启动宿主桥。 */
  function start() {
    $("search").addEventListener("input", () => { state.query = $("search").value; render(); });
    $("archived").addEventListener("change", () => { state.showArchived = $("archived").checked; render(); });
    $("grouped").addEventListener("change", () => {
      const value = $("grouped").checked;
      state.grouped = value;
      state.groupedPending = true;
      render();
      void saveGrouped(value);
    });
    $("notice-action").addEventListener("click", async () => {
      try {
        const data = await rt.call("requestGrant", {});
        if (!data.subscribed && (data.code || !data.allowed)) {
          state.notice = { key: data.code ? "grantFailed" : "grantDenied", values: { detail: data.message ?? data.code ?? "" } };
        }
        await rt.reload();
      } catch (error) {
        state.notice = { key: "grantFailed", values: { detail: String(error instanceof Error ? error.message : error) } };
        render();
      }
    });
    $("list").addEventListener("click", (event) => { void onListClick(event); });
    rt.setRender(render);
    void rt.boot();
  }
  start();
})();
