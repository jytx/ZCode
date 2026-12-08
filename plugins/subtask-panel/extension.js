// 子任务面板扩展（docs/plugins/extension-host.md §7.1 ExtensionContext、§8 扩展视图）。
//
// 定位：主会话负责分析与决策，具体执行派给子任务；本扩展提供两个面板把派生的工作集中起来：
// - 「子任务」视图（ui/index.html）：本扩展 fork 出来的子任务，可继续对话；
// - 「智能体」视图（ui/subagents.html）：主会话用 Agent/Task 工具派生的子智能体，只读元信息。
//
// 实现要点：
// - 视图用「写法一」（宿主帮手）：宿主把 ViewDefinition 包成 MCP server，
//   插件不依赖 MCP SDK，也不需要自己起 MCP 进程。
// - 页面通过 window.zcode.callTool 调工具；工具在扩展进程里执行，再经 ctx.sessions.* 访问会话。
// - 父子关系由扩展自己维护（lib/childSessionStore.js）：宿主的 listSessions 不返回 parentSessionId。
// - 主会话派生的子智能体是另一条数据源：父会话的行里 kind=subagent 的行带 childSessionId，
//   这是宿主行级协议里唯一留痕的「父 → 子」关系（见 lib/sessionApi.js 的 fetchSubagentSummaries）。
// - 入参不替插件校验（宿主文档 §8），所以每个工具自己校验入参。
import { createViewTools } from "./lib/viewTools.js";

/**
 * 两个视图共用同一套工具：每个页面只调自己需要的那几个。
 * @param {object} ctx 扩展上下文
 * @returns {{viewId: string, entry: string, tools: Record<string, object>}[]} 视图定义
 */
function buildViewDefinitions(ctx) {
  const tools = createViewTools(ctx);
  return [
    { viewId: "subtasks", entry: "./ui/index.html", tools },
    { viewId: "subagents", entry: "./ui/subagents.html", tools },
  ];
}

export async function activate(ctx) {
  for (const definition of buildViewDefinitions(ctx)) {
    ctx.views.register(definition.viewId, {
      entry: definition.entry,
      tools: definition.tools,
    });
  }
  ctx.log.info(`子任务面板扩展已激活 plugin=${ctx.extension.id}`);
}

export function deactivate() {}
