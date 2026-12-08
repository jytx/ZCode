# 子任务面板插件（subtask-panel）设计方案

- 状态：**已实现（v4.0.0 扩展方案，见第 11 节）**
- 日期：2026-11-03（初版）／2026-11-25（扩展方案落地，见第 11 节）
- 演进：
  - v3.x 方案（第 1–10 节）：改宿主源码 + 插件 UI 实现，**已归档在分支 `feat/plugin-ui-child-sessions`**（commit `c82fb615`），因 SaaS 版客户端无对应通道而未采用；
  - v4.0.0 方案（第 11 节）：改用官方**扩展（extension-host）**机制，**不改宿主源码、SaaS 版可用**，为当前实现。
- 已确认决策（当前）：
  - 实现路径：**宿主通用能力（官方扩展机制）+ 插件主体**，零宿主改动、零上游维护成本；
  - 隐藏策略：**不隐藏**——子任务在左侧栏正常可见（fork 的原生行为），面板提供集中回访入口。

---

## 1. 背景与目标

在侧栏"新标签页"（打开标签页启动器）增加"子任务"入口，插件面板内：

1. 列出当前会话的全部子会话；
2. 提供"新建"按钮：以当前会话为父，fork 创建新子会话（继承上下文）；
3. 子会话**只在插件面板可见**，不出现在左侧栏；
4. 点击子会话条目可打开面板继续对话。

## 2. 可行性调研摘要（关键证据）

| 需求 | 结论 | 关键证据 |
| --- | --- | --- |
| 新标签页加插件入口 | 现状仅展示远端推荐配置，私有插件进不去；改宿主放开 | `packages/ui/src/plugin-ui/adapters/useRecommendedUiPlugins.ts:68-79`（entries 完全由 `uiPluginRecommendations` 驱动，来源为远端配置 `packages/shared/src/clientConfig.ts:52`） |
| 插件面板操作会话 | `window.zcode` 无列会话/建会话/切会话能力，需扩桥 | `packages/desktop/src/renderer/src/plugin-sandbox/aliasApi.ts:16-71` |
| fork + 隐藏 + 可交互 | **现成原语 `createSelectionSideSession`** | 见第 3 节 |
| 子会话不进左侧栏 | selection_side_chat 天然排除，双重保证 | wire 默认只回 `[interactive, fork, workflow_parent]`（`apps/zcode-cli/packages/bootstrap/src/zcode-protocol-v4/task-list-session-membership.ts:10-14`）；`isAuxiliarySessionKind` 含 selection_side_chat（`packages/shared/src/zcode-protocol-legacy-types.ts:93-98`，注释明确"辅助对话可继续输入"） |
| 列子会话 | 数据有（`session.parent_id` + `session_parent_idx` 索引），wire 无按父查询参数，需加 | `zcodeSessionListParamsSchema` 仅 `{workspace, sessionIds?, limit?}`（`packages/shared/src/zcode-protocol/index.ts:2027-2033`）；索引 `apps/zcode-cli/packages/adapters/src/storage/session-store/migrations.ts:48` |

## 3. 核心发现：`createSelectionSideSession` 即所需原语

v4 命令 `createSelectionSideSession`（协议 `packages/shared/src/zcode-protocol-v4/command.ts:84-94`）的语义与需求几乎完全吻合：

- **fork 语义**：CLI handler（`apps/zcode-cli/packages/bootstrap/src/zcode-protocol-v4/commands/handlers/selection-side-session.ts:12-31`）→ core `createSelectionSideConversation`（`apps/zcode-cli/packages/core/src/runtime/methods/session-fork.ts:818-845`）取父会话**最新稳定落盘边界**，走同一个 `commitAtomicConversationFork` 原子事务管线；
- **子会话身份**：child `taskType = "selection_side_chat"`、`parent_id = 父会话`，完整历史对**模型可见**（`visibility: "model-only"`，即子会话 UI 空白开始，但 agent 携带父会话全部上下文）；
- **非 CAS 命令**：不需要 baseRevision/baseLogEpoch，代发简单；
- **ACK 返回 childSessionId**（`command.ts:396`）；
- **UI 配套齐全**：`SelectionSideChatPane`（`packages/ui/src/app-shell/SelectionSideChatPane.tsx`，内嵌 SessionPane，完全复用 composer/消息通道，可继续对话）、`openSelectionSideChatPane`（`packages/ui/src/lib/workspaceSidePane.ts:1931`，按 workspace+parent+child 幂等复用 tab）、失配自动清理（`SessionPane.tsx:3353-3363`）。

