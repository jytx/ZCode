// 规格 0.16：完成回报的开关 reportBack 只存在于 App 变体的 CreateSession 与 SendToSession。
// 它是模型可见的可选布尔（缺省为开），由 App owner 消费；工具层原样透传，不替模型补缺省值。
// 独立 CLI 没有这个字段：传了即被 strict 入参拒绝，模型可见文案也不提它。
import { describe, expect, it, vi } from "vitest";
import { sessionControlToolsByKind } from "../../src/tool/session-control/index.js";
import type { ToolExecutionContext } from "../../src/tool/types.js";
import type { AppSessionControl, CliSessionControl } from "@zcode/session-control/contracts";

const entry = (name: string, kind: "cli" | "app" = "cli") =>
  sessionControlToolsByKind[kind].find((tool) => tool.metadata.name === name)!;
const REPORTING_TOOLS = ["CreateSession", "SendToSession"];

function executionContext(
  kind: "cli" | "app",
  control: Partial<AppSessionControl> | Partial<CliSessionControl>,
): ToolExecutionContext {
  const rootSession =
    kind === "app"
      ? { kind: "app" as const, workspacePath: "/workspace", sessionId: "sess_caller" }
      : { kind: "cli" as const, workspacePath: "/workspace", sessionId: "sess_caller" };
  return {
    toolCallId: "tool-1",
    traceId: "trace-1" as never,
    sessionId: "sess_caller" as never,
    runtimeScope: "main",
    abortSignal: new AbortController().signal,
    workingDirectory: "/workspace",
    workspaceRoot: "/workspace",
    sessionControl: {
      kind,
      control: control as never,
      context: () => ({ callerId: "trusted-caller", rootSession, allowedScopes: [] }),
    },
  };
}

describe("delegation report opt-out (reportBack)", () => {
  it("exposes reportBack as an optional boolean only on the App write tools that report", () => {
    for (const kind of ["cli", "app"] as const)
      for (const tool of sessionControlToolsByKind[kind]) {
        const label = `${kind}:${tool.metadata.name}`;
        const accepts = kind === "app" && REPORTING_TOOLS.includes(tool.metadata.name);
        const properties = tool.inputSchema.properties ?? {};
        // 缺省为开：字段不能是必填，否则模型每次派发都必须显式表态。
        expect("reportBack" in properties, label).toBe(accepts);
        expect(tool.inputSchema.required ?? [], label).not.toContain("reportBack");
        // 模型可见文案必须与该工具的 schema 一致：CLI 变体与其余工具都不提它。
        const text = [
          tool.metadata.description,
          tool.metadata.searchHint,
          ...(tool.metadata.modelInstructions ?? []),
        ].join(" ");
        expect(/\breportBack\b/.test(text), label).toBe(accepts);
      }
    for (const name of REPORTING_TOOLS) {
      expect(entry(name, "app").metadata.modelInstructions?.join(" ")).toContain("reportBack:false");
      expect(entry(name, "app").inputSchema.properties?.reportBack).toMatchObject({ type: "boolean" });
    }
    // 规格 0.16：App 变体 CreateSession 的 model 说明应告知模型省略即继承当前会话模型，
    // 而独立 CLI 变体保持使用配置默认的原描述。
    expect(
      (entry("CreateSession", "app").inputSchema.properties?.model as { description?: string })
        ?.description,
    ).toContain("inherit the current session's model");
    expect(
      (entry("CreateSession", "cli").inputSchema.properties?.model as { description?: string })
        ?.description,
    ).toContain("configured default");
  });

  it("passes reportBack through to the port unchanged and never invents a default", async () => {
    const session = { kind: "app" as const, workspacePath: "/workspace", sessionId: "sess_target" };
    const operation = { session, sessionId: session.sessionId, commandId: "app-control-1" };
    const sendToSession = vi.fn(async () => ({
      requestId: "tool-1",
      session,
      operation,
      admission: "accepted" as const,
      delivery: "queued" as const,
    }));
    const createSession = vi.fn(async () => ({
      requestId: "tool-1",
      creation: "created" as const,
      firstInput: "accepted" as const,
      delivery: "start_now" as const,
      session,
      operation,
    }));
    const ctx = executionContext("app", { sendToSession, createSession });
    const project = { kind: "app" as const, projectId: "project-1" };

    await entry("SendToSession", "app").handler(
      { sessionId: session.sessionId, prompt: "hello", reportBack: false },
      ctx,
    );
    expect(sendToSession).toHaveBeenLastCalledWith(expect.anything(), {
      sessionId: session.sessionId,
      prompt: "hello",
      requestId: "tool-1",
      reportBack: false,
    });
    await entry("SendToSession", "app").handler({ sessionId: session.sessionId, prompt: "hi" }, ctx);
    // 没传就是没传：缺省为开由 App owner 解释，工具层不写入 true。
    expect(sendToSession).toHaveBeenLastCalledWith(expect.anything(), {
      sessionId: session.sessionId,
      prompt: "hi",
      requestId: "tool-1",
    });

    await entry("CreateSession", "app").handler({ project, prompt: "hello", reportBack: false }, ctx);
    expect(createSession).toHaveBeenLastCalledWith(expect.anything(), {
      project,
      prompt: "hello",
      requestId: "tool-1",
      reportBack: false,
    });
  });

  it("rejects reportBack on the standalone CLI surface before calling the port", async () => {
    const sendToSession = vi.fn();
    const createSession = vi.fn();
    const ctx = executionContext("cli", { sendToSession, createSession });
    await expect(
      entry("SendToSession").handler(
        { sessionId: "sess_target", prompt: "hello", reportBack: false },
        ctx,
      ),
    ).rejects.toThrow();
    await expect(
      entry("CreateSession").handler({ prompt: "hello", reportBack: true }, ctx),
    ).rejects.toThrow();
    expect(sendToSession).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });
});
