# 任务面板插件（task-board）方案

- 状态：**已评审，实施中**
- 日期：2026-11-27（可行性评估）／2026-11-27（决策落定，补充轻量继承、完善说明与主任务上下文治理）
- 结论：**可以实现，且不需要改宿主源码**。全部环节落在官方扩展机制（`docs/plugins/extension-host.md`）与插件 MCP 机制里。

## 1. 需求

主任务（一个 ZCode 会话里的 Agent）把工作拆成任务发布到面板，按需求、缺陷、讨论等分类；定时器周期性扫描任务状态；
待开始的任务被自动认领（派出子任务执行）；认领时给主任务一条轻量回执，子任务做完后统一汇报；
子任务只轻量继承主任务的「大前提 + 方案结论」，不带完整对话历史；任务完成后文档必须同步更新。

## 2. 逐环节可行性

| 环节 | 用什么实现 | 依据 |
| --- | --- | --- |
| 主任务发布任务 | 插件自带 MCP server（stdio），提供 `publish_tasks` 等工具；数据写进插件数据目录 | 清单的 `mcpServers` 与 `extension` 是两个独立顶层键，可并存（GitLab 插件即此结构，extension-host.md §18.2）；MCP 的 `${ZCODE_PLUGIN_DATA}` 与扩展的 `ctx.extension.dataPath` 是同一个目录（§18.1 H6） |
| 发布后归属哪个主任务 | 自动识别，不用模型手填 | MCP `tools/call` 的 `_meta.session_id` 就是发起调用的会话（`apps/zcode-cli/packages/adapters/src/mcp/index.ts:2786`） |
| 定时扫描 | 扩展进程自己的定时器 | 扩展 `onAvailable` 激活，App 启动即常驻、不依赖面板打开（§12.2）；Jarvis 的「定时小结」就是扩展自己计时（§18.3）；运行时只禁了 `process.exit`，不禁定时器（`packages/desktop/src/extension-host/runtime.ts:105`） |
| 自动认领 | `sessions.createSession({ project, prompt })` | 能力表有此写动作（§17.3）；`readSession` 返回的会话引用带 `project`（`packages/session-control/src/contract/common.ts:47-50`），子会话可直接建在主任务所在项目下。入参**不带 `mode`**：宿主只允许给插件自己项目里的会话指定权限模式（§17.12），子会话建在用户项目下，带 mode 会被 `forbidden` 拒绝 |
| 扫描任务状态 | `sessions.readSession({ sessionId, view: "summary" })` | `summary.status` 取值 `idle / running / needs_attention`（`packages/session-control/src/contract/results.ts:14`）；现有 subtask-panel 的 `fetchChildStates` 走的是同一条通路 |
| 汇报主任务 | `sessions.sendToSession({ sessionId, prompt })` | 回执带 `admission`（accepted / rejected）与 `delivery`（start_now / queued）（`results.ts:50-76`）；消息行显示「来自插件 X」（§17.3） |
| 卡住时提醒 | `notifications.show` | §18.1 H8，需要额外申请 `notifications` 档位 |

版本前提已满足：扩展 API 版本 `1.4.0`（`packages/shared/src/extension-host/manifest.ts:16`），本机客户端为 4.0.0，现有两个扩展已在 `sessions.write` 下正常工作。

## 3. 数据归属与事件顺序

| 数据 | 唯一 owner | 其他方怎么拿 |
| --- | --- | --- |
| 任务事实（看板） | 扩展进程，落盘 `<dataPath>/board.json` | 面板经视图工具读快照；MCP server 只读不写 |
| 发布 / 变更请求 | MCP server，在 `<dataPath>/inbox/` 下**只新增**文件 | 扩展每轮扫描开头合入；**看板落盘之后**才删对应文件 |
| 配置（间隔、并发、分类表等） | `<dataPath>/config.json` | 面板可改，MCP server 只读（用来校验分类） |
| 调度状态（在途、已汇报） | 扩展进程 | 写回 `board.json`，重启后按它对账 |
| 子会话的运行状态 | CLI（agent 的数据库） | 扩展每轮 `readSession(view:"summary")` 读取 |
| 面板显示 | 扩展下发的快照 | 页面不持有事实，只做投影 |

```mermaid
sequenceDiagram
    participant M as 主任务会话（Agent）
    participant C as MCP server（每会话一个进程）
    participant D as dataPath 文件
    participant E as 扩展进程（定时器）
    participant W as Window Host 能力网关
    participant S as 子会话（Agent）

    Note over M,D: ① 发布
    M->>C: publish_tasks(brief, tasks)
    C->>D: 新建 inbox/<id>.json（_meta.session_id 记为该任务的主任务）
    C-->>M: 返回任务 id

    Note over E,W: ② 定时扫描（扩展自己的定时器）
    E->>D: 读 inbox，合入看板
    E->>D: 看板落盘（board.json）
    E->>D: 删除已合入的 inbox 文件（落盘之后才删）
    E->>W: readSession(summary) × 每个在途子会话
    W-->>E: status：idle / running / needs_attention
    Note over E: 对账：先见过 running、再回到 idle 且有回复 = 完成

    Note over E,S: ③ 认领（有空余并发名额时）
    E->>W: createSession({ project: 主任务所在项目, prompt: brief + 任务 })
    W-->>E: creation：created / rejected
    E->>D: board.json：todo → claiming → running（固化当时的 brief）

    Note over E,M: ④ 回执与汇报（本轮结果合并，每个主任务最多一条消息）
    E->>W: sendToSession(主任务, 认领回执 + 完成汇报 + 异常)
    W-->>E: admission / delivery
    E->>D: board.json：标记已回执 / 已汇报
```

## 4. 关键设计决策

1. **「定时扫」用扩展自己的定时器，不用宿主「自动化」。**
   扩展能力表里没有定时任务能力（文档 §3.5 列为 P5 未做，`packages/services/src/extensions/` 下也没有相关代码）。
   扫描是确定性逻辑，不需要模型；宿主自动化每触发一次都要起一轮会话、花 token。两者都只在 ZCode 运行时生效。
