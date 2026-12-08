// 扩展入口：激活时装配，停用时收尾。
//
// 激活做四件事（设计文档 13.4、13.5、13.7）：
// 1. 读配置与看板（事实源在插件数据目录，见设计文档第 3 节）；
// 2. 建调度器并启动：它按配置的间隔定时扫描，看板由它独占（看板只有一个写者）；
// 3. 注册两个视图：看板与看板设置，entry 分别是 ./ui/board.html 与 ./ui/settings.html，共用一份工具表；
// 4. 探测授权：清单声明了会话权限但用户还没授予时，扩展照常激活（extension-host.md §17.7），
//    只是读不到任何会话，任务不会被认领；面板顶栏的「授权」按钮调 requestGrant，请宿主弹出授权对话框。
//
// 停用时停掉调度器：定时器不清掉的话，扩展进程换代后旧的一轮还会跑。
//
// 角标：nav.primary 的「任务看板」条目上显示阻塞任务数（设计文档 13.5），
// 没有阻塞任务时用 null 清除角标（extension-host.md §18.1 H11：badge 为 null 表示清除）。

import { defaultConfig } from "../core/config.mjs";
import { emptyBoard } from "../core/model.mjs";
import { readBoard, readConfig } from "../core/store.mjs";
import { readCode } from "./host/codec.mjs";
import { describeError } from "./shared.mjs";
import { createScheduler } from "./scheduler.mjs";
import { createViewTools } from "./tools.mjs";

/** @typedef {import("./sessionApi.mjs").HostContext} HostContext */
/** @typedef {import("./sessionApi.mjs").ViewDefinition} ViewDefinition */
/** @typedef {import("./scheduler.mjs").Scheduler} Scheduler */
/** @typedef {import("../core/types.mjs").Board} Board */
/** @typedef {import("../core/config.mjs").BoardConfig} BoardConfig */

/** 清单里 nav.primary 的条目 id：阻塞任务数写到它身上（.zcode-plugin/plugin.json 的 slots）。 */
const NAV_ITEM_ID = "open-board";

/** 看板视图的 id：清单里 contributes.views 声明的那一个。 */
const BOARD_VIEW_ID = "board";

/** 设置视图的 id。 */
const SETTINGS_VIEW_ID = "settings";

/**
 * 探测授权用的会话 id。
 * 宿主先校验入参、再查授权、最后才分派（extension-host.md §17.3 的网关顺序），
 * 所以用一个不存在的会话 id 就能问到「有没有授权」，不会建出任何东西。
 * 形状要过宿主的会话 id 校验：sess_ 之后只允许字母、数字、点、横线与下划线（common.ts 的 sessionIdSchema）。
 */
const PROBE_SESSION_ID = "sess_grant-probe";

/**
 * 当前这一代激活的调度器。停用时要用它清定时器，所以记在模块作用域里。
 * @type {Scheduler | null}
 */
let activeScheduler = null;

/**
 * 读看板：读不出来（权限、路径被占）时先用空看板，并记下原因。
 * 真正生效的是调度器启动时的那次读盘，这里读的是启动前页面就能看到的初值。
 * @param {HostContext} ctx
 * @returns {Promise<Board>}
 */
async function readBoardSafely(ctx) {
  try {
    return await readBoard(ctx.extension.dataPath);
  } catch (error) {
    ctx.log.warn(`[task-board] 读取看板失败，先按空看板处理：${describeError(error)}`);
    return emptyBoard();
  }
}

/**
 * 读配置：读不出来时先用默认配置，并记下原因。
 * @param {HostContext} ctx
 * @returns {Promise<BoardConfig>}
 */
async function readConfigSafely(ctx) {
  try {
    return await readConfig(ctx.extension.dataPath);
  } catch (error) {
    ctx.log.warn(`[task-board] 读取配置失败，先按默认配置处理：${describeError(error)}`);
    return defaultConfig();
  }
}

