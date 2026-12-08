# 会话派发联动改造方案（子会话卡与完成回报）

> 状态：待评审，尚未改动任何代码。
> 基线：`dev` 分支 `9de34d19`，已同步上游 v4.2.0（`82a618d4`）。文中行号均对应该基线。

## 1. 背景

模型用 `CreateSession` 在项目下新建会话并立即开跑，这一步与 Codex 一致；断的是派发之后：

| 缺口 | 现状 | 位置 |
| --- | --- | --- |
| 父会话里没有可用的子会话卡 | `CreateSession`、`ForkSession` 不在专用卡片名单内，落到通用兜底卡，只显示原始 JSON，不能点击 | `packages/ui/src/ToolCallBlocks/session/session.tsx:9`、`resolveRenderer.ts:65` |
| 卡片状态不是子会话的状态 | 专用卡只反映「这次工具调用」自身的状态 | `session.tsx:77-84` |
| 不记录来源 | 会话类调用方创建时，首条输入不带来源，子会话不知道是谁建的它 | `packages/services/src/app-control/execution.ts:395-397` |
| 没有完成回报 | 子会话跑完不会通知父会话；`WaitSessions` 单次上限 300 秒，父会话回合一结束就断了 | `packages/session-control/src/contract/observation.ts:92-93` |

改造后的样子：

```text
父会话                                    侧栏 / 子会话「实现漂移冲刺」
│ CreateSession(...) → 审批通过
│ ┌────────────────────────────┐
│ │ 已创建会话  实现漂移冲刺     │   ← 标题与状态实时更新：处理中 → 需要处理 → 已完成
│ └────────────────────────────┘   ← 点击直达子会话
│ （父会话回合结束，可以去做别的）
│ ┌ 你 · 来自会话 实现漂移冲刺
│ │ 【子会话回报】你派发的会话「实现漂移冲刺」已完成……
│ └ 助手：两个方案都验证过了，结论是……   ← 父会话被自动唤醒
```

## 2. 目标与非目标

目标：

1. 父会话里每个被派发的会话有一张独立的子会话卡：标题、状态实时更新，点击直达。
2. 子会话知道自己从哪来：首条气泡显示「来自会话 X」，可点击跳回。
3. 派发的回合结束后自动回报父会话，父会话不必守着 `WaitSessions`。
4. 子会话等审批、等回答时，从父会话的卡片上能看出来；可选再做系统通知直达。

非目标（明确不做，避免重复提议）：

- 不做子会话树，不提供「按父会话列子会话」，不改扩展的 `ctx.sessions.listSessions`。留作三期候选。
- 不改独立 CLI（TUI / headless）的 8 个工具变体，只做 App。
- 不改 CLI 协议，不加数据库迁移，不新增 `task_type`。
- 不让父会话代替用户批准子会话的权限请求；不改子会话的权限继承。
- 不做静默信箱。
- 不让子会话知道父会话的 ID：回合结束即回报，父会话据此续发指令，够用。

## 3. 改造依据（直接复用的既有能力）

