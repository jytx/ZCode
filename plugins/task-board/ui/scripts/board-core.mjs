// 看板页的核心：页面状态、getBoard 轮询与全部动作。其余三段（board-chrome 框架、board-cards 卡片、
// board-view 分组渲染）只做渲染与事件分发，动作都经这里发出。
//
// 事实在扩展进程（设计文档第 3 节）：页面每 5 秒读一次 getBoard（13.5），不用订阅；页面不可见时暂停——没有人看
// 就不必读。页面自己的状态（筛选、展开的任务、正在输入或编辑的草稿）与快照分开存放：快照每次整份替换，
// 这些状态不被轮询碰——用户正在输入或编辑的内容不能被刷新冲掉。
// 动作都经 runAction：忙碌键用任务 id，一条任务同一时刻只跑一个动作，重复点击直接忽略。

"use strict";

/** @typedef {import("./common/shared.mjs").TaskView} TaskView */
/** @typedef {import("./common/shared.mjs").BoardSnapshot} BoardSnapshot */
/** @typedef {import("./common/snapshot.mjs").StatusFilter} StatusFilter */
/** @typedef {import("./common/snapshot.mjs").SnapshotBase} SnapshotBase */

/**
 * 看板页自己的状态。快照在 state.snapshot 里，这里只有页面的交互状态。
 * @typedef {object} BoardState
 * @property {"connecting" | "ready" | "failed"} phase failed 只在一次都没读到时出现；之后读失败仍显示上一份快照
 * @property {StatusFilter} statusFilter
 * @property {string} typeFilter 分类的 key；空串表示全部分类
 * @property {Set<string>} expanded 展开着的任务 id
 * @property {{taskId: string, details: string, acceptance: string} | null} editing 正在编辑说明的任务与草稿
 * @property {{type: string, priority: string, parentSessionId: string}} draft 添加任务表单里的三个选择；标题在输入框里
 */

/** 添加任务的入参（13.5 的 addTask）。 @typedef {{parentSessionId: string, type: string, title: string, priority: string}} NewTaskInput */

/**
 * 本文件补挂到 window.__taskBoard 上的成员。写动作成功返回 true，失败时提示条已由 runAction 给出。
 * @typedef {object} BoardCoreApi
 * @property {BoardState} board
 * @property {(snapshot: BoardSnapshot) => TaskView[]} visibleTasks 按当前筛选挑出的任务
 * @property {() => Promise<void>} refresh
 * @property {() => Promise<void>} start 交给启动流程的首次加载：读看板并开始轮询
 * @property {(input: NewTaskInput) => Promise<boolean>} addTask
 * @property {() => Promise<boolean>} scanNow
 * @property {() => Promise<boolean>} requestGrant 请宿主弹出授权对话框
 * @property {(sessionId: string) => Promise<boolean>} openSession
 * @property {(task: TaskView) => Promise<boolean>} refineTask
 * @property {(task: TaskView) => Promise<boolean>} cancelTask
 * @property {(task: TaskView) => Promise<boolean>} reopenTask
 * @property {(task: TaskView) => Promise<boolean>} claimTask
 * @property {(task: TaskView) => Promise<boolean>} resendReport
 * @property {(task: TaskView) => Promise<boolean>} saveEdit
 * @property {(parentSessionId: string) => Promise<boolean>} retryParent
 */

/** 前面几个文件与本文件一起提供的交接对象。 @typedef {SnapshotBase & BoardCoreApi} BoardBase */

