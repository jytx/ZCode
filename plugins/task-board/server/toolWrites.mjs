// MCP 的写类工具：publish_tasks、update_task、cancel_tasks。校验通过后把请求写进 inbox，由扩展进程合入看板。
//
// 为什么用 inbox 而不是直接写 board.json：插件 MCP server 默认每会话一个进程，多个进程同时改一个 JSON 会互相覆盖；
// 看板只有一个写者（扩展进程），别的进程只往 <dataPath>/inbox/ 新增文件，扩展每轮扫描开头合入（设计文档第 3 节、第 4 节第 2 条）。
//
// 为什么写 inbox 之前要把能校验的都校验完：变更在下一轮扫描才合入，合入失败的原因只进扩展日志，送不回模型。
// 所以凡是「不依赖看板当前状态」的规则（必填、分类、brief、id 格式）都在这里拦下，让模型立刻看到并修正；
// 依赖看板状态的规则（任务是否存在、是否在执行）留给合入——本进程读到的看板可能落后一个扫描间隔，
// 刚发布的任务还没合入，在这里预判会误报「任务不存在」。
//
// 每个工具从「读入参」到「写 inbox」都在本文件里，改一个工具只动一个文件；字段规则复用 core/apply.mjs 的校验，
// 不在这里另写一份。共用的判形读取器（ArgsResult、主任务归属、入参整体判形）在 toolArgs.mjs。

import { validateBriefInput, validateTaskInput, validateTaskPatch } from "../core/apply.mjs";
import { writeInboxRecord } from "../core/inbox.mjs";
import { newTaskId } from "../core/model.mjs";
import { describeValue, isRecord } from "../core/normalize.mjs";
import { readConfig } from "../core/store.mjs";
import {
  asToolArgs,
  attempt,
  labelled,
  readTaskId,
  readTaskIdList,
  requireSessionId,
} from "./toolArgs.mjs";

/**
 * 本文件里对 ArgsResult 的称呼；类型本体定义在 toolArgs.mjs。
 * @template T
 * @typedef {import("./toolArgs.mjs").ArgsResult<T>} ArgsResult
 */

/** @typedef {import("../core/inbox.mjs").BriefInput} BriefInput */
/** @typedef {import("../core/inbox.mjs").InboxRecord} InboxRecord */
/** @typedef {import("../core/inbox.mjs").TaskInput} TaskInput */
/** @typedef {import("../core/config.mjs").TaskType} TaskType */

/**
 * 发布入参。tasks 的每一项只保证是对象，字段是否合法在 publishTasks 里按分类表校验；brief 原样透传，也在那边校验。
 * @typedef {{tasks: Record<string, unknown>[], brief: unknown}} PublishArgs
 */

/**
 * 修改任务的入参。patch 只保证「除 taskId 外至少还有一个键」，键是否可改在 updateTask 里校验。
 * @typedef {{taskId: string, patch: Record<string, unknown>}} UpdateArgs
 */

/** 取消任务的入参。 */
/** @typedef {{taskIds: string[]}} CancelArgs */

/** publish_tasks 返回里的一条任务（设计文档 13.6）。 */
/** @typedef {{id: string, title: string, type: string}} PublishedItem */

/** update_task 与 cancel_tasks 的返回：请求已进入收件箱、稍后生效（设计文档 13.6）。 */
/** @typedef {{queued: true, note: string}} QueuedPayload */

/**
 * 校验发布输入时顶在 id 上的占位值。core 的 validateTaskInput 要求 id 已经在位，而任务 id 要等整批校验通过后
 * 才生成，所以先放一个格式正确的占位 id 通过格式检查；它不会落盘，错误说明里也会把它去掉（见 validateTasks）。
 */
const PROVISIONAL_TASK_ID = "T-0000000";

const PUBLISHED_NOTE =
  "任务已提交到看板，最长一个扫描间隔后出现在看板上，随后由看板自动派子任务执行并汇报；" +
  "不需要自行执行，也不要在对话里复述子任务的结果。";
const UPDATE_QUEUED_NOTE = "变更已提交到看板，稍后生效：下一轮扫描合入后才体现在看板上。";
const CANCEL_QUEUED_NOTE =
  "取消请求已提交到看板，稍后生效：下一轮扫描合入时，只取消仍处于待认领（todo）的任务。";