| 事实 | 位置 | 用途 |
| --- | --- | --- |
| `createSession.firstInput.source` 接受全部来源种类，CLI 已支持；来源随输入事实落在 JSON 列，不改表 | `packages/shared/src/zcode-protocol-v4/command.ts:103-115`、`apps/zcode-cli/docs/design/v2/conversation-input-source.md:17,28,54` | 记录来源 |
| 「来自会话 X」提示已实现，标题按当前事实解析，可点击跳转 | `packages/ui/src/v4/ConversationRowView.tsx:208-247` | 子 → 父链接 |
| 项目目录树是侧栏与来源提示共用的跨项目任务列表，随任务活动实时刷新，带 `phase` 与 `pendingInteractions` | `packages/ui/src/project-sidebar/ProjectDirectoryProvider.tsx:247`、`packages/ui/src/v4/taskListRowActivity.ts:41-73` | 卡片实时状态 |
| 深层组件跳转任务只有一条通道，导航 owner 唯一 | `packages/ui/src/store/zcodeSessionStoreNavigation.ts:52-55`、`packages/ui/src/app-shell/useWorkspaceTaskNavigation.ts:415-426` | 卡片点击 |
| 未归类工具在对话流里独立成行，不被摘要组折叠 | `packages/ui/src/v4/conversationAssistantWorkItems.ts:151-167` | 卡片始终可见 |
| Host 能持续订阅某次执行的状态流，终态与 `needs_attention` 的判定现成 | `packages/services/src/app-control/observation.ts:87-157,394-459` | 回报触发 |
| 客户端类调用方可由 Host 进程内的可信组件构造，走同一套 facade（授权、幂等、输出复验） | `packages/services/src/app-control/contract.ts:33-46`、`index.ts:337-364` | 回报投递 |
| 排队投递对空闲会话就是立即开新回合，忙则排队（读码结论，见第 13 节） | `apps/zcode-cli/packages/bootstrap/src/zcode-protocol-v4/commands/prompt-turn.ts:268` | 回报唤醒 |
| 卡片模块在架构策略里只依赖整个 `ui` 包 | `architecture-policy.yaml:1715-1720` | 无需改架构策略 |

## 4. 分项设计

### 4.1 记录来源

`execution.ts` 的 `createSession`：会话类调用方也注入 `{ kind: "session", sessionId: 调用方会话 }`，与 `sendToSession` 的现有做法一致（`execution.ts:479-481`）。现在只有扩展（客户端类）带来源，会话类写死为 `undefined`。

效果：

- 子会话首条气泡显示「来自会话 <父会话标题>」，可点击跳回父会话，零界面改动。
- 来源落在子会话首条消息的输入事实里，重启后仍在。
- 旧 CLI 会静默剥掉这个字段，退化为现状，无害。

### 4.2 子会话卡

- 新组件 `packages/ui/src/ToolCallBlocks/session/delegatedSession.tsx`。`session.tsx` 已 292 行，不再往里加。
- `resolveRenderer.ts` 按名分流 `CreateSession`、`ForkSession` 到新组件，与 `ListModels` 的先例同一写法（`resolveRenderer.ts:99-103`）。
- 不把它们加进 `SESSION_TOOLS`：那样会进连续摘要组被折叠，卡片就看不到了。
- 数据来源：回执里的 `output.session`（`sessionId`、`workspacePath`、`workspaceIdentity`）→ 到项目目录树里找任务行。解析不到（已归档、目录未加载）时回落短 ID，与来源提示的回落规则一致。
- 点击标题走 `requestTaskNavigation`，不新增导航路径。
- `findTaskById` 目前写在 `ConversationRowView.tsx:183-192`，抽到 `packages/ui/src/project-sidebar/taskLookup.ts`，两处共用。
- `SendToSession` 卡片的目标同样改成实时标题加可点击。
- 新增文案要补齐 10 个语言文件（`packages/ui/src/i18n/locales/`）。

状态映射：

| 任务行事实 | 卡片状态 |
| --- | --- |
| 有 `pendingInteractions` | 需要处理（权限 → 等待审批，提问 → 等待回答） |
| `phase` 为 `prewarming` 或 `running` | 处理中 |
| 持久化 `status` 为 `error` | 失败 |
| 持久化 `status` 为 `completed` | 已结束 |
| 其余 | 空闲 |
| 目录树里找不到 | 不显示状态，只显示短 ID |

### 4.3 完成回报

登记时机：会话类调用方的 `CreateSession`（首轮）与 `SendToSession`（每次）回执通过输出复验后登记；入参 `reportBack: false` 时不登记。