### 与 `forkAssistant` 的取舍

| 维度 | forkAssistant（消息分叉） | createSelectionSideSession（副屏会话） |
| --- | --- | --- |
| target 构造 | 必须给 `{rowId, entityId}`（轮尾 assistant 段），代发需先查 rows + CAS revision | 无 payload，天然"fork 到最新" |
| 子会话类型 | `fork`（**会进左侧栏**，违背需求④） | `selection_side_chat`（天然隐藏） |
| 历史 UI 可见性 | 完整复制可见 | model-only：模型有全量上下文，UI 空白开始 |

**选 createSelectionSideSession**。注意其产品差异：子会话界面不回显父会话历史（上下文在模型侧）。若评审认为必须"UI 可见完整历史"，则需 CLI 改动（fork 管线 kind 参数化），另行评估。

## 4. 总体架构与事件顺序

```mermaid
sequenceDiagram
    participant P as 插件面板（webview）
    participant S as 沙箱桥(renderer AppBridge)
    participant B as IPluginUiBridgeService(services)
    participant A as zcodeAgentService
    participant G as Agent(CLI)
    participant U as 侧栏 Tab(SelectionSideChatPane)

    Note over P: ① 打开面板（绑定 parentSessionId）
    P->>S: window.zcode.listChildSessions()
    S->>B: RPC listChildSessions(scope)
    B->>A: listSessions({workspace, parentSessionId})
    A->>G: session/list（wire 新参数）
    G-->>B: sessions[]（sessionKind 过滤）
    B-->>P: 子会话列表

    Note over P: ② 新建子任务
    P->>S: window.zcode.forkSession()
    S->>B: RPC forkSession(scope)
    B->>A: sendConversationCommandV4(envelope: createSelectionSideSession)
    A->>G: v4/command
    G-->>B: ACK { sessionId: childId }
    B-->>P: childSessionId
    P->>P: 刷新列表（重新 listChildSessions）

    Note over P: ③ 打开子会话
    P->>S: window.zcode.openChildSession(childId)
    S->>U: 宿主回调 onOpenChildSession
    U->>U: openSelectionSideChatPane(parent, child)（幂等）
    Note over U: 内嵌 SessionPane，可继续对话<br/>左侧栏全程无变化
```

状态所有者：子会话事实唯一落盘于 agent SQLite（`~/.zcode/cli/db/db.sqlite` 的 `session.parent_id`）；tab 归属 renderer 侧 pane store；插件面板不持有事实，仅做投影与触发。

## 5. 改动清单

### 5.1 wire / CLI：`session/list` 增加 `parentSessionId` 查询参数（唯一动 CLI 的点）

| 位置 | 改动 |
| --- | --- |
| `packages/shared/src/zcode-protocol/index.ts:2027` | `zcodeSessionListParamsSchema` 加 `parentSessionId: nonEmptyString.optional()` |
| `apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts:1720-1724` | store 调用透传 `parentID`；`:1759-1773` 内存 record 循环按 `record.parentSessionId` 过滤 |
| `apps/zcode-cli/packages/contracts/src/interfaces/session-store.port.ts:309` | `ListSessionsInput` 加 `parentID?: SessionId` |
| `apps/zcode-cli/packages/adapters/src/storage/session-store/repositories/sessions.ts:257-312` | 加 `parent_id = ?` 子句（仿 `:292-294` roots 分支；`session_parent_idx` 已存在，同款写法参考 `:167` listOwnedSessionTrees） |
| `packages/services/src/zcode-agent/zcodeAgent.ts:254` + `zcodeAgentService.ts:4632` | 参数透传 |

兼容性：schema 为 `.strict()`，新 Host 对旧 agent 会 `invalid_params`。自建分发（桌面与 agent 同版本构建）风险可控；仍按仓库惯例做能力探测降级（参考 `zcodeAgentService.ts:6670-6691` 先查后发模式），探测失败时插件面板显示"agent 版本过低"。

### 5.2 services：`IPluginUiBridgeService` 加 2 个方法