2. **事实源只有一个写者。**
   只有扩展进程写 `board.json`；MCP server 只往 `inbox/` 投递新文件（写临时文件再 rename）。
   原因：插件 MCP server 默认**每会话一个进程**（`apps/zcode-cli/docs/design/v2/plugin-compat.md:628`），多个进程同时改一个 JSON 会互相覆盖。
   扩展进程单线程，认领串行发生，不会出现两个子任务抢到同一个任务。
3. **状态扫描用轮询，不用订阅或 `waitSessions`。**
   `waitSessions` 单次最长 300 秒、每插件最多 4 个在途；订阅每插件最多 8 个会话（§17.5）。子任务可能跑几十分钟，轮询不受这些上限约束。
4. **完成判定以会话状态为准，不依赖子任务「自觉报告」。**
   子会话先被观察到 `running`，之后回到 `idle` 并产生了助手回复，才算完成。结果正文取最后一条助手回复。
5. **认领中途崩溃可恢复。** 创建子会话前先把任务标成 `claiming` **并落盘**，超过 5 分钟仍停在这个状态就退回 `todo`；
   退回时不累加失败次数，下一次仍用同一个 `requestId`，宿主按它把中断前建出来的会话找回来。

## 5. 已确认决策（2026-11-27）

| # | 决策 | 落地方式 |
| --- | --- | --- |
| 1 | 独立新插件 `task-board` | 不并入 subtask-panel：职责不同，会话订阅配额按插件计 |
| 2 | 认领时发轻量回执，完成后统一汇报 | 两段式，见 5.3 |
| 3 | 子任务轻量继承「大前提 + 方案结论」 | brief，见 5.1 |
| 4 | 子会话权限模式 `guarded` | **已改为不设**：宿主只允许给插件自己项目里的会话指定权限模式
  （`packages/services/src/extensions/capabilityGateway.ts:143-151`，带 `mode` 且 `project` 不是插件项目时报
  `forbidden`；`sessions.setPermissionMode` 同样只到插件项目，§17.12）。子会话必须建在主任务所在的用户项目下
  （否则 cwd 变成插件数据目录，子任务改的文件会落错地方），带 `mode` 每次建会话都被拒，认领根本走不通。
  子会话因此用宿主的缺省权限模式（`build`：改文件前先问用户），设置里的「子会话权限模式」选项已移除 |
| 5 | 扫描间隔 2 分钟、最大并发 3，可修改 | 放在配置里 |
| 6 | 六个默认分类，分类表放配置可增删 | 见第 7 节 |
| 7 | 看板提供「完善说明」按钮，详细说明是单独字段 | 见 5.2 |
| 8 | 任务完成的标准包含文档同步更新 | 见 5.4 |

### 5.1 轻量继承：brief

#### 决策 4 的后果：子会话会卡审批，这是设计的一部分

子会话用缺省的 `build` 档，意味着它每要改一个文件都会停下来等用户批准。无人盯着的子会话因此经常停在
`needs_attention`，超过阈值（默认 10 分钟）后被本插件判为 `blocked`。这不是故障，是这套机制的既定行为：

- 面板把阻塞任务标黄，主任务收到「阻塞」汇报并附系统通知；
- 用户点条目跳到子会话，在那里批量批准（宿主的审批面板支持「始终允许本项目」，
  批一次之后同一项目里剩下的调用不再问）；
- 子会话继续跑，下一轮扫描发现它回到 `running`，再回到 `idle` 且有回复时判完成。

也就是说：**插件不替用户放权，但把「该去批准了」这件事推到用户眼前**。若希望少被打断，
有三个方向（都还没做，需要时再议）：

1. 让宿主放开「非插件项目也能指定权限模式」（改 `capabilityGateway.ts:143-151`，属宿主改动）；
2. 子会话改 fork 主任务（fork 不走 mode 检查，但会带完整历史，违背轻量继承，且进左侧栏）；
3. 接受现状，靠 blocked 通知 + 一次性授权来减少打断。
主任务在发布前经过的讨论与分析，归结为两条：**大前提**（项目背景、目标、约束）与**方案结论**（最终决定的做法）。
子任务只需要这两条，不需要完整对话历史。

- 结构：`brief = { premise: 大前提, conclusions: 方案结论 }`，按主任务存一份（`board.json` 的 `briefs`）。
- 来源：`publish_tasks` 必填 `brief`，传入即覆盖该主任务的旧值；面板里也可以编辑。
- 认领时把**当时的** brief 固化到任务上（`inheritedBrief`），之后主任务更新 brief 不影响已认领的任务，且可追溯「这个任务基于什么前提」。
- 没有 brief 的任务（面板手动添加的）：认领时自动附上主任务最近 3 条助手回复作为「上下文摘录」，并标注为自动摘录。仍然不带完整历史。

子任务的 prompt = brief + 任务说明，见 `flows/templates.mjs`。

### 5.2 完善说明

任务常常只有一句话。看板每个任务有「完善说明」按钮：

- 点击后扩展创建一个**扩写会话**（同项目、不指定权限模式），要求它只根据 brief 与任务写出可直接执行的详细说明（目标、范围、涉及模块线索、验收标准、注意事项），**不执行任务、不改文件**。
- 下一轮扫描发现扩写会话跑完，取其最后一条回复写入任务的 `details`（`detailsSource: "refined"`），然后归档扩写会话。
- 扩写期间任务不参与认领。面板里也可以直接手动编辑 `details`。

`details` 与 `title` 是两个独立字段；发布时可带初始的 `details`。

### 5.3 两段式汇报

每轮扫描结束时，把本轮结果**按主任务分组，每个主任务最多发一条消息**，回执与汇报合在同一条里：

```text
[任务看板] 进度同步 3 项
已认领 2：
- T-4 修复登录超时 · 执行者 [子任务](zcode-session:sess_…)
- T-5 补充刷新令牌的测试 · 执行者 [子任务](zcode-session:sess_…)
已完成 1：
- T-1 补充鉴权文档 · 结果：已补令牌刷新一节 · 文档：docs/auth.md
仅同步，无需逐条回复；详情用 get_task_reports 查询。
```