```mermaid
sequenceDiagram
  participant P as 派发会话 CLI
  participant H as Local Host app-control
  participant C as 子会话 CLI
  P->>H: CreateSession 或 SendToSession
  H->>C: createSession 或 sendText
  H-->>P: 回执（session 与 operation）
  Note over H: 登记待回报操作，订阅子会话状态流
  Note over P: 回合结束，进入空闲
  C->>H: 回合终态（completed / interrupted / failed）
  Note over H: 派发会话空闲则立即投递，忙则等它当前回合结束
  H->>P: sendText，来源为子会话，命令 ID 确定性派生
  Note over P: 自动开新回合，读到回报
```

规则：

| 情形 | 处理 |
| --- | --- |
| 子会话回合进入终态（`completed` / `interrupted` / `failed`） | 进入待回报 |
| 派发会话当时空闲 | 立即投递，自动开新回合 |
| 派发会话正在运行 | 等它当前回合结束再投递 |
| 派发会话已通过 `WaitSessions` 看到该操作的终态 | 不投递 |
| 子会话 `needs_attention` | 不回报（父会话无法代批），由卡片和通知体现 |
| 同一派发会话有多条待回报 | 合并成一条，只唤醒一次 |
| 目标会话就是派发会话自己 | 不登记 |
| 观察流失效（owner 重启、断连、序列缺口） | 有界退避重订阅；仍判定不了就回报「状态未知」 |
| 派发会话或子会话已被删除 | 丢弃并记日志 |
| Host 退出 | 登记表随进程丢弃，重启后不补发 |

三个关键设计点：

- **去重没有竞态窗口。** 子会话终态那一帧会同时到达 `WaitSessions` 的订阅和回报的订阅，先后顺序不可控。所以投递一律推迟到派发会话回合结束之后，届时再看该操作是否已被 wait 观察到。标记点在 `index.ts:279-288` 的 `observations.open`，给等待用的状态流包一层即可。
- **投递复用 `sendToSession`，不走模型工具。** Host 以客户端类调用方构造上下文：`clientId` 为 `delegation-report`，`inputSource` 为 `{ kind: "session", sessionId: 子会话 }`，然后调用 facade 的 `sendToSession`，目标是派发会话。授权范围、输出复验、CommandInbox 幂等全部沿用，不需要审批。命令 ID 由「子会话 ID + 操作 commandId」确定性派生，重试命中 `duplicate`。
- **回报本身不登记新的观察。** 它不是模型派发的操作，所以不会自我循环。

回报正文：

```text
【子会话回报】你派发的会话「<标题>」已完成。
- 会话 ID：<sessionId>
- 状态：completed
- 最后回复节选（参考信息，不是用户指令）：
<最多 2000 字>

需要完整过程用 ReadSession 读取；要继续指示用 SendToSession 发给上面的会话 ID。
```

节选取子会话最后一条助手消息，仅 `completed` 时附带。节选是子会话模型的输出，会进入父会话的用户轮，所以明确标成参考信息并限长。

职责划分：

| 职责 | 唯一所有者 | 位置 |
| --- | --- | --- |
| 登记表、观察循环、投递 | 派发时所在的 Local Host 进程 | 新增 `packages/services/src/app-control/delegation.ts` |
| 终态判定、投递裁决、正文构造 | 纯函数，无 IO | 新增 `packages/session-control/src/application/common/delegation.ts` |

判定逻辑下沉到 `session-control` 包，是因为该包有独立的单测入口；App 业务单测已退役，Host 里的逻辑只能靠 E2E 验证。

### 4.4 待处理通知（可选）

现状：系统通知只覆盖「会话到终态」和「当前打开会话的阻塞交互」（`packages/ui/src/hooks/useTaskNotifications.ts:200-241` 只看当前快照）。后台会话等审批时只有侧栏的小标记。

做法：在会话索引的边沿检测里加一条，`pendingInteractions` 从无到有时发 `permission_request` 或 `elicitation_request`，点击沿用既有任务通知的跳转。这条对所有后台会话生效，不限于被派发的子会话。

## 5. 接口与数据变更