`packages/services/src/plugin-ui-bridge/contract.ts:107` + `pluginUiBridgeService.ts` + `node.ts:1678` 依赖注入：

```ts
/** 列出 scope.sessionId 的 selection_side_chat 子会话（含 title/updatedAt/sessionKind）。 */
listChildSessions(scope: PluginUiPluginScope): Promise<PluginChildSessionSummary[]>;
/** 以 scope.sessionId 为父，代发 createSelectionSideSession，返回 childSessionId。 */
forkSession(scope: PluginUiPluginScope): Promise<{ childSessionId: string }>;
```

- `listChildSessions`：调 `zcodeAgentService.listSessions({ ...workspace, parentSessionId })`，按 `sessionKind === "selection_side_chat"` 过滤；
- `forkSession`：构造 envelope（`commandId` 用 uuid v7、进程内稳定 `clientId`；`type: "createSelectionSideSession"`、`payload: {}`）走 `sendConversationCommandV4`（`zcodeAgentService.ts:6626`）；
- 失败映射：`proto.sessionNotFound`（父会话已不在 agent 内存，提示先打开父会话）、命令超时。

### 5.3 沙箱桥：aliasApi 扩 3 个扩展方法

| 位置 | 改动 |
| --- | --- |
| `packages/desktop/src/renderer/src/plugin-sandbox/aliasApi.ts:16` | `ZcodeAliasApi` 加 `listChildSessions / forkSession / openChildSession` |
| `aliasRuntime.ts:258 附近` | 用 `app.request({ method: "zcode/list-child-sessions", ... })` 模式实现（仿 setWidgetState） |
| `packages/ui/src/plugin-ui/app/pluginUiInteractionPorts.ts:62` | `wirePluginUiInteractions` 加 3 个 `setRequestHandler` + `PluginUiInteractionCallbacks` 扩回调 |
| `buildPluginUiHostCapabilities.ts:46` | `experimental` 宣告 `zcode/childSessions`（页面按此探测，符合 `pluginSandbox/CONTRACT.md:10` 约定） |

- `listChildSessions / forkSession`：回调 → `IPluginUiBridgeService` 对应方法；
- `openChildSession(childSessionId)`：**不走 services**（开 tab 是 renderer 状态操作），回调面在插件宿主层调 `openSelectionSideChatPane`（`workspaceSidePane.ts:1931`，幂等键含 childSessionId，只能打开已存在的 child）。`SessionPane.tsx:2704-2741` 已有等价"child 已存在"分支可抽复用。

### 5.4 renderer：新标签页放开本地 UI 插件

`packages/ui/src/plugin-ui/adapters/useRecommendedUiPlugins.ts:67-79`：entries 在推荐配置之外，并入"已安装 + 已启用 + 声明 `ui.surfaces`"的本地插件（数据源 `buildStoreItems(state)` 现成）。已安装优先排序行为保持（`:81`）。

这是通用能力增强：任何本地私有 UI 插件都能出现在新标签页，与本插件解耦。

### 5.5 插件工程（新建，独立目录）

```
subtask-panel-plugin/
├── .zcode-plugin/plugin.json     # ui.surfaces + mcpServers
├── server/                       # MCP server（stdio）：只承载 ui:// 资源与面板声明
└── ui/                           # 面板 HTML（子会话列表 + 新建按钮）
```

manifest 要点（参考 `UI_PLUGIN.md:300-329`）：`ui.surfaces[0] = { id: "subtasks", title: "子任务", server: "app", resourceUri: "ui://subtasks/index.html", availability: "session" }`。面板逻辑：

- 进入时 `window.zcode.ready()` → 探测 `experimental["zcode/childSessions"]` → `listChildSessions()` 渲染列表；
- 新建按钮 → `forkSession()` → 成功后重拉列表并 `openChildSession(childId)`；
- 刷新策略第一版为"进入/操作后拉取"，不做事后推送（见第 8 节）。

## 6. 关键设计决策记录