### 5.4 文档同步

子任务 prompt 里的硬性要求：任务完成的标准包含文档同步——行为有变化就必须按项目约定更新对应文档；
确实没有可更新的文档时要说明原因。同时规定最后一条回复的格式：

````text
### 执行结果
<做了什么、结论如何、遗留事项>
### 文档更新
- <文档路径>：<更新内容>
````

扩展按小节切分：`执行结果` 进汇报的「结果」，`文档更新` 进汇报的「文档」。没有「文档更新」小节时，汇报里标注「未报告文档更新」，主任务可以据此追问。

## 6. 主任务上下文治理

任务越多，进入主任务上下文的东西越多。先分清什么会进、什么不会：

| 内容 | 是否进主任务 | 说明 |
| --- | --- | --- |
| 子任务的执行过程（读代码、工具输出、试错） | **不进** | 轻量继承：子任务是全新会话，只拿到 brief 与任务 |
| 发布任务的参数 | 进，一次性 | 同一主任务的 brief 只在首次或变化时传 |
| 认领回执 | 进 | 每个任务一行 |
| 完成汇报 | 进 | 主要增量 |
| 主任务对每条消息的响应 | 进 | 每条消息都会唤醒主任务一轮（宿主行为） |

体量最大的执行过程已经被隔离在子任务里。剩下几项的治理原则是：**主任务只收索引，不收内容**。

1. **汇报按档位裁剪**（配置 `reportDetail`，默认 `brief`）：
   - `minimal`：只有任务编号，如「已认领 T-4、T-5；已完成 T-1」。
   - `brief`：每个任务一行，结果一句话硬截断（默认 120 字，可调），文档只列路径。
   - `full`：每个任务带完整的执行结果与文档更新明细。
2. **消息合并**：每轮扫描每个主任务最多一条消息，认领回执、完成汇报、异常都合在一起。消息条数随扫描轮次增长，不随任务数增长。
3. **详情留在看板，按需拉取**：完整结果始终存在 `board.json`；主任务只对关心的任务调 `get_task_reports`。汇报末尾固定一句提示，不重复内容。
4. **可恢复**：看板就是任务的外部记忆。主任务被自动压缩后，调 `list_tasks` 即可拿回全貌（含子会话链接）；brief 快照固化在任务上，追溯不依赖主任务记得。

汇报触发也可以调（配置 `reportMode`，默认 `all`）：`all` 每轮同步；`attention_only` 只在失败或阻塞时发；`silent` 不自动发，主任务用 `list_tasks` 自己查。

体量估算（粗略，按每个任务计）：`full` 约 800–1500 字，`brief` 约 150 字，`minimal` 约 20 字。
50 个任务时，`full` 约 5 万字，`brief` 约 1 万字（含回执与每条消息的固定开销）。

不做的事：不替主任务做自动压缩（宿主职责）；不把汇报改成只发系统通知（主任务需要依据结果做后续决策）。

## 7. 任务模型与分类

```text
Task {
  id, type, title, details, acceptance, priority,
  parentSessionId, parentTitle,
  status, assigneeSessionId, inheritedBrief,
  resultSummary, docsNote,
  claimedAt, doneAt, receiptAt, reportedAt, blockedSince,
  sawRunning, blockedNotified, claimFailures, attemptEpoch, lastError,
  refine, detailsSource, createdAt, updatedAt }
```

分类不硬编码，放在 `config.json` 的 `taskTypes`（`key` + `label`），面板可增删。默认六个：

| key | 显示名 | 说明 |
| --- | --- | --- |
| `feature` | 需求 | 要实现的功能 |
| `bug` | 缺陷 | 要修的问题 |
| `discussion` | 讨论 | 需要结合上下文给结论的问题 |
| `optimization` | 优化 | 性能、结构改进 |
| `docs` | 文档 | 文档补全 |
| `research` | 调研 | 只读调查，产出结论 |

优先级三档：`high` / `medium` / `low`。认领顺序：优先级高的先，同级按创建时间。

## 8. 状态机

```text
todo ──写 claiming（并落盘）──► claiming ──createSession 成功──► running ──先见 running、再回 idle 且有回复──► done
  ▲                    │                                  ├── needs_attention 首次见到 ──► 提示用户（任务仍 running）
  │                    │                                  │     └── 超过阈值 ──► blocked ──恢复──► running
  │                    ├── createSession 被拒 ──────────► todo（记失败次数，满 3 次转 failed）
  │                    ├── createSession 结果不明 ──────► todo（不记失败次数：下一次用同一个 requestId）
  │                    └── 停留超过 5 分钟 ─────────────► todo（认领中断，如下面的崩溃恢复）
  ├── 手动取消 ──► canceled ──重新打开──► todo
  └── 扩写中（refine 有值）：不参与认领

「重新打开」是一次新的尝试：任务的尝试轮次（attemptEpoch）加一，建子会话的 requestId 随之改变——
否则宿主按 requestId 对账会把上一次的旧子会话拿回来，这条任务就再也建不出新会话。

running ── 有回复但没有「文档更新」小节 ──► done，汇报里标注「未报告文档更新」
running ── 始终没有助手回复 ──► failed
running ── 子会话被删除（宿主报 forbidden）──► failed
running ── 这一轮读不到子会话（宿主断开 / 授权被撤销 / 换代）──► 不动，下一轮再读
running ── 最后一条回复读不全 ──► 不动，下一轮再读（不能当成「没有回复」）
```

**等待提示的两个时机（分开的）**：子会话用缺省的 `build` 档，每改一个文件都要用户批准（决策 4 的后果），
所以「等用户处理」是常态路径而非异常。两个时机服务两个目的：

