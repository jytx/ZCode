// 视图工具：两个面板页面与扩展会话能力之间的桥。
//
// 页面（沙箱 webview）通过 window.zcode.callTool(name, args) 调这里的工具；
// 工具在扩展进程里执行，再经 ctx.sessions.* 访问会话。
//
// 关于会话可见性（读这些工具的入参/出参时要知道）：
// - 宿主侧会话读能力先过 app-control 的准入：会话必须在「任务树」（= 左侧栏任务）里。
//   所以本扩展 fork 出来的子会话（fork 类型，在任务树里）读得到，
//   而 subagent_child / selection_side_chat / workflow_child 这类隐藏类型读不到（会被拒）。
// - 扩展的 listSessions 只列根会话，且摘要不带父标识，所以「按父枚举子会话」只能自建台账。
import {
  fetchChildStates,
  forkChildSession,
  openChildSession,
  sendToChildSession,
} from "./sessionApi.js";
import { fetchSubagentSummaries } from "./subagents.js";
import { listChildren, readStore, recordChild, writeStore } from "./childSessionStore.js";
import { TEXTS } from "./texts.js";

/** 视图工具的入参：宿主原样转交，不替插件校验，这里自己收紧。 */
const NO_INPUT = { type: "object", properties: {} };

/**
 * 取视图实例所在的父会话 id。
 * 视图实例作用域跟随侧栏当前目标：有会话时是会话作用域，没有会话时是工作区作用域（此时无父会话）。
 * @param {{scope: {kind: string, sessionId?: string}}} view 视图实例
 * @returns {string | null}
 */
function readParentSessionId(view) {
  const scope = view?.scope;
  if (!scope || scope.kind !== "session") return null;
  return typeof scope.sessionId === "string" && scope.sessionId !== "" ? scope.sessionId : null;
}

/**
 * 读取字符串入参；类型不符或为空时返回 null（由调用方给出可读错误）。
 * @param {unknown} value 原始值
 * @returns {string | null}
 */
