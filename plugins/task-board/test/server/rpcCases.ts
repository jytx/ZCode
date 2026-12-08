// MCP server 协议骨架的用例：握手、工具清单、错误码、通知、stdout 的纯净、进程退出。
//
// 断言的依据：ask 对骨架的要求（参照 plugins/zcode-server-deploy/server/index.mjs——每行一条消息，支持 initialize、
// tools/list、tools/call、ping，其余带 id 的方法回 -32601，stdout 只输出协议消息）与 MCP 规范的错误分工。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanupState, resetState } from "../helpers.js";
import { dataEnv, fileAsDataEnv, hostMeta } from "./fixtures.js";
import { createServerScope } from "./rpcClient.js";
import { parseResponse, readTools } from "./rpcShapes.js";

const scope = createServerScope();

beforeEach(resetState);
afterEach(async () => {
  await scope.close();
  await cleanupState();
});

/** 握手请求：宿主客户端会带的三个字段。 */
const INIT_PARAMS: Record<string, unknown> = {
  protocolVersion: "2025-11-25",
  capabilities: {},
  clientInfo: { name: "vitest", version: "0" },
};

describe("MCP server：协议骨架", () => {
  it("initialize：回显客户端请求的协议版本，只声明 tools 能力，请求 id 原样带回", async () => {
    const server = scope.start(dataEnv());
    const response = await server.callWithId("init-1", "initialize", INIT_PARAMS);
    expect(response).toEqual({
      jsonrpc: "2.0",
      id: "init-1",
      result: {
        protocolVersion: "2025-11-25",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "task-board", version: "0.1.0" },
      },
    });
  });

  it("initialize：请求的协议版本这里没有实现过时，回支持的最新版本而不是照抄", async () => {
    const server = scope.start(dataEnv());
    const response = await server.call("initialize", {
      ...INIT_PARAMS,
      protocolVersion: "2099-01-01",
    });
    expect(response.result).toMatchObject({ protocolVersion: "2025-11-25" });
  });

  it("tools/list：恰好是设计文档 13.6 的五个工具，每个都有描述与对象入参 schema", async () => {
    const server = scope.start(dataEnv());
    const tools = readTools((await server.call("tools/list", {})).result);
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "cancel_tasks",
      "get_task_reports",
      "list_tasks",
      "publish_tasks",
      "update_task",
    ]);
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.inputSchema).toMatchObject({ type: "object" });
    }
  });

  it("工具描述写给模型看：说明会自动派子任务执行并汇报、brief 写结论、详情按需拉取", async () => {
    const server = scope.start(dataEnv());
    const tools = readTools((await server.call("tools/list", {})).result);
    const descriptionOf = (name: string): string => {
      const tool = tools.find((item) => item.name === name);
      if (tool === undefined) throw new Error(`tools/list 里没有 ${name}`);
      return tool.description;
    };
    const publish = descriptionOf("publish_tasks");
    expect(publish).toContain("子任务");
    expect(publish).toContain("汇报");
    expect(publish).toContain("大前提");
    expect(publish).toContain("方案结论");
    expect(publish).toContain("不要贴整段对话");
    expect(descriptionOf("get_task_reports")).toContain("不要凭记忆复述");
    expect(descriptionOf("list_tasks")).toContain("扫描间隔");
  });

  it("ping：空对象；未知方法回 -32601", async () => {
    const server = scope.start(dataEnv());
    expect((await server.call("ping", {})).result).toEqual({});
    const response = await server.callWithId(7, "resources/list", {});
    expect(response).toEqual({
      jsonrpc: "2.0",
      id: 7,
      error: { code: -32601, message: expect.stringContaining("resources/list") },
    });
  });

  it("通知不产生任何响应", async () => {
    const server = scope.start(dataEnv());
    await server.call("ping", {});
    const before = server.stdoutLines().length;
    server.notify("notifications/initialized", {});
    server.notify("notifications/cancelled", { requestId: 1 });
    // 通知本来就没有响应；用一条后续请求确认前面的行都已被处理完，再比行数。
    await server.call("ping", {});
    expect(server.stdoutLines().length).toBe(before + 1);
  });

  it("不是 JSON 的行回 -32700 且 id 为 null；数组与缺少 method 的消息回 -32600", async () => {
    const server = scope.start(dataEnv());
    server.writeRaw("{ 不是 JSON\n");
    server.writeRaw("[1, 2]\n");
    server.writeRaw('{"jsonrpc":"2.0","id":9}\n');
    await server.call("ping", {});
    const lines = server.stdoutLines();
    expect(lines.slice(0, 3).map((line) => parseResponse(line))).toEqual([
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: expect.any(String) } },
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: expect.any(String) } },
      { jsonrpc: "2.0", id: 9, error: { code: -32600, message: expect.any(String) } },
    ]);
  });

  it("tools/call：未知的工具、arguments 不是对象，都按协议错误回 -32602", async () => {
    const server = scope.start(dataEnv());
    const unknown = await server.call("tools/call", { name: "no_such_tool", arguments: {} });
    expect(unknown.error?.code).toBe(-32602);
    expect(unknown.error?.message).toContain("no_such_tool");
    const badArguments = await server.call("tools/call", { name: "list_tasks", arguments: "all" });
    expect(badArguments.error?.code).toBe(-32602);
  });

  it("stdout 的每一行都是 JSON-RPC 响应：没有调试信息混进协议通道，正常路径不写 stderr", async () => {
    const server = scope.start(dataEnv());
    await server.call("initialize", INIT_PARAMS);
    server.notify("notifications/initialized", {});
    await server.toolFailure(
      "publish_tasks",
      { brief: { premise: "", conclusions: "" }, tasks: [] },
      undefined,
    );
    await server.toolPayload("list_tasks", {}, undefined);
    server.writeRaw("不是 JSON\n");
    await server.call("ping", {});
    const lines = server.stdoutLines();
    expect(lines).toHaveLength(5);
    for (const line of lines) expect(parseResponse(line), line).not.toBeNull();
    expect(server.stderrText()).toBe("");
  });

  it("stdin 关闭时在途的请求照样写完响应，然后进程以 0 退出", async () => {
    const server = scope.start(dataEnv());
    // 故意不等它：请求还在读盘时就关掉 stdin，模拟宿主发完最后一个调用就断开。
    const inFlight = server.toolPayload("list_tasks", {}, undefined);
    await server.close();
    await expect(inFlight).resolves.toMatchObject({ tasks: [] });
    expect(server.exitState()).toEqual({ code: 0, signal: null });
  });

  it("读写数据出错时返回带原因的工具错误；连接不断开，同一个进程还能继续服务", async () => {
    const server = scope.start(await fileAsDataEnv());
    const publish = await server.toolFailure(
      "publish_tasks",
      {
        brief: { premise: "背景", conclusions: "做法" },
        tasks: [{ type: "bug", title: "修复登录超时" }],
      },
      hostMeta("sess_io_error"),
    );
    expect(publish).toMatch(/读写看板数据失败：\S+/);
    // 错误停在工具层：后面的请求照常得到工具结果或响应，进程没有退出。
    expect(await server.toolFailure("list_tasks", {}, undefined)).toContain("读写看板数据失败");
    expect((await server.call("ping", {})).result).toEqual({});
    expect(server.exitState()).toBeNull();
  });
});