| 时机 | 事件 | 提示方式 | 目的 |
| --- | --- | --- | --- |
| 首次见到 `needs_attention` | `attention` | 系统通知「任务等你处理」+ 导航角标计入 | 用户往往就在旁边，立刻就知道该去批准 |
| 等待超过 `blockedAfterMinutes` | `blocked` | 系统通知「任务阻塞」+ 汇报里注明 | 已经等了一段时间，可能没人管 |

`attention` 不进汇报分组——汇报是给主任务看的，而这件事要的是用户立刻知道。去重靠 `blockedSince`
（同一段等待只提示一次，恢复后再次卡住才算新的一段），不需要额外的「已提示」字段；
角标计数同时包含 `blocked` 与「`running` 且 `blockedSince` 非空」的任务，所以也不等阈值。

「读不到」分两种是这个状态机里最容易搞错的地方：只有宿主明确说「这个目标不在了」（`forbidden`，
会话被删除或不再属于本机）才推进任务；其余错误码（`not-granted` / `unavailable` / `cancelled` /
`host-unavailable`）都只是这一轮读不到，任务原地不动。否则一次宿主抖动就会把一条正在执行的任务
永久判成失败，子会话的结果再也收不回来。

`blocked` 包括等审批、等回答提问。扩展不能替用户处理主任务项目下会话的审批，所以它做的是：
面板标黄 + 系统通知 + 汇报里注明。

## 9. 风险与限制

1. **子会话可能卡在审批上。** 自动回答审批只对「插件自己项目里的会话」开放（§17.12），子会话建在主任务所在项目下，不在范围内。
   缓解：子会话用宿主的缺省权限模式（`build`：改文件前先问用户），用户点一下即可；卡住超阈值就通知。
   宿主放开「用户项目里的会话也能指定权限模式」之后，可以恢复 `guarded`（自主模式）。
2. **每条汇报唤醒主任务一轮。** 已用合并与档位裁剪控制条数与体量，见第 6 节。
3. **主任务若开着免确认模式，汇报消息会让它的 Agent 直接执行工具。** 宿主已写明的行为（§17.7），插件不绕过。
4. **ZCode 没运行时不扫、不认领、不汇报。** 重启后扩展激活时立即补扫一轮。
5. **主任务被删除后汇报报 `forbidden`。** 面板把该主任务标为「失联」，未送出的汇报留在面板可复制。
6. **子会话与扩写会话会出现在左侧栏**（扩写会话完成后自动归档）。
7. **扩展进程崩溃预算是 5 分钟内 3 次**（§12.1）。单轮扫描的每一步都兜住异常，失败只记日志。

## 10. 明确不做

- 不改宿主源码，不申请新的宿主能力。
- 不用宿主「自动化」做扫描，也不往宿主定时任务里写东西。
- 不做跨机器或云端看板，不接外部 issue 系统。
- 第一版不做任务依赖关系、拖拽看板；面板只做列表、筛选、手动添加、完善说明、取消、重新打开、重发汇报。
- 不复用子会话（一个任务一个子会话，避免子会话自己累积上下文）。
- 不尝试绕过宿主限制去自动审批主任务项目下的会话。

## 11. 工程结构与工作量

独立插件，零第三方依赖。页面用「模板 + 脚本源文件 → 构建内联」（与 recent-tasks 相同），
脚本可以和扩展代码一样做 JSDoc 严格类型检查。

```text
plugins/task-board/
├── .zcode-plugin/plugin.json   # extension + mcpServers
├── core/                       # MCP 与扩展共用的纯逻辑：模型、配置、inbox
├── server/                     # MCP server（stdio）：协议骨架、工具定义、工具实现
├── extension/                  # 扩展进程：入口、存储、会话封装、调度器、视图工具
│   └── flows/                  # 业务流程：合入、对账、认领、汇报、完善说明、prompt 模板
├── ui/                         # 两个视图（看板、设置）的模板与脚本源，构建产物为单文件
├── scripts/                    # smoke-test.sh、构建页面、清单校验
└── test/                       # vitest 用例（mock 宿主上下文）
```

| 模块 | 规模 |
| --- | --- |
| core | 小 |
| MCP server（5 个工具） | 中 |
| 扩展流程（认领、对账、汇报、完善说明） | 中 |
| 调度器与视图工具 | 中 |
| 两个页面 | 中 |
| 测试与脚本 | 中 |

## 12. 落地前要实测的点

以下都是源码级结论，尚未在真实客户端跑过：

1. 插件 stdio server 的 `tools/call` 是否确实收到 `_meta.session_id`。
2. ~~`createSession({ project })` 把会话建在**非插件项目**下时，`mode: "guarded"` 是否生效、是否被拒。~~
   **已实测：被拒。** 宿主网关对「带 `mode` 且项目不在插件项目里」的调用抛 `forbidden`
   （`packages/services/src/extensions/capabilityGateway.ts` 的 `sessions.createSession`），
   消息是「a permission mode can only be chosen for sessions in the plugin's project」。
   因此建子会话的入参不带 `mode`（§5 决策 4）。
3. 同一插件同时声明 `extension` 与 `mcpServers`，清单校验、安装、扩展激活是否都正常。
4. MCP 工具首次调用是否弹审批。
5. 主任务空闲时 `sendToSession` 是否立即开跑；子会话首轮结束后 `readSession(summary).status` 的实际取值与时机。

## 13. 模块接口契约

实现分工时的唯一出处：各模块只按本节提供和消费接口。函数签名用 JSDoc 表达，不用默认参数值。

### 13.1 文件清单

实现后以本清单为准（`bash plugins/task-board/scripts/check-files.sh` 逐项核对，增删文件时两边一起改）。
`core/apply/`、`extension/scheduler/`、`extension/tools/`、`extension/host/`、`ui/scripts/common/` 这些子目录
都是 300 行上限或每层 8 个文件上限逼出来的拆分，接口仍从各自主文件导出。