1. **创建走 `createSelectionSideSession` 而非 forkAssistant**：免 CAS、免 target 构造、天然 selection_side_chat（隐藏 + 可交互），CLI 零改动。
2. **列子会话走 wire `session/list` 加参数**，而非插件直读 SQLite：私有 schema 不可依赖；`session/subagents` 只覆盖 subagent_child 不可复用；v4 专用只读查询为备选（改动面相当，但不受旧 strict schema 影响，若兼容性问题突出再切换）。
3. **openChildSession 在 renderer 收口**：开 tab 属 UI 状态，services 层无法完成；复用现有幂等入口，插件无法伪造打开不存在的会话。
4. **入口放开做在宿主 launcher 层**（通用），不做插件私有后门：保持"宿主通用能力 + 插件业务"边界。

## 7. 验收场景

| # | 场景 | 预期 |
| --- | --- | --- |
| 1 | 安装并启用插件，打开有正式会话的工作区，点侧栏"+"新标签页 | "应用插件"分区出现"子任务"入口 |
| 2 | 点击入口 | 面板以侧栏 tab 打开，列出该会话现有子会话（空则空态） |
| 3 | 点"新建" | 创建成功，列表即时出现新条目；**左侧栏无任何新增** |
| 4 | 点子会话条目 | 打开 SelectionSideChatPane，可输入并得到带父会话上下文的回复 |
| 5 | 重启 ZCode 后再次打开面板 | 子会话列表仍在（事实在 agent SQLite） |
| 6 | 父会话未在 agent 内存时点"新建" | 明确报错提示（sessionNotFound 映射），不静默失败 |
| 7 | 远程 workspace / 草稿态 | 沿用现有限制：入口不出现或 toast 不支持（`PluginUiLauncherItems.tsx:127-132` 现有行为） |
| 8 | 旧版本 agent（无 parentSessionId 参数） | 能力探测降级，面板提示 agent 版本过低 |

## 8. 风险与未决问题

1. **model-only 差异（需你拍板）**：子会话 UI 不回显父会话历史（上下文只在模型侧）。若要"UI 可见完整历史"，需把 fork 管线 kind 参数化（CLI 改动），范围扩大。
2. **列表实时性**：第一版无推送。子会话在别处被删除/结束时面板不自动更新，重进面板刷新。后续可考虑宿主广播 sessions-index 增量（selection_side_chat 不在该索引中，需新增投影面）。
3. **删除子会话**：第一版不做（协议无删会话命令，超范围）；子会话随父会话数据生命周期存在。
4. **strict schema 兼容**：自建分发同版本无风险；对外分发需保证能力探测路径可靠。
5. **多面板并发**：同 parent 多个插件面板 tab 各自拉取，无共享状态，一致性以 agent SQLite 为准，可接受。

## 9. 工作量评估

| 模块 | 规模 |
| --- | --- |
| wire/CLI（list 加参数 + 能力探测） | 小（约 6 处文件，均为局部修改） |
| services 桥 2 方法 | 小 |
| 沙箱桥 3 方法 + capabilities | 中（6 层链路各一处，模式现成） |
| launcher 放开本地插件 | 小（1 处） |
| 插件工程（manifest + 面板 UI） | 中（新建工程，UI 从零） |
| 测试 | 单测（services/桥）+ 桌面 E2E（验收场景 1-4） |

## 10. 实现落地记录（2026-11-03）

四路并行实现完成，与原方案的差异与最终决策如下（原章节保留作为评审记录）：

### 10.1 接口与数据口径

- `PluginChildSessionSummary` 字段按真实 `zcodeSessionInfoSchema` 收紧：`title: string`、`createdAt: number`、`updatedAt: number`（毫秒时间戳，全部非空；原契约的可空写法仅保留在沙箱守卫的宽容读取层）。
- wire `zcode/list-child-sessions` 结果形状为 `{ sessions: [...] }`，由 desktop 侧守卫（`aliasChildSessions.ts`）解包为数组后经 `window.zcode.listChildSessions()` 返回（面板拿到的是数组）。
- **parent 查询语义决策（重要）**：`session/list` 传 `parentSessionId` 时**不再叠加** `TASK_LIST_SESSION_TYPES` 过滤（DB 与内存两路径一致）——否则 `selection_side_chat` 会被默认任务列表类型全部滤空，面板拿不到数据；上层桥再按 `sessionKind === "selection_side_chat"` 收窄（双重过滤）。不传 `parentSessionId` 时默认行为完全不变。
- 插件 `resourceUri` 落地为 `ui://subtask-panel/index.html`（首段为插件名，符合 UI_PLUGIN.md 惯例；5.5 节的 `ui://subtasks/` 写法作废）。