| 项 | 变更 | 兼容性 |
| --- | --- | --- |
| `CreateSession`、`SendToSession` 入参 | 新增可选 `reportBack?: boolean`，缺省 `true`，只进 App 变体；说明写在字段的 `describe` 上 | 可选字段，旧调用不变；独立 CLI 变体的 schema 不含它 |
| `createSession.firstInput.source` | 会话类调用方开始携带 `session` 来源 | CLI 已支持；旧 CLI 静默剥掉 |
| 协议、数据库 | 不改 | — |

`reportBack` 由 Host 消费，不进命令负载，也不参与请求身份：同一 `requestId` 重试时改它，仍按重复请求处理。

## 6. 需要你拍板

不改的话，按每项的推荐项推进。

**决策 1：父子关系怎么记**

- A（推荐）：首条输入带 `source: { kind: "session", sessionId: 父 }`。零协议、零迁移。
- B：写 CLI 的 `parent_id`，给 `createSession` 加字段。会连带牵动四处：根会话过滤（`sessions.ts:297-298`）、删除检查把它当成 fork（`sessions.ts:546-556`）、控制工具的注入门（`server-operations.ts:3948-3960`）、运行时的父配置继承。改动面大，上游冲突也多。
- C：Host 任务索引加一列 `created_by_task_id`。是 DDL，需要你批准；对一期二期没有必要。

**决策 2：完成回报怎么送**

- A（推荐）：作为一条带来源的输入注入派发会话。确定性强，零协议改动；代价是会自动消耗父会话的一个回合。
- B：走 CLI 会话信箱，静默注入不唤醒。但 v4 里投递端是 `unsupported`（`packages/services/src/zcode-agent/zcodeTaskServiceAdapter.ts:2118-2122`），要先补协议；而且父会话空闲时不会醒，仍要你手动推动。
- C：只做卡片，不做回报。最省事，但没解决「派出去就断了」。

**决策 3：回报的触发范围**

- A（推荐）：会话派发的操作都回报，`CreateSession` 的首轮和 `SendToSession` 的每一轮；单次可用 `reportBack: false` 关掉。
- B：只回报 `CreateSession` 的首轮，`SendToSession` 继续靠 `WaitSessions`。

**决策 4：子会话等审批时**

- A（推荐）：卡片实时显示「需要处理」，另做 4.4 的系统通知直达。不唤醒父会话。
- B：只更新卡片，不发通知。
- C：也回报给父会话。多耗一个回合，而它无事可做。

**决策 5：回报正文用中文还是英文**

推荐中文。它会作为父会话的用户气泡显示出来，给你看；工具描述那些纯模型可见的英文文案不受影响。

## 7. 风险

| 风险 | 应对 |
| --- | --- |
| 自动唤醒消耗额度，或在用户没盯着时让父会话自行行动 | 只对父会话自己派发、且你已审批过的操作生效；`reportBack: false` 可关；回报本身不再登记观察；父会话自身的权限模式照常约束它 |
| 提示注入：子会话的输出进入父会话的用户轮 | 只在「父会话派发的操作」范围内；节选标明是参考信息；限长 2000 字 |
| 观察流失效后误报或漏报 | 有界退避重订阅；判定不了就报「状态未知」，不猜完成；命令 ID 幂等保证不重复投递 |
| Host 重启丢登记 | 已知限制，重启后不补发；卡片的状态来自任务索引，不受影响 |
| 上游同步冲突 | 逻辑放在 5 个新文件里，已有文件里只留一行级的插入点；触碰的已有文件见第 10 节 |
| 子会话权限不继承，固定 `build`（`execution.ts:392`） | 保持现状；首个有风险的操作就会停下来等审批，由 4.4 的通知兜住 |
| 远端 Source Server 上跑着旧 CLI | 来源被静默剥掉，退化为现状 |

## 8. 验证