```text
plugins/task-board/
├── .zcode-plugin/plugin.json   # extension + mcpServers
├── package.json / README.md / vitest.config.ts
├── core/                       # 纯逻辑与文件读写，MCP server 与扩展共用，不依赖宿主
│   ├── types.mjs               # 全部类型定义、TASK_STATUSES、BOARD_VERSION
│   ├── model.mjs               # 看板的纯函数：emptyBoard、newTaskId、createTask、patchTask、
│   │                           #   reopenTask、isActiveTask、setBrief、setParentInfo、sortForClaim
│   ├── reply.mjs               # clipText、parseFinalReply
│   ├── normalize.mjs           # 归一化（读盘内容视为不可信）
│   ├── config.mjs              # 默认配置、CONFIG_LIMITS、归一化、校验；类型定义在同目录的 config/ 下
│   ├── config/types.mjs        # BoardConfig 等纯 JSDoc 类型（core/ 根目录已达 8 个文件上限）
│   ├── inbox.mjs               # inbox 记录类型与文件读写
│   ├── apply.mjs               # 入口：applyInboxRecord（合入）；校验在同目录的 apply/ 下
│   ├── apply/records.mjs       # 合入规则（发布、更新、取消）
│   ├── apply/validate.mjs      # 发布输入的校验
│   └── store.mjs               # board.json / config.json 的读写，core 内共用的落盘能力
├── server/                     # MCP server（stdio），由 CLI 每会话启动一个进程
│   ├── index.mjs               # JSON-RPC 骨架与分发
│   ├── toolDefs.mjs            # 工具 schema
│   ├── toolArgs.mjs            # 入参读取与校验
│   ├── tools.mjs               # 工具表与分发
│   ├── toolReads.mjs           # 读类工具（list_tasks、get_task_reports）
│   └── toolWrites.mjs          # 写类工具（publish_tasks、update_task、cancel_tasks）
├── extension/
│   ├── index.mjs               # activate / deactivate：装配
│   ├── sessionApi.mjs          # ctx.sessions.* 的唯一封装；HostContext 类型
│   ├── scheduler.mjs           # 定时器、串行队列、调度状态
│   ├── tools.mjs               # 视图工具表与分发
│   ├── texts.mjs               # 面板文案（中英）
│   ├── shared.mjs              # 各业务流程共用的小工具（主任务信息、错误文字、摘录等）
│   ├── scheduler/scan.mjs      # 单轮扫描的编排（合入 → 对账 → 认领 → 汇报）
│   ├── scheduler/types.mjs     # SchedulerState、Mutation、Scheduler
│   ├── scheduler/persist.mjs   # 从磁盘读回看板与配置
│   ├── scheduler/update.mjs    # 面板改看板（与定时扫描并行的第二条写路径）
│   ├── host/shapes.mjs         # 宿主会话协议的形状类型
│   ├── host/codec.mjs          # 判形（宿主的返回按不可信数据处理）
│   ├── host/messages.mjs       # 读会话正文（分页翻到末尾取最后几条）
│   ├── tools/inputs.mjs        # 视图工具的入参读取
│   ├── tools/readers.mjs       # 读类工具（getBoard、getTexts）
│   ├── tools/edits.mjs         # 改看板的工具（配置、任务、主任务 brief）
│   ├── tools/runs.mjs          # 触发动作的工具（立即扫描、立即认领、完善说明、重发汇报等）
│   └── flows/
│       ├── templates.mjs       # 两种子会话的 prompt（纯函数）；RoundEvents 类型
│       ├── ingest.mjs          # 合入 inbox、补全主任务信息
│       ├── track.mjs           # 对账（在途任务、完善说明）
│       ├── claim.mjs           # 认领
│       ├── notify.mjs          # 汇报的归类与分组
│       ├── report.mjs          # 汇报与系统通知的文案（纯函数）
│       ├── delivery.mjs        # 汇报的投递：幂等键、发送、写回送达标记
│       └── refine.mjs          # 发起完善说明
├── ui/
│   ├── board.template.html / settings.template.html   # 页面模板
│   ├── board.html / settings.html                     # 构建产物（视图入口），入库
│   └── scripts/
│       ├── common/             # 两个页面共用的六段：shared、normalize、host、render、snapshot、projection
│       ├── board-core.mjs      # 看板页的状态、getBoard 轮询与全部动作
│       ├── board-chrome.mjs    # 看板页的框架：顶栏、筛选栏、添加任务表单、提示条、节点复用工具
│       ├── board-cards.mjs     # 看板页的任务卡片（含展开区与编辑表单）
│       ├── board-view.mjs      # 看板页的分组渲染与事件分发
│       ├── settings-view.mjs   # 设置页：分类管理、brief、事件绑定
│       └── settings-form.mjs   # 设置页的运行参数表单（数字与枚举字段）
├── scripts/
│   ├── smoke-test.sh           # 测试入口：构建 → 行数与文件数门禁 → 语法 → 类型 → 清单 → lint → 测试 → 工程门禁
│   ├── check-files.sh          # 交付物核对：本清单齐全、测试已登记、登记表原有条目未丢
│   ├── compact-css.mjs         # 把模板里被 oxfmt 展开的 CSS 压回紧凑风格（压缩前后去空白必须一致）
│   ├── build-panels.mjs        # 把脚本源内联进模板，产出两个视图入口
│   └── validate-manifest.mjs   # 用宿主的校验代码核对清单
└── test/                       # helpers.ts 与 core / server / sessionApi / flows / tools / e2e-loop / host-contract 用例
    ├── regressions/            # 按「已修复的缺陷」组织的回归用例（入口 regressions.test.ts）
    └── helpers/                # mock 宿主的形状与行为
```

`extension/host/` 的三个文件：`shapes.mjs` 是宿主上下文的形状（纯类型），`codec.mjs` 是回执的判形（纯函数），
`messages.mjs` 是读会话正文的翻页与「读不全」判定。

### 13.2 约束所有模块的规则