### 10.2 结构性偏离（均因既有约束）

- 沙箱桥三个 handler 未放进 `pluginUiInteractionPorts.ts`（会超行数上限且与 childSessionPorts 产生循环依赖），拆为独立 `pluginUiChildSessionPorts.ts`，由 controller 在 attachPort 同一挂接点调用——功能与调用链等价。
- `openChildSession` 的 tab 打开接线：pane state 是 `useAppPanels` hook 内 `useState`（非全局 store），页面管理层不在 React 树内拿不到；采用模块级 opener store（`pluginUiChildSessionStore.ts`）+ `useAppPanels` 内 `useEffect` 注册 `handleOpenSelectionSideChat`，`App.tsx` 等所有权外文件零改动。
- services 实现主体外移至 `plugin-ui-bridge/childSessions.ts`（原 `pluginUiBridgeService.ts` 已 441 行超限）。
- CLI 侧 `sessions.ts` / `server-operations.ts` 等存量超行数文件仅做最小增量（拆分需动所有权外文件，另行安排）。

### 10.3 落地文件清单

| 层 | 文件 |
| --- | --- |
| shared/CLI | `zcode-protocol/index.ts`（schema+注释）、`session-store.port.ts`、`repositories/sessions.ts`、`server-operations.ts` |
| services | `zcodeAgent.ts`、`zcodeAgentService.ts`、`plugin-ui-bridge/contract.ts`、`childSessions.ts`（新）、`pluginUiBridgeService.ts`、`node.ts` |
| desktop 沙箱 | `aliasApi.ts`、`aliasRuntime.ts`、`aliasChildSessions.ts`（新） |
| ui 宿主 | `pluginUiInteractionPorts.ts`、`pluginUiChildSessionPorts.ts`（新）、`pluginUiChildSessionStore.ts`（新）、`pluginUiHostControllerContract.ts`、`pluginUiHostController.ts`、`buildPluginUiHostCapabilities.ts`、`pluginUiManagedPage.ts`、`useAppPanels.ts`、`useRecommendedUiPlugins.ts` |
| 插件工程 | `plugins/subtask-panel/`（manifest + server + 面板 + README，5 文件 702 行） |
| 测试/登记 | services/desktop/ui 各 1 个测试文件（9+3+3 用例）+ CLI 2 个既有文件追加用例；`scripts/engineering-test-files.json` 登记两个新文件；`architecture-policy.yaml` 加 `plugin-child-sessions-split-files` 例外 |

### 10.4 官方"子智能体目录"对比结论（评审补充）

官方 SubagentDirectory（v3.12.x）是只读审计视图：可回访（持久化+重启恢复）、不进左侧栏，但 `guard.subagentReadOnly` 拦截全部输入命令、无 composer、无用户创建入口、subagent 为 fresh context（不复制父转录）。与本插件定位互补（目录=回看 subagent，插件=可交互子任务），`subagent_child` 改可写路径风险最高（需新造"child 交互式复活"runtime 链路 + 打破 SAT27-29 验收合同），不予采用。

### 10.5 二期候选：吸收目录数据链路，面板升级"派生工作统一视图"（待用户拍板，未实施）

借鉴方向不是复用目录 UI，而是吸收其数据链路：services 层已有现成公开方法 `zcodeAgentService.listSessionSubagents`（`zcodeAgentService.ts:4653`，wire `session/subagents`，返回 running/ended 分组 + title/summary/时间，持久层驱动、重启可恢复）。若采纳：

- 插件面板增加"智能体"分组，与"子任务"分组并列——主会话的全部派生工作（fork 子任务 + agent 派的 subagent）一个面板可回访；
- 增量改动：services 桥 +1 薄封装方法（零新 wire 调用）、沙箱桥 +1 方法 `zcode/list-subagent-sessions`、面板 +1 分组渲染；
- 第二期可选：点击 subagent 条目打开官方只读详情面板（`SubagentSessionSidePane`），需在既有 opener store 模式上再接一个 opener；
- 两种派生方式天然互补：subagent = fresh context 由 agent 驱动，子任务 = 继承父转录由用户驱动。

---

## 11. v4.0.0 扩展方案（当前实现）

### 11.1 为什么换方案