function readStringInput(value) {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * 构造两个视图共用的工具表。
 * @param {any} ctx 扩展上下文
 * @returns {Record<string, object>} 工具定义（键即 tools/call 的工具名）
 */
export function createViewTools(ctx) {
  return {
    /**
     * 把面板文案按当前语言交给页面（页面是沙箱单文件，不背着两套语言表）。
     * 入参 view 决定用哪个视图变体（subtasks / subagents），common 与变体合并后下发。
     */
    getTexts: {
      description: "获取面板文案",
      inputSchema: {
        type: "object",
        properties: { view: { type: "string" } },
      },
      run: async (input, _call) => {
        // 语言来自宿主的 env 能力（renderer 提供）；取不到时按中文兜底。
        let locale = "";
        try {
          const env = await ctx.env.get();
          locale = typeof env?.locale === "string" ? env.locale : "";
        } catch {
          locale = "";
        }
        const language = locale.indexOf("zh") === 0 ? "zh" : "en";
        const raw = /** @type {{view?: unknown}} */ (input ?? {});
        const view = readStringInput(raw.view) === "subagents" ? "subagents" : "subtasks";
        const bundle = TEXTS[language];
        return { language, texts: { ...bundle.common, ...bundle[view] } };
      },
    },

    /** 列出当前会话的子任务：映射里的子会话 + 宿主里的最新状态。 */
    listChildSessions: {
      description: "列出当前会话的全部子任务",
      inputSchema: NO_INPUT,
      run: async (_input, call) => {
        const parentSessionId = readParentSessionId(call.view);
        if (parentSessionId === null) {
          return { parentSessionId: null, children: [] };
        }
        const store = await readStore(ctx.extension.dataPath);
        const records = listChildren(store, parentSessionId);
        const states = await fetchChildStates(
          ctx,
          records.map((record) => record.childSessionId),
        );
        // 读不到状态的子会话已被删除或不可读，不再显示（映射记录留着，重建后会自动恢复）。
        const children = [];
        for (const record of records) {
          const state = states.get(record.childSessionId);
          if (state === undefined) continue;
          children.push({
            sessionId: record.childSessionId,
            // 标题优先取宿主里的最新值，取不到时退回创建时记下的标题。
            title: state.title || record.title || "",
            status: state.status,
            updatedAt: state.updatedAt,
            createdAt: record.createdAt,
          });
        }
        return { parentSessionId, children };
      },
    },

    /** 把当前会话 fork 成新的子任务，并记录父子关系。 */
    forkChildSession: {
      description: "把当前会话分叉为新的子任务，可同时附带一条派活指令",
      inputSchema: {
        type: "object",
        properties: {
          prompt: { type: "string" },
        },
      },
      run: async (input, call) => {
        const parentSessionId = readParentSessionId(call.view);
        if (parentSessionId === null) {
          throw new Error("当前没有打开会话，无法创建子任务");
        }
        const raw = /** @type {{prompt?: unknown}} */ (input ?? {});
        const prompt = readStringInput(raw.prompt);
        const { childSessionId } = await forkChildSession(ctx, parentSessionId);
        const store = await readStore(ctx.extension.dataPath);
        recordChild(store, parentSessionId, {
          childSessionId,
          title: "",
          createdAt: Date.now(),
        });
        await writeStore(ctx.extension.dataPath, store);
        // 派活：fork 出来的子会话只是「带着父上下文的空壳」，不给指令它不会自己接着干。
        // 派活失败不回滚创建——子会话已经存在，面板里还能手动补一条。
        let dispatched = false;
        let dispatchError = null;
        if (prompt !== null) {
          try {
            await sendToChildSession(ctx, childSessionId, prompt);
            dispatched = true;
          } catch (error) {
            dispatchError = error instanceof Error ? error.message : String(error);
            ctx.log.warn(`子任务派活失败 child=${childSessionId} message=${dispatchError}`);
          }
        }
        return { childSessionId, dispatched, dispatchError };
      },
    },

    /** 列出主会话派生的子智能体（Agent/Task 工具派的那种）。 */
    listSubagents: {
      description: "列出当前会话派生的子智能体",
      inputSchema: NO_INPUT,
      run: async (_input, call) => {
        const parentSessionId = readParentSessionId(call.view);
        if (parentSessionId === null) {
          return { parentSessionId: null, subagents: [], truncated: false };
        }
        const { subagents, truncated } = await fetchSubagentSummaries(ctx, parentSessionId);
        return { parentSessionId, subagents, truncated };
      },
    },

    /** 给某个子任务发消息：子任务在自己的会话里继续跑。 */
    sendToChildSession: {
      description: "给子任务发送一条消息",
      inputSchema: {
        type: "object",
        properties: {
          childSessionId: { type: "string" },
          prompt: { type: "string" },
        },
        required: ["childSessionId", "prompt"],
      },
      run: async (input, _call) => {
        const raw = /** @type {{childSessionId?: unknown, prompt?: unknown}} */ (input ?? {});
        const childSessionId = readStringInput(raw.childSessionId);
        const prompt = readStringInput(raw.prompt);
        if (childSessionId === null) throw new Error("缺少子任务标识");
        if (prompt === null) throw new Error("消息内容不能为空");
        await sendToChildSession(ctx, childSessionId, prompt);
        return { ok: true };
      },
    },

    /** 在主窗口打开子任务（用户可切过去看完整对话）。 */
    openChildSession: {
      description: "在主窗口打开子任务",
      inputSchema: {
        type: "object",
        properties: { childSessionId: { type: "string" } },
        required: ["childSessionId"],
      },
      run: async (input, _call) => {
        const raw = /** @type {{childSessionId?: unknown}} */ (input ?? {});
        const childSessionId = readStringInput(raw.childSessionId);
        if (childSessionId === null) throw new Error("缺少子任务标识");
        await openChildSession(ctx, childSessionId);
        return { ok: true };
      },
    },
  };
}