- 单文件不超过 300 行（`ui/*.html` 构建产物不计）；每层目录的文件不超过 8 个。
- 类型用 JSDoc 严格表达，`tsc --checkJs --strict` 必须通过；不用 `any`、`@ts-ignore`、`@ts-nocheck`。
- 纯函数：改看板一律返回新看板（`patchTask` 等），不改入参。可变状态只存在于 `scheduler.mjs` 的闭包里。
- 所有 import 置顶；中文注释说明「为什么」；无默认参数值；无布尔标记参数。
- 宿主返回的一切按不可信数据处理：先判形再用。
- 不删除文件、不做 git 操作、不安装依赖、不修改 `plugins/task-board/` 之外的项目文件
  （唯一例外：把新测试文件登记进 `scripts/engineering-test-files.json`）。

**oxfmt 与 300 行上限的冲突（已按「保行数」解决）**：oxfmt 的 HTML 格式化会把每条 CSS 声明拆成单独一行，
两个页面模板会因此从 123 / 149 行涨到 400 行以上，越过 300 行硬上限；而模板不能拆文件——宿主沙箱只服务一个
HTML 文件，CSS 必须内联（`plugins/recent-tasks/ui/panel.template.html` 与 `plugins/subtask-panel/ui/index.html`
都是紧凑风格）。所以：

- 仓库根的 `.oxfmtrc.json` 把这两个模板与它们的构建产物列入 `ignorePatterns`（该文件已有同类先例）；
- `scripts/compact-css.mjs` 负责把被展开的 CSS 压回紧凑风格，且**压缩前后去掉全部空白必须一致**，否则拒绝写入；
- `scripts/smoke-test.sh` 在构建页面前先跑一次 compact-css，所以谁再把模板跑成展开的，门禁这一步会自动压回去。

### 13.3 core

```text
model.mjs（已有，契约层阶段补一项）
  newTaskId(random: () => number): string    // "T-" + 7 位 base36；random 返回 [0, 1) 的随机数
  // 任务 id 在发布时生成，MCP server 与面板都用它，这样 publish_tasks 能立刻把 id 返回给主任务。
  // 扩展进程不再是 id 的来源：Board.seq 与 allocateTaskIds 随之移除；id 随 inbox 记录传过来，
  // 合入时只校验格式与唯一性，与看板已有任务重复则整条记录拒绝。

reply.mjs（已有）
  clipText(text, maxChars): string
  parseFinalReply(text): { result, docsNote, docsReported }

normalize.mjs
  normalizeBoard(raw: unknown): Board
  normalizeTask(raw: unknown): Task | null          // 缺 id / parentSessionId / title 或 status 非法 → null
  normalizeBrief(raw: unknown): Brief | null
  normalizeParentInfo(raw: unknown): ParentInfo | null
  normalizeHostSessionRef(raw: unknown): HostSessionRef | null

config.mjs
  typedef TaskType { key: string, label: string }
  typedef BoardConfig { scanIntervalMinutes, maxConcurrent, blockedAfterMinutes, claimReceipt,
                        reportDetail, reportMode, resultClipChars, taskTypes: TaskType[] }
  CONFIG_LIMITS        // 各数值字段的最小值、最大值与默认值，页面与校验共用
  DEFAULT_TASK_TYPES: TaskType[]
  defaultConfig(): BoardConfig
  normalizeConfig(raw: unknown): BoardConfig
  validateConfigPatch(patch: unknown, current: BoardConfig): { ok: true, config } | { ok: false, error }
      // error 是给用户看的中文说明；config 是合并后的完整新配置

inbox.mjs
  typedef TaskInput { id, type, title, details, acceptance, priority }   // id 由发布方用 newTaskId 生成
  typedef BriefInput { premise, conclusions }
  typedef TaskPatch { title?, details?, acceptance?, priority?, type? }
  typedef PublishPayload { tasks: TaskInput[], brief: BriefInput | null }
  typedef UpdatePayload { taskId: string, patch: TaskPatch }
  typedef CancelPayload { taskIds: string[] }
  typedef InboxRecord { v: 1, kind: "publish"|"update"|"cancel", fromSessionId, at, payload }
  INBOX_DIR = "inbox"
  writeInboxRecord(dataPath, record): Promise<string>       // 文件名 <at>-<16 位十六进制>.json；临时文件 + rename
  readInboxRecords(dataPath): Promise<{ records, files }>   // 两个数组下标对应；解析失败的改名为 .invalid 后跳过
  removeInboxFiles(dataPath, files): Promise<void>

apply.mjs
  validateTaskInput(input: unknown, taskTypes: TaskType[]): TaskInput     // 不合法抛 Error，中文说明
  validateBriefInput(raw: unknown): BriefInput
  applyInboxRecord(board, record, config, now): { board, error: string | null }
      // publish：分配 id、追加任务，带 brief 则覆盖该主任务的 brief
      // update：todo / blocked / 终态可改全部字段；running / claiming 只能改 priority
      // cancel：只取消 todo；其余在 error 里逐条列出

store.mjs
  readBoard(dataPath): Promise<Board>            // 不存在或版本不认识 → emptyBoard
  writeBoard(dataPath, board): Promise<void>     // 原子写
  readConfig(dataPath): Promise<BoardConfig>
  writeConfig(dataPath, config): Promise<void>
```

`BoardConfig` 取值范围：`scanIntervalMinutes` 1–60（默认 2）、`maxConcurrent` 1–8（默认 3）、`blockedAfterMinutes` 1–120（默认 10）、
`resultClipChars` 40–600（默认 120）、`taskTypes` 1–30 项且 key 唯一；
`claimReceipt` 默认开；`reportDetail` 默认 `brief`；`reportMode` 默认 `all`。
没有「子会话权限模式」这一项：宿主只允许给插件自己项目里的会话指定权限模式（§17.12），
子会话建在主任务所在的用户项目下，带 mode 建不成（§5 决策 4、§12.2）。

### 13.4 extension