v3.x 方案（第 1–10 节）依赖改宿主源码。宿主升级到 **v4.0.0** 后新增了官方**扩展宿主**（extension-host），
把此前缺的三样能力全部补齐，且**不需要改宿主**：

| v3.x 的死结 | v4.0.0 扩展机制的解法 | 依据 |
| --- | --- | --- |
| 新标签页入口只能靠远端推荐配置，私有插件进不去 | `slots["sidePane.launcher"]` 官方插槽，位置就是"新标签页启动页的扩展分区" | `docs/plugins/extension-host.md` §6 插槽目录表；§293 |
| 插件没有列/建/开会话的能力 | `ctx.sessions.*` 官方能力表：listSessions / readSession / forkSession / sendToSession / openSession / readRows | 同上 §17.3 能力表 |
| 面板只能做 MCP App（有正式会话才能开） | `ctx.views.register` → 侧栏 `extension-view` 标签页，扩展分区不受"需要正式会话"限制 | 同上 §8 扩展视图 |

关键前提已核实：本机安装的 **ZCode 4.0.0（4.0.0.10870）已含扩展能力**（app.asar 内 `extension-host` 126 处、
`sidePane.launcher` 54 处），因此**在日常使用的 SaaS 客户端上直接可用**，无需自建客户端。

### 11.2 实现结构

```
plugins/subtask-panel/
├── .zcode-plugin/plugin.json   # extension 段（engines/grants/protocols/contributes）+ sidePane.launcher 插槽（两个视图条目）
├── package.json                # 仅 "type": "module"，零依赖、无构建链
├── extension.js                # 扩展入口：注册两个视图
├── lib/childSessionStore.js    # 父子关系映射（<dataPath>/child-sessions.json，原子写）
├── lib/sessionApi.js           # ctx.sessions.* 的语义封装（fork / list / send / open / subagent）
├── lib/texts.js                # 面板文案（中英两套，随宿主语言切换）
├── lib/viewTools.js            # 视图工具定义（页面 ↔ 会话能力之间的桥）
├── ui/index.html               # 子任务面板（可交互：创建 / 派活 / 打开）
├── ui/subagents.html           # 智能体面板（只读：主会话派生的子智能体）
├── test/extension.test.ts      # 运行时逻辑测试（已登记进工程门禁）
└── vitest.config.ts            # 插件独立测试配置
```

拆成两个视图的理由：沙箱页面是**单文件**（宿主只从 `entry` 提供一个资源，外部 script/css 走不通
MCP 资源加载），一个页面要同时承载「子任务（可交互）」与「智能体（只读）」会超出单文件行数预算；
拆开后两个页面各自简单直白，侧栏新标签页里也成了两个语义清晰的入口。文案移到扩展侧下发，
页面不必背着两套语言表。

数据流（扩展进程是唯一事实持有者，面板只做投影）：

```text
面板页面（沙箱 webview）
  │ window.zcode.callTool("listChildSessions" / "forkChildSession" / "sendToChildSession" / "openChildSession")
  ▼
扩展进程（extension.js，视图工具）
  │ ctx.sessions.*  →  Window Host 能力网关  →  session-control facade  →  CLI
  ▼
父子关系：扩展自维护 <dataPath>/child-sessions.json（宿主不提供按父枚举的读接口）
```

### 11.3 与宿主能力边界的取舍

| 需求 | 扩展机制下的实现 | 代价 |
| --- | --- | --- |
| 新标签页入口 | `slots["sidePane.launcher"]` → 视图条目 | 无 |
| 列出子任务 | 扩展自维护父子映射 + 按 id 逐个 `readSession(view:"summary")` 补最新状态 | 只能列**本扩展创建过**的子任务；`listSessions` 只列根会话，不能用 |
| 新建子任务 | `readSession(view:"messages")` 取最近的可分叉**助手**消息 → `forkSession({atMessage})` | 会话还没有助手回复时无法创建；fork 边界必须是助手消息 |
| 派活 | `sendToSession`；**新建时创建即派活**（面板填一句任务描述，fork 后立刻发给子会话；留空则用默认派活句） | 需 `sessions.write` 授权；派活失败不回滚创建，面板提示原因 |
| 打开子任务 | `openSession` | 子任务在左侧栏同样可见（用户已确认接受） |