/**
 * 把「需要用户处理的任务数」写到左侧导航条目的角标上。没有这类任务时用 null 清除角标。
 *
 * 计数包含两种：已经是 `blocked` 的，以及子会话正在等、还没到阈值的
 * （`blockedSince` 非空即表示从某个时刻起一直在等，恢复时才清空）。
 * 之所以不等阈值：子会话卡在第一个写操作时用户往往就在旁边，角标要跟系统通知一样及时
 * （设计文档 §5.1「决策 4 的后果」）。
 * 角标只是辅助信息：写失败只记一条日志，不影响看板本身。
 * @param {HostContext} ctx
 * @param {Board} board 当前看板
 * @returns {void}
 */
function updateBadge(ctx, board) {
  const waiting = board.tasks.filter(
    (task) =>
      task.status === "blocked" || (task.status === "running" && task.blockedSince !== null),
  ).length;
  try {
    ctx.slots.update(NAV_ITEM_ID, { badge: waiting > 0 ? waiting : null }, "app");
  } catch (error) {
    ctx.log.warn(`[task-board] 更新导航角标失败：${describeError(error)}`);
  }
}

/**
 * 探测会话权限：调一次会话能力，看宿主报什么。
 * 报 not-granted 说明用户还没授权——扩展照常激活，只是扫描的每一步都会失败（extension-host.md §17.7：
 * 未授权时扩展照常激活，调用会话能力报 not-granted）。别的错误（例如会话不存在）说明权限是通的。
 * @param {HostContext} ctx
 * @returns {Promise<void>}
 */
async function probeAuthorization(ctx) {
  try {
    await ctx.sessions.readSession({ sessionId: PROBE_SESSION_ID, view: "summary" });
  } catch (error) {
    if (readCode(error) === "not-granted") {
      ctx.log.warn(
        "[task-board] 尚未获得会话权限：扩展照常激活，但读不到任何会话，任务不会被认领；" +
          "在面板上点「授权」后恢复",
      );
      return;
    }
  }
  ctx.log.info("[task-board] 会话能力可用");
}

/**
 * 扩展激活：装配调度器与两个视图。
 * @param {HostContext} ctx 宿主注入的扩展上下文
 * @returns {Promise<void>}
 */
export async function activate(ctx) {
  const board = await readBoardSafely(ctx);
  const config = await readConfigSafely(ctx);
  const scheduler = createScheduler(ctx, { board, config }, (nextBoard) =>
    updateBadge(ctx, nextBoard),
  );
  const tools = createViewTools(ctx, scheduler);
  /** @type {ViewDefinition} */
  const boardView = { entry: "./ui/board.html", tools };
  /** @type {ViewDefinition} */
  const settingsView = { entry: "./ui/settings.html", tools };
  ctx.views.register(BOARD_VIEW_ID, boardView);
  ctx.views.register(SETTINGS_VIEW_ID, settingsView);
  activeScheduler = scheduler;
  updateBadge(ctx, board);
  // 不等第一轮扫描跑完就返回：扫描里有读会话的动作，宿主连不上时会拖慢激活（激活有 10 秒预算）。
  // 扫描本身排在调度器的队列上，与面板的动作互斥，顺序不会乱。
  void scheduler.start().catch((error) => {
    ctx.log.warn(`[task-board] 启动调度器失败：${describeError(error)}`);
  });
  await probeAuthorization(ctx);
}

/**
 * 扩展停用：停掉调度器，清掉它的定时器，并等在途的一步做完。
 * @returns {Promise<void>}
 */
export async function deactivate() {
  if (activeScheduler === null) return;
  const scheduler = activeScheduler;
  activeScheduler = null;
  scheduler.stop();
  // 等在途的一步做完：扩展进程换代时它可能正在写盘，写一半的文件会被下一代的写入覆盖。
  await scheduler.waitIdle();
}