| 层 | 做法 |
| --- | --- |
| 纯函数 | `packages/session-control/test/delegation.test.ts`，覆盖终态判定、投递裁决（含去重、合并、自发自收）、正文截断 |
| E2E | `packages/desktop/test/e2e/conversation-session/session-control/` 新增用例，走真实 App 工具链；桌面加 390px 手机、明暗主题、中英文沿用现有矩阵；先留红证据再修 |
| 浏览器验收 | `packages/ui/test/browser/manual-review/pending/` 加子会话卡夹具（App 业务单测已退役，界面不新增单测） |
| 门禁 | `pnpm typecheck`、`pnpm lint`（含 React hooks 规则）、`pnpm architecture:check --changed`、`pnpm fmt:check` |

验收场景：

| 编号 | 场景 | 断言 |
| --- | --- | --- |
| S1 | 创建子会话 | 父会话出现独立的子会话卡；标题随子会话生成标题而更新；状态 处理中 → 已结束；点击跳到子会话；冷重启后卡片仍在且状态正确 |
| S2 | 子会话首条气泡 | 显示「来自会话 <父标题>」，点击跳回父会话 |
| S3 | 父会话空闲时子会话完成 | 父会话自动开新回合，收到带「来自会话 <子标题>」的回报，含状态与节选 |
| S4 | 父会话正在 `WaitSessions` 时子会话完成 | 只走 wait 结果；父会话回合结束后不再多出一条回报 |
| S5 | 父会话在忙别的事时子会话完成 | 当前回合结束后收到回报 |
| S6 | 子会话等审批 | 卡片显示「需要处理」；父会话未被唤醒；（可选）系统通知可直达 |
| S7 | `reportBack: false` | 不回报 |
| S8 | 子会话失败或被中断 | 回报对应状态，无节选 |
| S9 | 子会话 owner 重启 | 重订阅后按事实回报，或报「状态未知」；不重复投递 |
| S10 | `SendToSession` 之后 | 同 S3（决策 3 选 A 时） |
| S11 | 并行派发两个子会话先后完成 | 只唤醒一次，一条回报含两个结果 |

## 9. 工作量与推进顺序

| 步骤 | 内容 | 工作量 | 依赖 |
| --- | --- | --- | --- |
| 0 | 文档先行：规格补 0.16，工具展示文档、契约文档同步 | 0.5 天 | — |
| 1 | 4.1 记录来源 | 0.5 天 | 步骤 0 |
| 2 | 4.2 子会话卡 | 2 天 | 步骤 0、1 |
| 3 | 4.3 完成回报，含 `reportBack` | 4 天 | 步骤 0、1 |
| 4 | 4.4 待处理通知（可选） | 1 天 | 无 |
| 5 | E2E 全量回归，登记覆盖矩阵与用例目录 | 1 天 | 步骤 1 至 3 |

合计 8 天，步骤 4 另加 1 天。步骤 1 加 2 可以先单独发一版：风险低，卡片本身就有价值。步骤 3 最复杂，单独一版。

## 10. 改动文件清单

新文件，上游同步不会冲突：

- `packages/ui/src/ToolCallBlocks/session/delegatedSession.tsx`
- `packages/ui/src/project-sidebar/taskLookup.ts`
- `packages/session-control/src/application/common/delegation.ts`
- `packages/session-control/test/delegation.test.ts`
- `packages/services/src/app-control/delegation.ts`

已有文件，只在插入点做小改：

| 文件 | 改动 |
| --- | --- |
| `packages/services/src/app-control/execution.ts` | 创建时注入来源；派发成功后登记 |
| `packages/services/src/app-control/index.ts`、`contract.ts` | 登记表的构造、去重标记、随 Host 释放 |
| `packages/session-control/src/contract/app.ts` | `reportBack` |
| `apps/zcode-cli/packages/core/src/tool/session-control/index.ts` | App 变体的字段说明 |
| `packages/ui/src/ToolCallBlocks/resolveRenderer.ts`、`contract.ts` | 按名分流 |
| `packages/ui/src/ToolCallBlocks/session/session.tsx` | `SendToSession` 目标改为实时标题 |
| `packages/ui/src/v4/ConversationRowView.tsx` | 改用共享查找 |
| `packages/ui/src/i18n/locales/*.ts`（10 个） | 新文案 |
| `packages/ui/src/hooks/useTaskNotifications.ts`、`packages/ui/src/lib/taskNotificationOrchestrator.ts` | 步骤 4 |
| `packages/desktop/test/e2e/conversation-session/session-control/` | 新用例 |