(() => {
  const base = /** @type {SnapshotBase} */ (
    /** @type {unknown} */ (Reflect.get(window, "__taskBoard"))
  );
  const {
    state,
    isRecord,
    readString,
    describeError,
    showNotice,
    call,
    expectOk,
    runAction,
    render,
    t,
  } = base;

  /** 轮询间隔（毫秒，设计文档 13.5）。 */
  const POLL_MS = 5000;

  /** @type {BoardState} */
  const board = {
    phase: "connecting",
    statusFilter: "todo",
    typeFilter: "",
    expanded: new Set(),
    editing: null,
    draft: { type: "", priority: "medium", parentSessionId: "" },
  };

  /**
   * 按当前筛选挑出要显示的任务。
   * @param {BoardSnapshot} snapshot
   * @returns {TaskView[]}
   */
  function visibleTasks(snapshot) {
    return base.filterTasks(snapshot, board.statusFilter, board.typeFilter);
  }

  // ---------------------------------------------------------------- 读看板
  /** 是否有一次读取在途；在途期间又来的读取请求记在 again 上，读完后补一次，保证动作之后一定读到最新状态。 */
  let inFlight = false;
  let again = false;

  /**
   * 读一次 getBoard。读失败时保留上一份快照继续显示，只在状态里记下原因（由提示条显示）。
   * @returns {Promise<void>}
   */
  async function loadOnce() {
    try {
      // 用 callRaw：getBoard 返回的不是对象时要报错，不能当成空看板默默显示。
      const snapshot = base.normalizeSnapshot(await base.callRaw("getBoard", {}));
      if (snapshot === null) throw new Error(t("badShape"));
      state.snapshot = snapshot;
      state.loadError = null;
      board.phase = "ready";
    } catch (error) {
      if (board.phase !== "ready") board.phase = "failed";
      state.loadError = describeError(error);
    }
    render();
  }

  /**
   * 读看板。已有一次读取在途时不并发，只记下「读完后还要再读一次」。
   * @returns {Promise<void>}
   */
  async function refresh() {
    if (inFlight) {
      again = true;
      return;
    }
    inFlight = true;
    try {
      do {
        again = false;
        await loadOnce();
      } while (again);
    } finally {
      inFlight = false;
    }
  }

  /** 轮询定时器；页面不可见时清掉，恢复可见时重排。 @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;

  /**
   * 排定下一次轮询。页面不可见时暂停：没有人看，不必每 5 秒读一次。
   * @returns {void}
   */
  function schedulePoll() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (document.visibilityState === "hidden") return;
    timer = setTimeout(() => {
      timer = null;
      void refresh().then(schedulePoll);
    }, POLL_MS);
  }

  /**
   * 交给启动流程的首次加载：读一次看板并开始轮询，之后跟随页面可见性。
   * 首次读取不等页面可见——侧栏标签在后台时打开，也要先把内容备好。
   * @returns {Promise<void>}
   */
  async function start() {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void refresh().then(schedulePoll);
      else if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    });
    await refresh();
    schedulePoll();
  }

  // ---------------------------------------------------------------- 动作
  /**
   * 对一条任务执行一个写工具，成功后重读看板。忙碌键是任务 id：这条任务的其他按钮在途期间都禁用。
   * @param {TaskView} task
   * @param {string} tool 工具名
   * @param {Record<string, unknown>} args 入参
   * @param {() => void} [onDone] 成功后的收尾（退出编辑态、给出提示）
   * @returns {Promise<boolean>}
   */
  function act(task, tool, args, onDone) {
    return runAction(task.id, async () => {
      expectOk(await call(tool, args));
      onDone?.();
      await refresh();
    });
  }

  /**
   * 添加任务。成功后提示新任务的编号并重读看板。
   * @param {NewTaskInput} input
   * @returns {Promise<boolean>}
   */
  function addTask(input) {
    return runAction("add", async () => {
      const data = expectOk(await call("addTask", { ...input }));
      const id = readString(isRecord(data.task) ? data.task.id : null) ?? "";
      showNotice({ level: "info", text: t("taskAdded", { id }) });
      await refresh();
    });
  }

  /**
   * 让扩展立即扫描一轮（合入、对账、认领、汇报），然后重读看板。
   * @returns {Promise<boolean>}
   */
  function scanNow() {
    return runAction("scan", async () => {
      expectOk(await call("scanNow", {}));
      showNotice({ level: "info", text: t("scanStarted") });
      await refresh();
    });
  }

  /**
   * 请宿主弹出授权对话框：还没授权时扩展照常激活，只是会话能力报 not-granted，扫描读不到任何会话。
   * 授权对话框由宿主弹（extension-host.md §18.1 H12），插件只负责发起请求。
   * @returns {Promise<boolean>}
   */
  function requestGrant() {
    return runAction("grant", async () => {
      expectOk(await call("requestGrant", {}));
      await refresh();
    });
  }

  /**
   * 在主窗口打开一个会话：主任务或执行者的子会话。
   * @param {string} sessionId 会话 id
   * @returns {Promise<boolean>}
   */
  function openSession(sessionId) {
    return runAction(`open:${sessionId}`, async () => {
      expectOk(await call("openSession", { sessionId }));
    });
  }

  /**
   * 保存正在编辑的说明。编辑态在工具确认成功后才退出：失败了草稿还在，用户不用重填。
   * @param {TaskView} task
   * @returns {Promise<boolean>}
   */
  function saveEdit(task) {
    const draft = board.editing;
    return act(
      task,
      "updateTask",
      {
        taskId: task.id,
        patch: { details: draft?.details ?? "", acceptance: draft?.acceptance ?? "" },
      },
      () => {
        board.editing = null;
      },
    );
  }

  /**
   * 重试向某个主任务汇报（它的汇报之前无法送达）。
   * @param {string} parentSessionId
   * @returns {Promise<boolean>}
   */
  function retryParent(parentSessionId) {
    return runAction(`parent:${parentSessionId}`, async () => {
      expectOk(await call("retryParent", { parentSessionId }));
      await refresh();
    });
  }

  /** @type {BoardCoreApi} */
  const extra = {
    board,
    visibleTasks,
    refresh,
    start,
    addTask,
    scanNow,
    requestGrant,
    openSession,
    refineTask: (task) => act(task, "refineTask", { taskId: task.id }),
    cancelTask: (task) => act(task, "cancelTasks", { taskIds: [task.id] }),
    reopenTask: (task) => act(task, "reopenTasks", { taskIds: [task.id] }),
    claimTask: (task) => act(task, "claimNow", { taskId: task.id }),
    resendReport: (task) =>
      act(task, "resendReport", { taskIds: [task.id] }, () =>
        showNotice({ level: "info", text: t("resendDone") }),
      ),
    saveEdit,
    retryParent,
  };
  Object.assign(base, extra);
})();