/**
 * publish_tasks：读分类表逐条校验任务，再校验 brief，全部通过后才生成任务 id，并把一条发布记录写入 inbox。
 * @param {unknown} rawArgs arguments 原值
 * @param {unknown} meta tools/call 的 _meta 原值
 * @param {string} dataPath 插件数据目录（已判形）
 * @returns {Promise<ArgsResult<{published: PublishedItem[], note: string}>>}
 */
export async function publishTasks(rawArgs, meta, dataPath) {
  const sessionId = requireSessionId(meta);
  if (!sessionId.ok) return sessionId;
  const args = readPublishArgs(rawArgs);
  if (!args.ok) return args;
  const config = await readConfig(dataPath);
  const tasks = validateTasks(args.value.tasks, config.taskTypes);
  if (!tasks.ok) return labelled("publish_tasks", tasks);
  const brief = validateBrief(args.value.brief);
  if (!brief.ok) return labelled("publish_tasks", brief);
  /** @type {TaskInput[]} */
  const inputs = tasks.value.map((input) => ({ ...input, id: newTaskId(Math.random) }));
  /** @type {Extract<InboxRecord, {kind: "publish"}>} */
  const record = {
    v: 1,
    kind: "publish",
    fromSessionId: sessionId.value,
    at: Date.now(),
    payload: { tasks: inputs, brief: brief.value },
  };
  await writeInboxRecord(dataPath, record);
  /** @type {PublishedItem[]} */
  const published = inputs.map((input) => ({ id: input.id, title: input.title, type: input.type }));
  return { ok: true, value: { published, note: PUBLISHED_NOTE } };
}

/**
 * 读 publish_tasks 的入参：tasks 必须是非空数组且每项是对象。
 * @param {unknown} raw arguments 原值
 * @returns {ArgsResult<PublishArgs>}
 */
function readPublishArgs(raw) {
  const args = asToolArgs("publish_tasks", raw, ["brief", "tasks"]);
  if (!args.ok) return args;
  const rawTasks = args.value.tasks;
  if (!Array.isArray(rawTasks) || rawTasks.length === 0) {
    return {
      ok: false,
      error: `publish_tasks：tasks 必须是非空数组，收到的是 ${describeValue(rawTasks)}`,
    };
  }
  /** @type {Record<string, unknown>[]} */
  const tasks = [];
  for (const [index, item] of /** @type {unknown[]} */ (rawTasks).entries()) {
    if (!isRecord(item)) {
      return {
        ok: false,
        error: `publish_tasks：tasks 第 ${index + 1} 项必须是对象，收到的是 ${describeValue(item)}`,
      };
    }
    tasks.push(item);
  }
  return { ok: true, value: { tasks, brief: args.value.brief } };
}

/**
 * 逐条校验发布输入；任何一条不合法，整批都不通过（一批任务是一个整体，只发布一半会让主任务以为整批都排上了）。
 * 任务输入里模型自己带来的 id 与别的多余字段在这里被丢掉：记录里只有校验后的字段。
 * @param {Record<string, unknown>[]} rawTasks 已判形是对象的任务
 * @param {TaskType[]} taskTypes 当前分类表
 * @returns {ArgsResult<TaskInput[]>} 通过时是尚未带正式 id 的任务输入
 */
function validateTasks(rawTasks, taskTypes) {
  /** @type {TaskInput[]} */
  const tasks = [];
  const prefix = `任务 ${PROVISIONAL_TASK_ID} `;
  for (const [index, raw] of rawTasks.entries()) {
    const checked = attempt(() =>
      validateTaskInput({ ...raw, id: PROVISIONAL_TASK_ID }, taskTypes),
    );
    if (!checked.ok)
      return {
        ok: false,
        error: `第 ${index + 1} 个任务：${withoutPrefix(checked.error, prefix)}`,
      };
    tasks.push(checked.value);
  }
  return { ok: true, value: tasks };
}

/**
 * 去掉 core 的错误说明里「任务 <占位 id> 」的前缀：模型没有传过这个 id，按序号指认（调用方已加）才对得上。
 * core 改了前缀的写法时原样保留说明，只是多几个字，不影响判断。
 * @param {string} message core 抛出的说明
 * @param {string} prefix 要去掉的前缀
 * @returns {string}
 */
function withoutPrefix(message, prefix) {
  return message.startsWith(prefix) ? message.slice(prefix.length) : message;
}

/**
 * 校验 brief：先判形再交给 core（两段都不能为空）。
 * @param {unknown} raw arguments 里的 brief 原值
 * @returns {ArgsResult<BriefInput>}
 */