```text
sessionApi.mjs
  typedef HostContext        // 本扩展用到的宿主上下文成员：extension、log、sessions、notifications、
                             // env、grants、views、slots、workbench.visibleSessions()（定义在 host/shapes.mjs）
  typedef HostProjectRef { kind: "app", projectId, sourceServerId? }
  typedef SessionSnapshot { status, title, sessionRef: HostSessionRef }
  readSessionSnapshot(ctx, sessionId): Promise<SessionSnapshot | null>
      // null = 宿主说这个目标不在了（forbidden：会话被删除或不再属于本机）；
      // 暂时读不到（not-granted / unavailable / cancelled / host-unavailable）与「回执形状判形不过」
      // 都抛出去，调用方这一轮不动任务——形状不合不是「会话不在了」的结论
  readRecentAssistantTexts(ctx, sessionId, count): Promise<string[] | null>
      // null = 没读全（调用方不能据此下终态结论）；数组 = 读全了，空数组表示确实没有助手回复
  createChildSession(ctx, { projectRef, prompt, requestId }): Promise<
      { ok: true, sessionId, uncertain } | { ok: false, reason, uncertain }>
      // 入参不带 mode（宿主只允许给插件自己项目里的会话指定模式，§12.2）；
      // uncertain = 结果是否确定：false 表示宿主明确拒绝（重试换 requestId），true 表示结果不明（重试用同一个 requestId）
  sendToSession(ctx, sessionId, prompt, requestId): Promise<{ ok: true, delivery } | { ok: false, code }>
      // requestId 是幂等键，由调用方给：同一条汇报重发时传同一个，宿主据此去重
  renameSession(ctx, sessionId, title): Promise<void>                        // 失败只记 warn
  archiveSession(ctx, sessionId): Promise<void>                              // 失败只记 warn

flows/templates.mjs
  typedef RoundEvents { claimed: Task[], done: Task[], failed: Task[], blocked: Task[] }
  typedef ReportTaskInput { typeLabel, parentTitle, task, sessionId: string | null }
  buildClaimPrompt({ typeLabel, parentTitle, task, brief: Brief | null, excerpt: string }): string
  buildRefinePrompt(同上入参): string
  buildRoundMessage({ claimed, done, failed, blocked }: 各为 ReportTaskInput[], config): string
      // 按 config.reportDetail 裁剪；空组不出段落；格式见 5.3
  buildBlockedNotification(task, typeLabel): { title, body }

flows/ingest.mjs
  ingestInbox(ctx, board, config, now): Promise<{ board, applied: number, failed: number, files: string[] }>
      // 只合入，不删文件：处理过的文件名交回去，调用方在看板落盘之后才删（反过来会丢任务）；
      // 为主任务补全 parents（标题与会话引用）；这一轮读不到的主任务不动它原来的信息；
      // 标记 missing 的主任务 10 分钟内不重复探测
  removeProcessedFiles(ctx, files): Promise<void>                            // 看板落盘之后删 inbox 文件

flows/track.mjs
  trackBoard(ctx, board, config, now): Promise<{ board, events: { done, failed, blocked } }>
      // running / blocked：读子会话状态并推进，规则见第 8 节；done 时解析最后一条回复
      // refine 有值的任务：对账扩写会话，完成后回填 details 并归档该会话

flows/delivery.mjs
  deliver(ctx, board, config, now, groups: PendingGroup[], scope: string): Promise<Board>
      // 发给每个主任务一条汇报，把送达标记写回看板；scope 区分自动汇报与手动重发
  reportRequestId(message, scope, group): string
      // 幂等键：scope + 每条任务的尝试轮次（attemptEpoch）+ 正文

flows/claim.mjs
  claimTasks(ctx, board, config, now, onlyTaskId: string | null,
             commit: (board: Board) => Promise<void>): Promise<
              { board, claimed: Task[], failed: Task[], retrying: Task[] }>
      // onlyTaskId 指定时只认领它且不占并发名额；认领成功后把子会话改名为「T-3 标题」；
      // 建会话之前先把 claiming 落盘（commit），扩展进程在途中退出时磁盘上留得住中间态；
      // requestId 由两段组成：attemptEpoch（尝试轮次，重新打开时加一）与 n = claimFailures + 1
      // （第几次尝试，而 claimFailures 只数「宿主明确拒绝」）。所以：
      // 结果不明时两段都不变，重试用同一个 identity，不会多建子会话；
      // 明确拒绝后 n 加一，是一个新请求；重新打开时 attemptEpoch 加一，否则宿主会把上一次的旧子会话拿回来

flows/notify.mjs
  notifyRound(ctx, board, events: RoundEvents, config, now): Promise<Board>
      // 每个主任务最多一条消息；送达后标记 receiptAt / reportedAt / blockedNotified
      // silent 与 attention_only 的规则见第 6 节；发送报 forbidden 的主任务标 unreachable，之后不再自动重试
  resendReports(ctx, board, taskIds, config, now): Promise<Board>
      // 清掉这些任务的 reportedAt 后补发一条

flows/refine.mjs
  startRefine(ctx, board, taskId, config, now): Promise<{ board, error: string | null }>
      // 任务必须是 todo 且没有进行中的 refine；扩写会话改名为「T-3 完善说明」

scheduler.mjs
  typedef SchedulerState { lastScanAt, nextScanAt, running: boolean, lastError: string, scanCount: number }
  createScheduler(ctx, initial: { board, config }, onChange): Scheduler
  Scheduler {
    getBoard(): Board            getConfig(): BoardConfig           getState(): SchedulerState
    start(): Promise<void>        // 读盘、立即扫一轮、按配置排定后续扫描
    stop(): void                 // 清掉定时器
    reschedule(): void           // 配置变更后按新间隔重排
    scanNow(): Promise<void>     // 与正在进行的扫描互斥，排在其后
    update(mutate: (board, config, commit) => Promise<{ board, config, error?: string | null }>): Promise<void>
      // 面板改看板的唯一入口；mutate 返回的 error 记进「最近一次错误」（面板顶栏显示），
      // 这一步的看板改动照样保留——认领失败时任务已经退回「待认领」，不能因为报错又停在「认领中」
  }
  // 扫描与 update 排在同一条串行队列上；每次变更后写盘并调 onChange
  // 单轮顺序：ingest → track → claim → notify；每一步兜住异常，失败记入 lastError 与日志
```