授权：清单声明 `grants: ["sessions.write"]`；用户首次使用前在"扩展"分区授权，记录存
`~/.zcode/v2/extensions/grants.json`。

### 11.4 验证结果

| 检查 | 结果 |
| --- | --- |
| 清单通过宿主校验器 `validateExtensionManifest` | ✅ status=ok，视图与插槽目标一致 |
| 插件运行时逻辑测试（mock ctx 跑通新建/列表/派活/打开/错误分支） | ✅ 6 用例全过，已登记工程门禁 |
| 全部 JS 语法检查 | ✅ |
| 文件行数（≤300）与目录文件数（≤8） | ✅ |
| 真实客户端集成（装入 ZCode 4.0.0 并点开面板） | ⏳ 待用户验证 |

### 11.5 智能体面板（已实施，2026-11-25）

用户追加需求：面板要能看到**主会话创建的 subagent**。逐类查证后（§11.6），只有一类可达：

| 子会话类型 | 父会话行可反查？ | 扩展 API 可枚举？ | 结论 |
| --- | --- | --- | --- |
| `subagent_child`（Agent/Task 派生） | ✅ 父会话 `kind:"subagent"` 行带 `childSessionId` | ✅ 读父会话 rows 即可 | **已实现**（只读元信息） |
| `workflow_child` / `nested_workflow_child` | ❌ actor 会话 id 只在 workflowRuns 快照里 | ❌ 34 条能力里没有 workflow 能力 | 需宿主新增能力（用户决定先放一放） |
| `selection_side_chat`（"辅助对话"） | ❌ 父侧连 `SessionForked` 事件都不追加，child 首部也无 `forkNotice` | ❌ 不在任务树 | 不可枚举（宿主自己也没有反查路径） |
| `fork`（消息分叉） | ❌ 父时间线零行（CLI 有意停产 `forkCreated`） | ⚠️ fork 在 `TASK_LIST_SESSION_TYPES` 里，**能列出来**，但 `sessionSummarySchema` 是 strictObject 无父标识，认不出父 | 差一个 `parentSessionId` 字段 |
| 本扩展 fork 的子任务 | — | ✅ 自维护父子映射 | 已实现 |

实现要点：
- 数据源 `ctx.sessions.readRows({sessionId: 父会话})`，按 `beforeRowId` 向前翻页（上限 30 页 = 6000 行）；
- 同一子智能体可能有多行（状态推进），保留 `rowId` 最大的一条（最新状态）；
- **只读**：子智能体会话是隐藏类型（`subagent_child`），不在宿主任务树里，app-control 的 `requireTarget`
  会拒（`forbidden: Product session is not in the authorized source`），所以 `readSession`/`openSession` 都打不开。
- **详情怎么来（不改宿主的唯一通路）**：子智能体的实际输出在**父会话的 toolCall 行**里——
  Agent 工具调用的 `output.text`（`toolOutputSchema` = `{ text, truncated? }`）。
  subagent 行带 `parentToolCallId`，与 toolCall 行的 `toolCallId` 对得上，用它关联即可拿到输出正文。
  注意 subagent 行的 `summaryText` 填的是**派活时的描述**（`description ?? prompt`），不是输出内容。
  所以面板点条目展开 → 显示该子智能体的完整输出；想看含工具调用的完整交互过程仍需宿主自带的「子智能体目录」。

### 11.6 可提上游 PR 的两处小改动

1. **`sessionSummarySchema` 加 optional `parentSessionId`**（`packages/session-control/src/contract/results.ts:11-24`）：
   宿主任务树里本来就有 `ZCodeTaskMeta.forkedFromTaskId`（`zcode-task-types-core.ts:353`），
   但被 strictObject schema 挡在扩展 API 之外。加了之后，**用户手动分叉出来的 fork 会话就能按父归因列出**。
2. **让会话读能力放行隐藏类型的只读访问**（限定本机、只读）：这样子智能体的转录才能点开。
   改动面比第 1 处大（涉及 app-control 的授权模型），要谨慎。

### 11.7 二期候选（沿用 10.5 的结论）

workflow 派生的子任务：需要宿主新增一条能力（如 `sessions.workflowRuns` 或 `sessions.listChildren`），
纯扩展做不到。官方子智能体目录本身是只读审计视图（`guard.subagentReadOnly` 拦截全部输入命令），
不作为可交互实现基础。
