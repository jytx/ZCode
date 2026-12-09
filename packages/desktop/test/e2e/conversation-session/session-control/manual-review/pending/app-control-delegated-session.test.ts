import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ServiceChannels } from "@zcode/shared";
import {
  TID_CHAT_MODEL_SELECT_TRIGGER,
  TID_DELEGATED_SESSION_BUBBLE,
  TID_V4_SESSION_PANE,
} from "@zcode/shared/test-ids";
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
import { releaseControlledReplay, waitForControlledReplay } from "#e2e/helpers/controlled-replay";
import { waitForUpstreamNetworkCapture } from "#e2e/helpers/upstream-capture";
import {
  approveV4Permission,
  getV4ModelConfig,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  switchV4Model,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

// 会话工具设计 0.16：派发联动。父会话创建子会话后，父会话回合尾部出现子会话气泡；
// 子会话回合结束后，完成回报作为一条带来源的输入回到父会话。
// 断言只落在真实产物上：子会话 ID 取自真实 CreateSession 回执，气泡取自真实 DOM，回报取自真实输入行。
const CASE = "E2E_SCT10";
const REPORT_MARKER = "【子会话回报】";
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
  operation: { session: SessionRef; commandId: string };
}

async function action<T>(key: string, intent: string): Promise<T> {
  await sendV4Prompt(
    `${CASE}_ACTION_${key.toUpperCase()}: ${intent} Use complete identities from the earlier actual tool results. Do not navigate or invent a result. After the tool returns reply exactly SCT10_${key.toUpperCase()}_RETURNED.`,
  );
  await waitForV4AssistantMessageContaining(`SCT10_${key.toUpperCase()}_RETURNED`, 120_000);
  await waitForV4Pane((value) => !value.canStop, `SCT10 ${key} caller has not completed`);
  const request = (await waitForUpstreamNetworkCapture(`toolu_sct10_${key}`)).requestJson;
  return readAppControlToolResult<T>(request, `toolu_sct10_${key}`, tools);
}

/** 父会话里派发出去的那个子会话气泡。目录树解析不到时它是不可点的，这里要的是可点的那个。 */
async function readDelegatedSessionBubble(): Promise<{
  sessionId: string;
  state: string;
  text: string;
  clickable: boolean;
}> {
  return browser.execute((bubbleTestId) => {
    const element = document.querySelector<HTMLElement>(`[data-testid="${bubbleTestId}"]`);
    if (!element) throw new Error("SCT10 派发会话里没有子会话气泡");
    return {
      sessionId: element.getAttribute("data-delegated-session-id") ?? "",
      state: element.getAttribute("data-delegated-session-state") ?? "",
      text: element.innerText.replace(/\u00a0/g, " ").trim(),
      clickable: element.tagName.toLowerCase() === "button",
    };
  }, TID_DELEGATED_SESSION_BUBBLE);
}

/**
 * 父会话里带来源的用户输入行。
 *
 * 回报正文在用户气泡里，来源提示（「来自会话 X」）是同一行里的另一个元素，所以两者都要读：
 * 只看来源提示拿不到正文，只看正文又证明不了来源是子会话。
 *
 * 用户行的类名含斜杠（`group/user-row`），不是合法的 CSS 类选择器，必须用 classList 判断——
 * 这与既有助手 getV4Messages 同一口径。
 */
async function readUserInputs(): Promise<Array<{ text: string; sourceSessionId: string | null }>> {
  return browser.execute((paneTestId) => {
    const pane = document.querySelector<HTMLElement>(`[data-testid^="${paneTestId}-"]`);
    return Array.from(pane?.querySelectorAll<HTMLElement>("[data-row-id]") ?? [])
      .filter((row) => row.classList.contains("group/user-row"))
      .map((row) => {
        const hint = row.querySelector<HTMLElement>('[data-v4-user-input-source="session"]');
        return {
          text: row.innerText.replace(/\u00a0/g, " ").trim(),
          sourceSessionId: hint?.getAttribute("data-source-session-id") ?? null,
        };
      });
  }, TID_V4_SESSION_PANE);
}

async function readTree(): Promise<ProjectTree> {
  // 只读 Host 持久组织事实；被测动作全部来自真实 Agent 工具。
  return callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree", [{}]);
}