function validateBrief(raw) {
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: `brief 必须是含 premise 与 conclusions 的对象，收到的是 ${describeValue(raw)}`,
    };
  }
  return attempt(() => validateBriefInput(raw));
}

/**
 * update_task：校验要改的字段（键是否可改、分类是否存在），写入一条修改记录。
 * @param {unknown} rawArgs
 * @param {unknown} meta
 * @param {string} dataPath
 * @returns {Promise<ArgsResult<QueuedPayload>>}
 */
export async function updateTask(rawArgs, meta, dataPath) {
  const sessionId = requireSessionId(meta);
  if (!sessionId.ok) return sessionId;
  const args = readUpdateArgs(rawArgs);
  if (!args.ok) return args;
  const config = await readConfig(dataPath);
  const patch = attempt(() => validateTaskPatch(args.value.patch, config.taskTypes));
  if (!patch.ok) return { ok: false, error: `update_task：${patch.error}` };
  /** @type {Extract<InboxRecord, {kind: "update"}>} */
  const record = {
    v: 1,
    kind: "update",
    fromSessionId: sessionId.value,
    at: Date.now(),
    payload: { taskId: args.value.taskId, patch: patch.value },
  };
  await writeInboxRecord(dataPath, record);
  /** @type {QueuedPayload} */
  const payload = { queued: true, note: UPDATE_QUEUED_NOTE };
  return { ok: true, value: payload };
}

/**
 * 读 update_task 的入参：taskId 必须是格式正确的任务 id，此外至少还有一个要修改的字段。
 * 字段能不能改（分类是否存在）要查分类表，留在 updateTask 里。
 * @param {unknown} raw
 * @returns {ArgsResult<UpdateArgs>}
 */
function readUpdateArgs(raw) {
  const args = asToolArgs("update_task", raw, [
    "taskId",
    "title",
    "details",
    "acceptance",
    "priority",
    "type",
  ]);
  if (!args.ok) return args;
  const taskId = readTaskId(args.value.taskId);
  if (taskId === null) {
    return {
      ok: false,
      error: `update_task：taskId 必须是任务 id（形如 T-1a2b3c4），收到的是 ${describeValue(args.value.taskId)}`,
    };
  }
  // 值为 null 的可选字段当作没给：模型常把不改的字段显式写成 null（core 校验发布输入时也是这样处理的）。
  // 空串不算没给——它表示把 details / acceptance 清除。
  const patch = Object.fromEntries(
    Object.entries(args.value).filter(
      ([key, value]) => key !== "taskId" && value !== undefined && value !== null,
    ),
  );
  if (Object.keys(patch).length === 0) {
    return {
      ok: false,
      error:
        "update_task：没有要修改的字段；除 taskId 外至少给一个：title、details、acceptance、priority、type",
    };
  }
  return { ok: true, value: { taskId, patch } };
}

/**
 * cancel_tasks：写入一条取消记录。哪些任务能取消由合入时按看板状态判断。
 * @param {unknown} rawArgs
 * @param {unknown} meta
 * @param {string} dataPath
 * @returns {Promise<ArgsResult<QueuedPayload>>}
 */
export async function cancelTasks(rawArgs, meta, dataPath) {
  const sessionId = requireSessionId(meta);
  if (!sessionId.ok) return sessionId;
  const args = readCancelArgs(rawArgs);
  if (!args.ok) return args;
  /** @type {Extract<InboxRecord, {kind: "cancel"}>} */
  const record = {
    v: 1,
    kind: "cancel",
    fromSessionId: sessionId.value,
    at: Date.now(),
    payload: { taskIds: args.value.taskIds },
  };
  await writeInboxRecord(dataPath, record);
  /** @type {QueuedPayload} */
  const payload = { queued: true, note: CANCEL_QUEUED_NOTE };
  return { ok: true, value: payload };
}

/**
 * 读 cancel_tasks 的入参：taskIds 必须是非空数组，每项是格式正确的任务 id。
 * @param {unknown} raw
 * @returns {ArgsResult<CancelArgs>}
 */
function readCancelArgs(raw) {
  const args = asToolArgs("cancel_tasks", raw, ["taskIds"]);
  if (!args.ok) return args;
  const taskIds = readTaskIdList(args.value.taskIds);
  if (!taskIds.ok) return labelled("cancel_tasks", taskIds);
  return taskIds.value === null
    ? { ok: false, error: "cancel_tasks：taskIds 必须是非空数组" }
    : { ok: true, value: { taskIds: taskIds.value } };
}