### 13.5 视图工具（`extension/tools.mjs`，页面经 `window.zcode.callTool` 调用）

| 工具 | 入参 | 返回 |
| --- | --- | --- |
| `getBoard` | 无 | `{ locale, config, tasks, briefs, parents, scheduler, focusSession, typeLabels, limits }`（`limits` 是 `core/config.mjs` 的 `CONFIG_LIMITS`，页面用它显示每个配置项的合法范围） |
| `getTexts` | `{ view: "board" \| "settings" }` | `{ locale, texts }`（common 与该视图变体合并） |
| `saveConfig` | `{ patch }` | `{ ok, config }`；不合法时抛中文错误 |
| `saveBrief` | `{ parentSessionId, premise, conclusions }` | `{ ok }` |
| `addTask` | `{ parentSessionId, type, title, details?, acceptance?, priority? }` | `{ ok, task }` |
| `updateTask` | `{ taskId, patch }` | `{ ok, task }` |
| `cancelTasks` | `{ taskIds }` | `{ ok, changed }` |
| `reopenTasks` | `{ taskIds }` | `{ ok, changed }` |
| `refineTask` | `{ taskId }` | `{ ok, task }` |
| `claimNow` | `{ taskId? }` | `{ ok, claimed, failed }`（`failed` 是没能认成的任务数，调用方据此区分「没有空闲名额」与「认领全部失败」） |
| `scanNow` | 无 | `{ ok, scheduler }` |
| `resendReport` | `{ taskIds }` | `{ ok, sent }` |
| `retryParent` | `{ parentSessionId }` | `{ ok }` |
| `openSession` | `{ sessionId }` | `{ ok }` |
| `requestGrant` | 无 | `{ granted }` |

页面**每 5 秒调一次 `getBoard` 轮询**（页面不可见时暂停），不用资源订阅。
视图 `board`（任务看板）与 `settings`（看板设置）都是 `scope: "app"`；`nav.primary` 放看板，角标显示阻塞任务数。
看板页顶栏有「授权」按钮，调 `requestGrant` 请宿主弹授权对话框（§17.12 的 H12）：未授权时扩展照常激活，
只是读不到任何会话，授权之后自己恢复。分组头在「汇报无法送达」与「会话读不到」两种情况下都给「重试」按钮
（`retryParent`：重新读一次主任务的会话信息，顺带清掉标记）。

### 13.6 MCP 工具（`server/`，server 名 `board`）

| 工具 | 入参 | 返回 |
| --- | --- | --- |
| `publish_tasks` | `{ brief: { premise, conclusions }, tasks: TaskInput[] }` | `{ published: [{ id, title, type }], note }` |
| `list_tasks` | `{ status?: string[], type?: string[] }` | `{ tasks: [{ id, type, title, status, priority, parentSessionId, assigneeSessionId, hasDetails, docsReported }] }` |
| `get_task_reports` | `{ taskIds?: string[], status?: string[] }`（至少给一个） | `{ reports: [{ id, title, status, resultSummary, docsNote, docsReported, assigneeSessionId, lastError }] }` |
| `update_task` | `{ taskId, ...TaskPatch }` | `{ queued, note }`（`note` 说明请求已排队，几秒后生效） |
| `cancel_tasks` | `{ taskIds }` | `{ queued, note }`（同上） |

- 主任务归属取自 `tools/call` 的 `params._meta.session_id`，取不到时再试 `_meta["com.zcode/request-context"].session_id`。
- 写入 inbox **之前**先校验（分类是否存在、必填字段、brief 非空），不合法直接返回工具错误，让模型立刻看到。
- 读类工具直接读 `board.json`（只读），返回里注明「刚发布的任务最长一个扫描间隔后才出现在看板」。
- 工具描述写给模型看：说明看板会自动派子任务执行并汇报、brief 怎么写、`get_task_reports` 用来按需拉取详情（第 6 节）。

### 13.7 清单要点（`.zcode-plugin/plugin.json`）

- `extension`：`engines.zcode "^1.4.0"`、`main "./extension/index.mjs"`、`activationEvents ["onAvailable"]`、
  `grants ["sessions.write", "notifications"]`、`protocols { sessions: 1 }`、两个视图（`board`、`settings`，均 `scope: "app"`）。
- `slots`：`nav.primary` → `board`；`sidePane.launcher` → `board`、`settings`。
- `mcpServers.board`：`{ type: "stdio", command: "node", args: ["${ZCODE_PLUGIN_ROOT}/server/index.mjs"] }`。

### 13.8 测试策略

- 宿主上下文用 mock（`test/helpers.ts`，显式类型），数据目录用临时目录。
- `test/server.test.ts` 用 `node:child_process` **真实启动** MCP server，经 stdin / stdout 跑 JSON-RPC（带 `_meta.session_id`），断言 inbox 落盘与工具错误。
- `test/flows.test.ts` 与 `test/e2e-loop.test.ts` 里，把 mock 收到的 `createSession` / `sendToSession` 入参
  交给宿主真实的 schema 校验（`packages/session-control/src/contract/app.ts` 的 `appCreateSessionInputSchema` 等，
  在 `vitest.config.ts` 里把 `#session-control/contract/` 指到源码目录），防止入参形状写错。
- `test/e2e-loop.test.ts` 跑通离线闭环：MCP 子进程发布 → `scanNow` → 断言以正确入参创建子会话 →
  把子会话置为已完成后下一轮 → 主任务收到符合档位的汇报、任务 `done` 且已标记汇报。
- 新测试文件登记进 `scripts/engineering-test-files.json`（按字母序），由 `pnpm test:engineering` 可跑到。
  登记的测试必须用相对路径导入宿主契约（`#session-control/contract/…` 只有插件自己的 vitest 配置有那个别名，
  仓库根的工程门禁配置没有），否则工程门禁选不中它。
- `test/regressions/` 放按「已修复的缺陷」组织的回归用例（入口 `regressions.test.ts`，同样登记进工程门禁）。