describe(`${CASE}: delegated session bubble and completion report`, () => {
  const pendingGates = new Set<string>();

  async function waitGate(fixtureId: string): Promise<void> {
    await waitForControlledReplay(fixtureId);
    pendingGates.add(fixtureId);
  }

  async function releaseGate(fixtureId: string): Promise<void> {
    if (!pendingGates.has(fixtureId)) return;
    pendingGates.delete(fixtureId);
    await releaseControlledReplay(fixtureId);
  }

  after(async () => {
    await Promise.allSettled(
      Array.from(pendingGates, (fixtureId) => releaseControlledReplay(fixtureId)),
    );
    pendingGates.clear();
    if (artifacts) {
      await mkdir(artifacts, { recursive: true });
      await writeFile(
        join(artifacts, "SCT10-delegated-session.json"),
        JSON.stringify(evidence, null, 2),
      );
      await browser.saveScreenshot(join(artifacts, "SCT10-desktop.png"));
    }
    await restoreHandoffProbes();
    await clearAppData();
  });

  it("shows the delegated session bubble in the caller turn and reports completion back", async function () {
    this.timeout(900_000);
    await ensureReadonlyToolFixtureFile();
    await prepareV4ConversationE2E();
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await sendV4Prompt(buildReadonlyToolPrompt(`${CASE}_CALLER`));
    await waitForV4AssistantMessageContaining("upstream-e2e-ok", 90_000);
    const caller = await waitForV4Pane(
      (value) => !value.canStop && value.sessionId !== "draft",
      "SCT10 caller missing",
    );
    const callerId = caller.sessionId!;
    await installHandoffRpcProbe();

    const projects = await action<{
      projects: Array<{ project: NonNullable<SessionRef["project"]> }>;
    }>("projects", "Call ListProjects with query=ZCodeProject.");
    expect(projects.projects).toHaveLength(1);
    // 项目引用由合成模型从真实 ListProjects 回执里取（见上游夹具），这里只确认它唯一。
    expect(projects.projects[0]!.project.projectId).toBeTruthy();

    // 规格 0.16：派发前先把父会话切到非默认供应商/模型与非最高档位，再不传 model 调 CreateSession，
    // 验证新子会话完整继承父会话当前的 provider/model/thought，而不是回落 Host 全局默认。
    const defaultModelConfig = await getV4ModelConfig();
    const alternateProvider = process.env.E2E_PROVIDER_ALTERNATE_PROVIDER_ID || "e2e-upstream-alt";
    const alternateModel = process.env.E2E_PROVIDER_ALTERNATE_MODEL || "deepseek-v4-pro";
    const expectedThought = "high";
    expect(defaultModelConfig.provider).not.toBe(alternateProvider);
    await switchV4Model(alternateProvider, alternateModel, expectedThought);
    await browser.waitUntil(
      async () => {
        const current = await getV4ModelConfig();
        return (
          current.provider === alternateProvider &&
          current.model === alternateModel &&
          current.thought === expectedThought
        );
      },
      {
        timeout: 30_000,
        timeoutMsg: `SCT10 父会话没有切到目标非默认模型 ${alternateProvider}/${alternateModel}$${expectedThought}`,
      },
    );
    assertions.callerSwitchedModel = await getV4ModelConfig();
    // 修复原因：切模型 helper 收尾按的 Escape 偶发没把模型面板收起，面板的全屏遮罩会挡住后面所有
    // 真实点击（点气泡时报 element click intercepted）。这里显式等它收起，没收起就再收一次。
    await browser.waitUntil(
      async () => {
        const expanded = await $(`[data-testid="${TID_CHAT_MODEL_SELECT_TRIGGER}"]`).getAttribute(
          "aria-expanded",
        );
        if (expanded !== "true") return true;
        await browser.keys("Escape");
        return false;
      },
      {
        timeout: 10_000,
        interval: 200,
        timeoutMsg: "SCT10 模型面板没有收起，它的遮罩会挡住后面的点击",
      },
    );

    // 派发子会话：用受控流同时固定父会话后续流与子会话第一轮，先验证「父会话仍在运行期间
    // 气泡就已立即可见且呈运行态转圈」，再依次放开闸门验证跳转、状态切换与完成回报。
    await sendV4Prompt(
      `${CASE}_ACTION_CREATE: Call CreateSession in that project with prompt E2E_SCT10_TARGET (step marker E2E_SCT10_CREATE; do not pass requestId). Use complete identities from the earlier actual tool results. Do not navigate or invent a result. After the tool returns reply exactly SCT10_CREATE_RETURNED.`,
    );
    expect(await approveV4Permission()).toBe(true);
    await waitGate("sct10-target");
    await waitGate("sct10-create-returned");

    // 关键回归验证：父会话仍在运行（canStop === true）期间，气泡已经出现且显示运行态。
    // 注意：此时 sct10-create-returned 仍停在闸门上（请求为 pending），待放开后再按回执核对 childId。
    const callerRunning = await waitForV4Pane(
      (value) => value.sessionId === callerId && value.canStop,
      "SCT10 父会话在受控流闸门前不应提前结束",
      30_000,
    );
    expect(callerRunning.canStop).toBe(true);

    await browser.waitUntil(
      async () => {
        const current = await readDelegatedSessionBubble().catch(() => null);
        return (
          current !== null &&
          Boolean(current.sessionId) &&
          current.sessionId !== callerId &&
          current.clickable &&
          current.state === "running"
        );
      },
      {
        timeout: 30_000,
        timeoutMsg: "SCT10 父会话仍在运行时，子会话气泡没有立即可见或未进入 running 状态",
      },
    );
    const bubbleWhileRunning = await readDelegatedSessionBubble();
    expect(bubbleWhileRunning.clickable).toBe(true);
    expect(bubbleWhileRunning.state).toBe("running");
    // 再次确认父会话此时仍处于运行中，避免是在回合刚结束之后才读到的气泡。
    const callerStillRunning = await waitForV4Pane(
      (value) => value.sessionId === callerId && value.canStop,
      "SCT10 读取运行中气泡时父会话已经提前结束",
      5_000,
    );
    expect(callerStillRunning.canStop).toBe(true);
    assertions.bubbleWhileRunning = bubbleWhileRunning;
    if (artifacts) {
      await mkdir(artifacts, { recursive: true });
      await browser.saveScreenshot(join(artifacts, "SCT10-running-bubble.png"));
    }

    // 放开父会话闸门，让父会话这一轮正常收尾；此时子会话仍在跑。
    await releaseGate("sct10-create-returned");
    await waitForV4AssistantMessageContaining("SCT10_CREATE_RETURNED", 120_000);
    await waitForV4Pane((value) => !value.canStop, "SCT10 create caller has not completed");

    const createRequest = (await waitForUpstreamNetworkCapture("toolu_sct10_create")).requestJson;
    const created = readAppControlToolResult<Creation>(createRequest, "toolu_sct10_create", tools);
    expect(created).toMatchObject({ creation: "created", firstInput: "accepted" });
    const childId = created.session.sessionId;
    expect(childId).toBeTruthy();
    expect(bubbleWhileRunning.sessionId).toBe(childId);
    assertions.created = created;

    // 点击气泡跳到子会话：走真实的任务导航请求，不直接改 pane。
    await $(`[data-testid="${TID_DELEGATED_SESSION_BUBBLE}"]`).click();
    await waitForV4Pane(
      (value) => value.sessionId === childId,
      `SCT10 点击子会话气泡后没有跳到 ${childId}`,
      30_000,
    );
    assertions.navigatedTo = childId;

    // 核对子会话在省略 model 时完整继承了父会话的非默认供应商、模型与思考档位。
    await browser.waitUntil(
      async () => {
        const current = await getV4ModelConfig();
        return (
          current.provider === alternateProvider &&
          current.model === alternateModel &&
          current.thought === expectedThought
        );
      },
      {
        timeout: 30_000,
        timeoutMsg: `SCT10 子会话没有继承父会话模型 ${alternateProvider}/${alternateModel}$${expectedThought}`,
      },
    );
    const childModelConfig = await getV4ModelConfig();
    expect(childModelConfig).toMatchObject({
      provider: alternateProvider,
      model: alternateModel,
      thought: expectedThought,
    });
    assertions.childInheritedModel = childModelConfig;

    // 回到父会话并放开子会话闸门：子会话跑完后，气泡自动切回 idle，完成回报带来源进来。
    await selectV4TaskById(callerId);
    await waitForV4Pane((value) => value.sessionId === callerId, "SCT10 没有回到派发会话", 30_000);
    await releaseGate("sct10-target");

    // 回报是 Host 主动送回的一条输入；它带来源（子会话），父会话因此开新回合并回应。
    await browser.waitUntil(
      async () => (await readUserInputs()).some((input) => input.text.includes(REPORT_MARKER)),
      { timeout: 120_000, timeoutMsg: "SCT10 派发会话没有收到完成回报" },
    );
    const reportInput = (await readUserInputs()).find((input) =>
      input.text.includes(REPORT_MARKER),
    )!;
    expect(reportInput.sourceSessionId).toBe(childId);
    expect(reportInput.text).toContain(childId);
    assertions.reportInput = reportInput;

    // 父会话因回报自动开新回合：模型对它作出回应。
    await waitForV4AssistantMessageContaining("SCT10_REPORT_ACKNOWLEDGED", 120_000);
    await waitForV4Pane((value) => !value.canStop, "SCT10 回报轮没有结束");

    // 子会话已结束，原回合里的气泡应从 running 自动切为 idle。
    await browser.waitUntil(
      async () => {
        const current = await readDelegatedSessionBubble().catch(() => null);
        return current !== null && current.sessionId === childId && current.state === "idle";
      },
      { timeout: 30_000, timeoutMsg: "SCT10 子会话结束后气泡没有从 running 切回 idle" },
    );
    const bubbleAfterDone = await readDelegatedSessionBubble();
    expect(bubbleAfterDone.state).toBe("idle");
    assertions.bubble = bubbleAfterDone;

    // 派发关系不落进 CLI 的 parent_id：子会话是独立根会话。
    const tree = await readTree();
    const child = tree.tasks.find((task) => task.taskId === childId);
    expect(child).toBeDefined();
    expect(child?.forkedFromTaskId).toBeUndefined();
    assertions.task = child ?? null;
  });
});
