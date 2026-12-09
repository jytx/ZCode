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
│ （父会话还在回复，气泡先不出现）
│ 已在《海风急单》项目下创建并启动新会话……
│ ┌────────────────────────────────────┐
│ │ ◌  实现漂移冲刺                     │   ← 运行中：图标转圈
│ │    《海风急单》0.9.2 已启动，停在…    │   ← 一行预览，跟随子会话最新回复
│ └────────────────────────────────────┘   ← 整卡可点，跳到子会话
│
│   ……子会话结束后……
│ ┌────────────────────────────────────┐
│ │ ◯  实现漂移冲刺                     │   ← 已结束：变为气泡图标
│ │    送完两单后可选「漂移冲刺」……      │
│ └────────────────────────────────────┘
│ （父会话回合早已结束，状态照样实时更新）
│ ┌ 你 · 来自会话 实现漂移冲刺
│ │ 【子会话回报】你派发的会话「实现漂移冲刺」已完成……
│ └ 助手：两个方案都验证过了，结论是……   ← 父会话被自动唤醒
```

## 2. 目标与非目标

目标：

1. 父会话那句话下面挂一个子会话气泡，形态照 Codex：图标加标题加一行预览，整卡可点。子会话运行时图标转圈，结束后变成气泡图标，点击跳到子会话。
2. 子会话知道自己从哪来：首条气泡显示「来自会话 X」，可点击跳回。
3. 派发的回合结束后自动回报父会话，父会话不必守着 `WaitSessions`。
4. 子会话等审批、等回答时，从父会话的气泡上能看出来；可选再做系统通知直达。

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
| 项目目录树是侧栏与来源提示共用的跨项目任务列表，随任务活动实时刷新，带 `phase` 与 `pendingInteractions` | `packages/ui/src/project-sidebar/ProjectDirectoryProvider.tsx:247`、`packages/ui/src/v4/taskListRowActivity.ts:41-73` | 气泡的状态 |
| 深层组件跳转任务只有一条通道，导航 owner 唯一 | `packages/ui/src/store/zcodeSessionStoreNavigation.ts:52-55`、`packages/ui/src/app-shell/useWorkspaceTaskNavigation.ts:415-426` | 气泡点击 |
| 回合尾部有一层「结果/运行卡」：工作流运行卡在联接后立即出现，定时任务卡、闲时任务卡挂在最后一段正文之后、操作栏之前 | `packages/ui/src/v4/ConversationTurnGroup.tsx:397-440,1376-1416,1578-1588` | 气泡的挂载位置 |
| 侧栏任务行的运行中转圈图标 | `packages/ui/src/project-sidebar/grouped/task-row.tsx:207` | 气泡的运行态图标 |
| 会话索引已经带最后一条助手消息的预览，上限 120 字；界面还没用上 | `packages/shared/src/zcode-protocol-v4/sessions-index.ts:60`、`apps/zcode-cli/packages/bootstrap/src/zcode-protocol-v4/sessions-index-projection.ts:30-43` | 气泡的预览行 |
| Host 能持续订阅某次执行的状态流，终态与 `needs_attention` 的判定现成 | `packages/services/src/app-control/observation.ts:87-157,394-459` | 回报触发 |
| 客户端类调用方可由 Host 进程内的可信组件构造，走同一套 facade（授权、幂等、输出复验） | `packages/services/src/app-control/contract.ts:33-46`、`index.ts:337-364` | 回报投递 |
| 排队投递对空闲会话就是立即开新回合，忙则排队（读码结论，见第 13 节） | `apps/zcode-cli/packages/bootstrap/src/zcode-protocol-v4/commands/prompt-turn.ts:268` | 回报唤醒 |
| 架构门禁只约束新增文件：必须落在受管模块内；修改既有文件不受限 | `scripts/architecture/violations.mjs:89-113`（只查 `--diff-filter=A` 的文件）、`architecture-policy.yaml:291-322` | 决定新文件落点，不需要改架构策略 |

## 4. 分项设计

### 4.1 记录来源

`execution.ts` 的 `createSession`：会话类调用方也注入 `{ kind: "session", sessionId: 调用方会话 }`，与 `sendToSession` 的现有做法一致（`execution.ts:479-481`）。现在只有扩展（客户端类）带来源，会话类写死为 `undefined`。

效果：

- 子会话首条气泡显示「来自会话 <父会话标题>」，可点击跳回父会话，零界面改动。
- 来源落在子会话首条消息的输入事实里，重启后仍在。
- 旧 CLI 会静默剥掉这个字段，退化为现状，无害。

**补充（2026-12-08 试用反馈后新增）：默认继承派发会话模型。**

试用中发现，父会话在桌面端手动切到非默认供应商/模型后，调用 `CreateSession` 省略 `model` 时，原先直接落到 Host 全局的 `view.preferredSelection`（个人配置里的 `defaultModelSelection` 或第一个非隐藏 Provider 的首个模型），既不继承父会话当前模型，也不读桌面输入框 Recent；一旦默认通道额度耗尽，模型被迫改走 `ListModels` 另挑其他供应商。

改造后（会话工具设计 0.16）：仅当**会话类调用方**调用 `CreateSession` 且省略 `model` 时，Host 读取派发会话当前快照的 `config`（`modelSelection` / `provider` / `model` / `thought`），经当前 `ModelSelectionView` 校验未隐藏且有效后直接继承（原模型仍在但思考档位失效时补同模型最高档）；读取失败或模型已不可用时回落 `view.preferredSelection`。显式传 `model` 与客户端类调用方保持原规则不变；同步更新 `CreateSession` 和 `ListModels` 的模型面说明。

### 4.2 子会话气泡

形态照 Codex：一张圆角卡，左侧图标，右侧两行（标题、一行预览），整卡可点击，悬停提示完整标题。

挂载位置是**回合尾部**，也就是父会话那句话的下面。做法照定时任务卡那条缝：

- 新增 `packages/ui/src/project-sidebar/delegated-session/`：气泡本体（`DelegatedSessionBubble.tsx`，自己读目录树、自己发跳转）与气泡数据的纯解析（`cards.ts`）。放在这里有两个原因：它是受管模块，架构门禁要求新文件必须落在受管模块内；读目录树的 hook 本来就在这个模块里，从别的受管模块调它算深层导入。
- 气泡再分两层：`DelegatedSessionBubbleView` 是纯展示层（状态决定图标与第二行，标题与预览由调用方给），`DelegatedSessionBubble` 才是读目录树、发跳转的那层。这样浏览器验收夹具能直接渲染展示层核对六种状态，不必起一个带目录树的完整界面。
- 从本轮工具行里挑出成功的 `CreateSession`、`ForkSession` 并渲染，照定时任务卡那条缝写进 `ConversationTurnGroup.tsx`。那个文件已经很长，解析逻辑放到 `cards.ts`，接线只留几行。
- 工具行本身并进会话工具的摘要组，不再独立成行：`conversationAssistantWorkItems.ts:156` 的判定扩两个名字。否则正文上方一张、下方一张，重复。
- 与工作流运行卡同一规则，不加 `unit.isRunning` 门：只要 `CreateSession`/`ForkSession` 工具行成功返回回执，气泡即刻出现在回合尾部，不等父会话整轮结束。否则父会话在创建后紧接着调用 `WaitSessions` 等待子会话的整段时间里，用户只能看到折叠后的「等待会话」工具行，看不到正在运行的子会话气泡，也无法中途点击跳转。

图标就是状态：

| 子会话状态 | 图标 |
| --- | --- |
| 运行中 | 转圈，侧栏任务行同一套 |
| 等审批或等回答 | 感叹号，警示色 |
| 已结束 | 气泡图标 |
| 失败 | 叉，错误色 |
| 目录树里找不到这个任务（已归档、目录未加载） | 不显示状态图标，标题回落短 ID，不可点击 |

状态读项目目录树任务行的实时活动信息，与侧栏同步，不轮询。

预览行：

- 运行中和已结束时，显示子会话最后一条助手消息的开头，最多 120 字。
- 等审批或等回答时，显示「等待审批」或「等待回答」。
- 这份预览 CLI 的会话索引已经在产出，只是没接到任务行上。要接通，得在窗口 Host 下发给界面的任务活动对象上加一个可选字段，共三处小改，见第 5 节。

点击：整卡触发 `requestTaskNavigation`，跳到子会话，不新增导航路径。

另外两处顺带的改动：`findTaskById` 目前写在 `ConversationRowView.tsx:183-192`，并到目录树自己的纯查询层（`packages/ui/src/project-sidebar/view.ts`），两处共用；新增文案补齐有 `conversation.*` 命名空间的 7 个语言文件（`packages/ui/src/i18n/locales/`），ja-JP / ko-KR / ru-RU 三个语言包没有这个命名空间，按既有做法回退 en-US。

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
| 子会话 `needs_attention` | 不回报（父会话无法代批），由气泡和通知体现 |
| 同一派发会话有多条待回报 | 合并成一条，只唤醒一次；正文按会话分组，同一子会话的首轮与后续各轮并在一项里 |
| 目标会话就是派发会话自己 | 不登记 |
| 观察流失效（owner 重启、断连、序列缺口） | 有界退避重订阅；仍判定不了就回报「状态未知」 |
| 派发会话或子会话已被删除 | 丢弃并记日志 |
| Host 退出 | 登记表随进程丢弃，重启后不补发 |

三个关键设计点：

- **去重的读取时机决定有没有竞态窗口。** 子会话终态那一帧会同时到达 `WaitSessions` 的订阅和回报的订阅，先后顺序不可控。所以投递一律推迟到派发会话回合结束之后，届时再看该操作是否已被 wait 观察到。标记点在 `index.ts:279-288` 的 `observations.open`，给等待用的状态流包一层即可。**关键是这个「再看」必须发生在等待之后**：冲刷启动时 wait 未必已经观察到终态（终态可能还没到，或 wait 的订阅还没建立），此时读到的集合是空的；等待期间 wait 的打标会写进当时那个集合，冲刷若提前取值就看不到它。CLI 侧确认了这一点——conversation topic 的帧按订阅者各自独立定时器投递，跨订阅者没有顺序保证，去重不能依赖帧到达顺序，只能依赖读取时机。（2026-12-09 的试用与修复记录见文末）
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
| 窗口 Host 下发给界面的任务活动对象 | 新增可选 `lastAssistantPreview`，上限 120 字 | 这是 Host 与界面之间的内部对象，不是 CLI 协议；两者同包发布，没有版本偏差 |
| CLI 协议、数据库 | 不改 | — |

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
- C：只做气泡，不做回报。最省事，但没解决「派出去就断了」。

**决策 3：回报的触发范围**

- A（推荐）：会话派发的操作都回报，`CreateSession` 的首轮和 `SendToSession` 的每一轮；单次可用 `reportBack: false` 关掉。
- B：只回报 `CreateSession` 的首轮，`SendToSession` 继续靠 `WaitSessions`。

**决策 4：子会话等审批时**

- A（推荐）：气泡的图标变成感叹号，另做 4.4 的系统通知直达。不唤醒父会话。
- B：只更新气泡图标，不发通知。
- C：也回报给父会话。多耗一个回合，而它无事可做。

**决策 5：回报正文用中文还是英文**

推荐中文。它会作为父会话的用户气泡显示出来，给你看；工具描述那些纯模型可见的英文文案不受影响。

**决策 6：气泡的预览行**

- A（推荐）：接会话索引里现成的预览。要在任务活动对象上加一个可选字段，三处小改：`packages/shared/src/zcode-protocol-v4/controller.ts:79-88`、`packages/desktop/src/host/windowHostControllerService.ts:124-132`、`packages/ui/src/v4/taskListRowActivity.ts`。
- B：不显示预览，气泡只有图标和标题。零额外改动。
- C：每张气泡自己去读子会话的消息。界面为气泡发服务调用，跨项目、远程工作区还得各找各的服务，不划算。

## 7. 风险

| 风险 | 应对 |
| --- | --- |
| 自动唤醒消耗额度，或在用户没盯着时让父会话自行行动 | 只对父会话自己派发、且你已审批过的操作生效；`reportBack: false` 可关；回报本身不再登记观察；父会话自身的权限模式照常约束它 |
| 提示注入：子会话的输出进入父会话的用户轮 | 只在「父会话派发的操作」范围内；节选标明是参考信息；限长 2000 字 |
| 观察流失效后误报或漏报 | 有界退避重订阅；判定不了就报「状态未知」，不猜完成；命令 ID 幂等保证不重复投递 |
| Host 重启丢登记 | 已知限制，重启后不补发；气泡的状态来自任务索引，不受影响 |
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
| S1 | 创建子会话 | `CreateSession` 成功返回后（即使父会话仍在运行或正在 `WaitSessions`），回合尾部立即出现子会话气泡；子会话运行时图标转圈，结束后自动变为静态气泡图标；预览行跟随子会话最新回复；点击跳到子会话；冷重启后气泡仍在且状态正确 |
| S2 | 子会话首条气泡 | 显示「来自会话 <父标题>」，点击跳回父会话 |
| S3 | 父会话空闲时子会话完成 | 父会话自动开新回合，收到带「来自会话 <子标题>」的回报，含状态与节选 |
| S4 | 父会话正在 `WaitSessions` 时子会话完成 | 只走 wait 结果；父会话回合结束后不再多出一条回报 |
| S5 | 父会话在忙别的事时子会话完成 | 当前回合结束后收到回报 |
| S6 | 子会话等审批 | 气泡图标变为感叹号；父会话未被唤醒；（可选）系统通知可直达 |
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
| 2 | 4.2 子会话气泡 | 2.5 天 | 步骤 0、1 |
| 3 | 4.3 完成回报，含 `reportBack` | 4 天 | 步骤 0、1 |
| 4 | 4.4 待处理通知（可选） | 1 天 | 无 |
| 5 | E2E 全量回归，登记覆盖矩阵与用例目录 | 1 天 | 步骤 1 至 3 |

合计 8.5 天，步骤 4 另加 1 天。步骤 1 加 2 可以先单独发一版：风险低，气泡本身就有价值。步骤 3 最复杂，单独一版。

## 10. 改动文件清单

新文件，上游同步不会冲突，全部落在受管模块内：

- `packages/ui/src/project-sidebar/delegated-session/cards.ts`：气泡数据的纯解析（从本轮工具回执里认出派发出去的那个会话）
- `packages/ui/src/project-sidebar/delegated-session/DelegatedSessionBubble.tsx`：气泡本体，自己读目录树、自己发跳转
- `packages/session-control/src/application/common/delegation.ts`：终态判定、投递裁决、请求身份、节选与正文构造
- `packages/session-control/test/delegation.test.ts`：上面这些纯函数的单测
- `packages/services/src/app-control/delegation.ts`：登记表与冲刷
- `packages/services/src/app-control/delegation/contract.ts`：Host 侧的共用类型（登记表条目、回执、tracker 接口）
- `packages/services/src/app-control/delegation/observation.ts`：三个只读观察原语（终态、空闲、节选）
- `packages/services/src/app-control/delegation/delivery.ts`：等派发会话空闲、裁决、合并与投递
- `packages/services/src/app-control/delegation/tracking.ts`：facade 上的两个拦截点（登记与打标）
- `apps/zcode-cli/packages/core/tests/session-control/report-back.test.ts`：`reportBack` 的工具面回归
- `packages/desktop/test/e2e/fixtures/upstream/conversation-session/app-control-delegated-session.json` 与 `packages/desktop/test/e2e/fixtures/cases/conversation-session/app-control-delegated-session.json`：SCT10 的合成模型夹具

Host 侧按职责拆成 `delegation.ts` 加 `delegation/` 四个文件：登记表是唯一所有者，纯类型下沉到 `contract.ts`，
这样依赖方向单一——入口文件与三个子文件都只依赖 `contract.ts`，彼此不互相引用，避免出现循环依赖。

已有文件，只在插入点做小改：

| 文件 | 改动 |
| --- | --- |
| `packages/services/src/app-control/execution.ts` | 创建时注入来源 |
| `packages/services/src/app-control/index.ts` | 构造 tracker、打包 facade、在 wait 的状态流上打标 |
| `packages/session-control/src/contract/app.ts` | `reportBack` |
| `packages/session-control/src/application/app/index.ts` | 公开纯判定给 App owner |
| `apps/zcode-cli/packages/core/src/tool/session-control/index.ts` | App 变体的字段说明与模型指令 |
| `packages/ui/src/v4/ConversationTurnGroup.tsx` | 回合尾部挑出气泡并渲染 |
| `packages/ui/src/v4/conversationAssistantWorkItems.ts` | 摘要组判定扩两个名字 |
| `packages/ui/src/v4/ConversationRowView.tsx` | 改用共享查找 |
| `packages/ui/src/project-sidebar/view.ts` | 反查函数并入目录树的纯查询层 |
| `packages/shared/src/zcode-protocol-v4/controller.ts`、`packages/desktop/src/host/windowHostControllerService.ts`、`packages/ui/src/v4/taskListRowActivity.ts`、`packages/ui/src/v4/mapSessionSummaryToTaskMeta.ts` | 预览字段 |
| `packages/shared/src/test-ids.ts` | 气泡的 test id |
| `packages/ui/src/i18n/locales/*.ts`（7 个有会话命名空间的语言文件） | 新文案；ja-JP / ko-KR / ru-RU 没有 `conversation.*` 命名空间，按既有做法回退 en-US |
| `packages/ui/src/hooks/useTaskNotifications.ts`、`packages/ui/src/lib/taskNotificationOrchestrator.ts` | 步骤 4 |
| `packages/desktop/test/e2e/conversation-session/session-control/` | SCT10 用例 |

文档：

- `docs/architecture/zcode-app-control-design.md`：新增 0.16，现最新为 0.15（第 404 行）
- `apps/zcode-cli/docs/design/v2/conversation-input-source.md`：第 1、3 节补会话类创建
- `docs/ui/tool-display-rendering.md`：第 72 至 77 行、第 209 行，补子会话气泡与摘要组的归属
- `packages/services/src/app-control/CONTRACT.md`、`docs/plugins/extension-host.md` 第 17.2 节：补上第三个可信组件
- `packages/session-control/src/CONTRACT.md`
- `docs/testing/conversation-session-e2e-coverage-matrix.md`、`docs/conversation-session-case-catalog.md`：新用例编号从 SCT10 起

## 11. 考虑过、不采用

- 把气泡做成工具调用自身的卡片，挂在工具行原位：它会出现在那句话的上方，父会话回合结束后还常驻在工具历史里，和 Codex「挂在句子下面」对不上。改为挂回合尾部。
- 用 `parent_id` 记父子：见决策 1B。
- Host 任务索引加列：见决策 1C。
- 会话信箱静默注入：见决策 2B。读取端完整（`apps/zcode-cli/packages/core/src/hooks/session-mailbox.ts:18-64`），但 v4 没有写入端。
- 放宽 `WaitSessions` 上限：占着父会话的回合，和 310 秒的工具超时、取消模型相冲突，等待期间父会话也做不了别的。
- 在提示词里写明父会话 ID，让子会话主动回话：依赖模型自觉，每次发送还要审批；回合结束即回报已经覆盖。
- 气泡轮询 `WaitSessions(timeoutMs: 0)`：让界面替模型工具发服务调用，浪费，且比读目录树更违背「气泡只读展示」。
- 给回报单独开一种界面行：需要新协议行或新来源种类；一期先用带来源的普通气泡。
- 由 CLI 给子会话注入隐藏提醒，告诉它创建者是谁：要新增合成消息来源种类，属于往库里写新种类的数据，需要你批准，而三期以前用不上。

## 12. 顺带发现

- `packages/ui/src/v4/ConversationTurnGroup.tsx` 已有 1688 行，远超 300 行上限。这次只往里加十来行，不建议顺手重构：那是上游改得最频繁的文件之一。
- `packages/ui/src/project-sidebar/` 顶层已有 75 个文件，远超每层 8 个的硬指标。气泡组件因门禁只能落在这里，本次新增 2 个。重排这个目录等于和上游同步硬碰，建议不动。
- `packages/services/src/app-control/` 已有 11 个文件，超过每层 8 个的硬指标，本次会到 12 个。建议这次不重排：那是上游目录，重排只会放大同步冲突。要不要另行处理，你定。
- `CreateSession` 之外的 `InterruptSession`、`RenameSession`、`OpenSession`、`SetSessionArchived`、`SetSessionPinned`、`ListProjects` 也一直走通用兜底卡。本方案只补 `CreateSession` 和 `ForkSession`，其余留作后续候选。

## 13. 未验证项

以下是读代码得出的结论，没有运行验证，实现时第一步就要用 E2E 坐实：

- `CreateSession`、`ForkSession` 目前渲染成通用兜底卡（`resolveRenderer.ts:65` 之后没有按名分流，落到 `default` 分支）。没有截图确认过。
- （已于 2026-12-08 实测反馈后调整）原方案拟照定时任务卡加 `unit.isRunning` 门、等父会话回复结束才出现；试用中暴露出父会话创建后若继续 `WaitSessions`，等待期间看不到气泡、只能看到「等待会话」工具行。现已改为与工作流运行卡一致：只要创建成功回执到达即立即可见。父会话回复中途被打断、没有最终正文时，只要 `CreateSession` 已成功同样可见（待补打断专项实测）。
- 新文件落点能满足架构门禁，是读检查脚本得出的，没有实际跑 `pnpm architecture:check` 验证。
- 排队投递对空闲会话立即开新回合（`prompt-turn.ts:268` 只在 `guide` 时改变投递方式）。
- `observeAppOperation` 在 owner 重启后的失效与重订阅行为。
- `readSessionMessages` 的 `backward` 在刚结束回合的会话上可用（覆盖矩阵记载它要求活跃 record）。
- 后台会话 `pendingInteractions` 的摘要足以构造通知，且点击通知能直达审批。

不在验证范围：远端 Source Server、Windows、Linux、手机实机、多窗口下的回报（登记只在派发时所在的那个 Local Host，气泡在任何窗口都能显示状态）。

上游在 v4.2.0 之后是否已实现同类能力没有核对：本地只到已抓取的位置，本次没有执行 fetch。

### 13.1 实施后的验证结果（2026-12-08）

- **架构门禁**：实际跑过 `pnpm architecture:check -- --changed`，0 违规。中途出现过一次真实违规——入口文件 `delegation.ts` 与 `delegation/delivery.ts` 互相引用形成循环依赖，已把共用类型下沉到 `delegation/contract.ts` 修正。`pnpm typecheck` 0 错误；`pnpm lint` 0 错误（530 条告警为全仓既有，本次新增文件无新告警）。
- **气泡形态**：浏览器验收 `packages/ui/test/browser/manual-review/pending/delegated-session-bubble.test.mjs` 2/2 通过（390px 简体中文浅色、1200px 英文深色）。运行中转圈、已结束静态气泡、失败红叉、等审批与等回答是警示色感叹号，目录树解析不到时保持可读但不可点。
- **端到端链路**：桌面 E2E `app-control-delegated-session`（SCT10）第三轮实跑 1/1 通过（`desktop-e2e-20261208095324961-p52360-e6fa879cf76e50bc`）。随后针对试用反馈依次完成两项改进并用真实桌面 E2E 验证：
  1. 解除 `ConversationTurnGroup.tsx` 中 `delegatedSessionCards` 的 `unit.isRunning` 门，并把 `sct10-create-returned` 与 `sct10-target` 升级为 `controlled-stream` 受控流闸门（第五轮 `desktop-e2e-20261208124441113-p8833-730ccff5e3c5ea91` 1/1 通过，13.5 s）；
  2. 会话类调用方省略 `model` 时优先继承派发会话当前模型与思考档位（第七轮 `desktop-e2e-20261208133051970-p57739-5804484eaf1f9183` 1/1 通过，9.6 s）：父会话切到非默认 `e2e-upstream-alt/deepseek-v4-pro$high` 后省略 `model` 派发，子会话完整继承 `e2e-upstream-alt/deepseek-v4-pro$high`，同时验证父会话运行态（`canStop === true`）下气泡立即可见且呈 `running`、点击跳转、结束后自动切回 `idle` 与带来源完成回报。复跑 SCT09（`desktop-e2e-20261208133259777-p61852-a11f6a00190cd8ce`）1/1 通过（27.6 s），显式 `model` 与 `$<level>` 零回归。
- **合并回报按会话分组（2026-12-09）**：试用里出现过「你派发的 2 个会话已结束」，列出的却是同一个会话 ID——同一子会话的首轮与续发轮各占了一项。现在一个子会话只占一项，多个任务时逐个列状态，标题句里的数量是去重后的会话数；每个已完成任务的节选各自保留。纯函数单测 120 条通过（新增两条），SCT10 复跑记录见[会话覆盖矩阵](../docs/testing/conversation-session-e2e-coverage-matrix.md)。
- **已修复的缺陷：去重有竞态**（2026-12-09，同一次试用的日志）。第 4.3 节原先写的「去重没有竞态窗口」不成立：冲刷在等派发会话空闲**之前**取走了「已被 wait 看到」的集合，那时它还不存在，冲刷拿的是一个临时空集；等待期间 wait 的打标写进了另一个新建的集合，冲刷看不到。所以派发会话已经用 `WaitSessions` 等到结果的那一轮仍被合进了回报——上面那条多出来的项就是这么来的。修法是把取集合推迟到等待之后（与 `pending` 一样改成回调），`app-control/CONTRACT.md` 与规格 0.16 的对应表述随修复一并更正。新增 pending 用例 SCT11（`app-control-delegated-session-wait-dedup.test.ts`）确定性覆盖这个窗口：父会话的等待工具调用被上游延迟 8 秒，子会话先跑完，于是「冲刷先启动、wait 后打标」的顺序固定下来。红证据 `desktop-e2e-20261209074030168`（把两个文件换回修复前写法后，父会话收到重复的【子会话回报】），绿证据 `desktop-e2e-20261209074343758`（修复后 1/1 通过）；SCT10 复跑 `desktop-e2e-20261209074636984` 通过，正常回报路径不受影响。详细记录见[会话覆盖矩阵](../docs/testing/conversation-session-e2e-coverage-matrix.md)。
- **回报正文**：`@zcode/session-control` 的纯判定与正文构造有 13 条单测覆盖（终态判定、忙碌判定、去重裁决、请求身份、退避上限、节选截断、正文构造）；CLI 工具面的 `reportBack` 有 3 条回归测试。
- **仍未验证**：父会话回合中途被打断时气泡是否出现；owner 重启后观察流失效与重订阅的真实行为；`readSessionMessages` 的 `backward` 在刚结束回合的会话上的可用性；后台会话待处理通知的点击直达；远端 Source Server、Windows/Linux 与手机实机。