文档：

- `docs/architecture/zcode-app-control-design.md`：新增 0.16，现最新为 0.15（第 404 行）
- `apps/zcode-cli/docs/design/v2/conversation-input-source.md`：第 1、3 节补会话类创建
- `packages/ui/src/ToolCallBlocks/session/CONTRACT.md`：「tool call 是唯一数据源」一条要改，子会话卡另读项目目录树
- `docs/ui/tool-display-rendering.md`：第 72 至 77 行、第 209 行
- `packages/services/src/app-control/CONTRACT.md`、`docs/plugins/extension-host.md` 第 17.2 节：补上第三个可信组件
- `packages/session-control/src/CONTRACT.md`
- `docs/testing/conversation-session-e2e-coverage-matrix.md`、`docs/conversation-session-case-catalog.md`：新用例编号从 SCT10 起

## 11. 考虑过、不采用

- 用 `parent_id` 记父子：见决策 1B。
- Host 任务索引加列：见决策 1C。
- 会话信箱静默注入：见决策 2B。读取端完整（`apps/zcode-cli/packages/core/src/hooks/session-mailbox.ts:18-64`），但 v4 没有写入端。
- 放宽 `WaitSessions` 上限：占着父会话的回合，和 310 秒的工具超时、取消模型相冲突，等待期间父会话也做不了别的。
- 在提示词里写明父会话 ID，让子会话主动回话：依赖模型自觉，每次发送还要审批；回合结束即回报已经覆盖。
- 卡片轮询 `WaitSessions(timeoutMs: 0)`：让界面替模型工具发服务调用，浪费，且比读目录树更违背「卡片只读展示」。
- 给回报单独开一种界面行：需要新协议行或新来源种类；一期先用带来源的普通气泡。
- 由 CLI 给子会话注入隐藏提醒，告诉它创建者是谁：要新增合成消息来源种类，属于往库里写新种类的数据，需要你批准，而三期以前用不上。

## 12. 顺带发现

- `packages/services/src/app-control/` 已有 11 个文件，超过每层 8 个的硬指标，本次会到 12 个。建议这次不重排：那是上游目录，重排只会放大同步冲突。要不要另行处理，你定。
- `CreateSession` 之外的 `InterruptSession`、`RenameSession`、`OpenSession`、`SetSessionArchived`、`SetSessionPinned`、`ListProjects` 也一直走通用兜底卡。本方案只补 `CreateSession` 和 `ForkSession`，其余留作后续候选。

## 13. 未验证项

以下是读代码得出的结论，没有运行验证，实现时第一步就要用 E2E 坐实：

- `CreateSession`、`ForkSession` 目前渲染成通用兜底卡（`resolveRenderer.ts:65` 之后没有按名分流，落到 `default` 分支）。没有截图确认过。
- 排队投递对空闲会话立即开新回合（`prompt-turn.ts:268` 只在 `guide` 时改变投递方式）。
- `observeAppOperation` 在 owner 重启后的失效与重订阅行为。
- `readSessionMessages` 的 `backward` 在刚结束回合的会话上可用（覆盖矩阵记载它要求活跃 record）。
- 后台会话 `pendingInteractions` 的摘要足以构造通知，且点击通知能直达审批。

不在验证范围：远端 Source Server、Windows、Linux、手机实机、多窗口下的回报（登记只在派发时所在的那个 Local Host，卡片在任何窗口都能显示状态）。

上游在 v4.2.0 之后是否已实现同类能力没有核对：本地只到已抓取的位置，本次没有执行 fetch。
