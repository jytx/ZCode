import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ServiceChannels } from "@zcode/shared";
import { TID_V4_SESSION_PANE } from "@zcode/shared/test-ids";
import type { ProjectTree } from "@zcode/services";
import { clearAppData, DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";
import {
  buildReadonlyToolPrompt,
  ensureReadonlyToolFixtureFile,
} from "#e2e/helpers/conversation-session-readonly-tool";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import {
  callHandoffHost,
  installHandoffRpcProbe,
  restoreHandoffProbes,
} from "#e2e/helpers/remote-project-handoff-probe";
import {
  readAppControlToolResult,
  type AppControlToolEvidence,
} from "#e2e/helpers/app-control-evidence";
import { waitForUpstreamNetworkCapture } from "#e2e/helpers/upstream-capture";
import type { E2ENetworkCaptureArtifact } from "#e2e/helpers/network-capture-proxy";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

// 会话工具设计 0.16 的去重边界：父会话已经通过 WaitSessions 看到子会话终态后，
// Host 不应再把同一个操作作为【子会话回报】投递一次。
//
// 时序设计（确定性复现竞态窗口）：父会话这一轮里，CreateSession 之后的下一个模型响应被延迟
// 8 秒才返回，子会话那一轮在这 8 秒里就跑完了。于是顺序固定为：
// 子会话终态 → Host 侧派发冲刷启动（此刻去重事实还不存在，wait 的观察还没建立）→ 冲刷等待
// 派发会话空闲 → wait 这时才建立观察并看到终态、打上去重标。
// 冲刷在等待之前就把去重事实读成了空快照，于是父会话明明已经通过 wait 知道结果，仍被回报一次。
// 修复后去重事实在等待之后再读，拿到的是 wait 打上的标，回报不再重复。
const CASE = "E2E_SCT11";
const REPORT_MARKER = "【子会话回报】";
/** 冲刷在派发会话空闲后立刻投递，这个窗口足以覆盖它。 */
const REPORT_WINDOW_MS = 20_000;
const artifacts = process.env.ZCODE_E2E_ARTIFACT_DIR!;
const tools: AppControlToolEvidence = {};
const assertions: Record<string, unknown> = {};
const evidence = { tools, assertions };

interface SessionRef {
  kind: "app";
  sourceServerId: string;
  workspacePath: string;
  sessionId: string;
  workspaceIdentity?: string;
  project?: { kind: "app"; sourceServerId: string; projectId: string };
}
interface Creation {
  creation: string;
  firstInput: string;
  session: SessionRef;
  operation: { session: SessionRef; sessionId: string; commandId: string };
}
interface Wait {
  status: string;
  operations: Array<{ operation: { sessionId: string; commandId: string }; status: string }>;
}

/** 父会话里带来源的用户输入行；回报正文在用户气泡里，来源提示是同一行的另一个元素。 */
async function readUserInputs(
  sessionId: string,
): Promise<Array<{ text: string; sourceSessionId: string | null }>> {
  return browser.execute(
    (args: { paneTestId: string; sessionId: string }) => {
      const pane = document.querySelector<HTMLElement>(
        `[data-testid^="${args.paneTestId}-"][data-session-id="${args.sessionId}"]`,
      );
      return Array.from(pane?.querySelectorAll<HTMLElement>("[data-row-id]") ?? [])
        .filter((row) => row.classList.contains("group/user-row"))
        .map((row) => {
          const hint = row.querySelector<HTMLElement>('[data-v4-user-input-source="session"]');
          return {
            text: row.innerText.replace(/ /g, " ").trim(),
            sourceSessionId: hint?.getAttribute("data-source-session-id") ?? null,
          };
        });
    },
    { paneTestId: TID_V4_SESSION_PANE, sessionId },
  );
}

/**
 * 上游请求里是否出现过派发回报。
 *
 * 回报是 Host 主动送回父会话的一条输入，父会话据此开新一轮，那个请求的正文里必然带回报标记。
 * 比只看界面上的输入行更早也更全：回报刚到、界面还没渲染时，这里就已经能看出来了。
 */
async function upstreamSawReport(): Promise<boolean> {
  const capturePath = process.env.E2E_PROVIDER_CAPTURE_PATH?.trim();
  if (!capturePath) return false;
  let artifact: E2ENetworkCaptureArtifact;
  try {
    artifact = JSON.parse(await readFile(capturePath, "utf-8")) as E2ENetworkCaptureArtifact;
  } catch {
    return false;
  }
  return artifact.records.some((record) =>
    JSON.stringify(record.requestJson ?? "").includes(REPORT_MARKER),
  );
}

async function readTree(): Promise<ProjectTree> {
  // 只读 Host 持久组织事实；被测动作全部来自真实 Agent 工具。
  return callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree", [{}]);
}

describe(`${CASE}: delegated report is not duplicated after the dispatcher waited for the terminal state`, () => {
  after(async () => {
    if (artifacts) {
      await mkdir(artifacts, { recursive: true });
      await writeFile(
        join(artifacts, "SCT11-delegated-wait-dedup.json"),
        JSON.stringify(evidence, null, 2),
      );
      await browser.saveScreenshot(join(artifacts, "SCT11-desktop.png"));
    }
    await restoreHandoffProbes();
    await clearAppData();
  });

  it("does not deliver a second completion report when the dispatcher already observed the terminal state", async function () {
    this.timeout(900_000);
    await ensureReadonlyToolFixtureFile();
    await prepareV4ConversationE2E();
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await sendV4Prompt(buildReadonlyToolPrompt(`${CASE}_CALLER`));
    await waitForV4AssistantMessageContaining("upstream-e2e-ok", 90_000);
    const caller = await waitForV4Pane(
      (value) => !value.canStop && value.sessionId !== "draft",
      "SCT11 caller missing",
    );
    const callerId = caller.sessionId!;
    await installHandoffRpcProbe();

    // 项目引用必须来自真实 ListProjects 回执，不能凭空构造。
    await sendV4Prompt(
      `${CASE}_ACTION_PROJECTS: Call ListProjects with query=ZCodeProject. After the tool returns reply exactly SCT11_PROJECTS_RETURNED.`,
    );
    await waitForV4AssistantMessageContaining("SCT11_PROJECTS_RETURNED", 90_000);
    await waitForV4Pane((value) => !value.canStop, "SCT11 projects caller has not completed");
    const projectsRequest = (await waitForUpstreamNetworkCapture("toolu_sct11_projects"))
      .requestJson;
    const projects = readAppControlToolResult<{
      projects: Array<{ project: NonNullable<SessionRef["project"]> }>;
    }>(projectsRequest, "toolu_sct11_projects", tools);
    expect(projects.projects).toHaveLength(1);

    // 派发子会话。子会话那一轮立即跑完，Host 侧的派发冲刷随之启动。
    await sendV4Prompt(
      `${CASE}_ACTION_CREATE: Call CreateSession in that project with prompt E2E_SCT11_TARGET (step marker E2E_SCT11_CREATE; do not pass requestId). Use complete identities from the earlier actual tool results. Do not navigate or invent a result.`,
    );
    expect(await approveV4Permission()).toBe(true);
    const createRequest = (await waitForUpstreamNetworkCapture("toolu_sct11_create")).requestJson;
    const created = readAppControlToolResult<Creation>(createRequest, "toolu_sct11_create", tools);
    expect(created.creation).toBe("created");
    expect(created.firstInput).toBe("accepted");
    expect(created.operation.commandId).toBeTruthy();
    const childId = created.session.sessionId;
    assertions.created = created;

    // 父会话这一轮接着等子会话：WaitSessions 的工具调用被延迟 8 秒才到，
    // 子会话已经结束，所以 wait 看到的是终态，父会话据此知道结果。
    await waitForV4AssistantMessageContaining("SCT11_WAIT_RETURNED", 180_000);
    const waitRequest = (await waitForUpstreamNetworkCapture("toolu_sct11_wait")).requestJson;
    const waited = readAppControlToolResult<Wait>(waitRequest, "toolu_sct11_wait", tools);
    expect(waited.status).toBe("completed");
    expect(waited.operations).toHaveLength(1);
    expect(waited.operations[0]!.operation).toMatchObject({
      sessionId: created.operation.sessionId,
      commandId: created.operation.commandId,
    });
    expect(waited.operations[0]!.status).toBe("completed");
    assertions.waitObservedTerminal = waited;

    // 子会话确实已结束，且派发关系不进 CLI 的 parent_id：它仍是独立根会话。
    const tree = await readTree();
    const child = tree.tasks.find((task) => task.taskId === childId);
    expect(child).toBeDefined();
    expect(child?.forkedFromTaskId).toBeUndefined();

    // 关键断言：父会话已经通过 wait 知道结果，Host 不得再投一次完成回报。
    const deadline = Date.now() + REPORT_WINDOW_MS;
    let sawReport = false;
    while (Date.now() < deadline) {
      if (await upstreamSawReport()) {
        sawReport = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const reportInputs = (await readUserInputs(callerId)).filter((input) =>
      input.text.includes(REPORT_MARKER),
    );
    assertions.reportInputs = reportInputs;
    expect(sawReport).toBe(false);
    expect(reportInputs).toHaveLength(0);
  });
});
