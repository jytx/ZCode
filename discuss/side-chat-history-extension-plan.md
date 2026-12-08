# 辅助对话历史回访与原生重开方案（方案 A：扩展插件 + 宿主最小能力）

> 状态：待评审确认
> 目标分支：`feat/side-chat-history-extension`（基于 `dev` 拉出）
> 关联文档：[conversation-selection-side-chat.md](../docs/ui/conversation-selection-side-chat.md)、[extension-host.md](../docs/plugins/extension-host.md)

---

## 1. 背景与目标

ZCode 的辅助对话（`selection_side_chat`）虽然会把完整对话历史持久化在本地 SQLite（`~/.zcode/cli/db/db.sqlite`）中，但前端侧栏标签仅驻留内存，关闭标签页或重启应用后即失去入口，且主任务列表与现有扩展会话能力均会过滤或拦截 `selection_side_chat`。

本方案采用 **方案 A（扩展插件 + 宿主最小桥接能力）**：
1. 宿主向扩展进程补充两项受控能力：列出历史辅助对话、请求在右侧栏以原生方式重开指定辅助对话。
2. 新建扩展插件 `plugins/side-chat-history`（「辅助对话历史」），以列表形式展示已有辅助对话，点击后在右侧 Side Pane 打开与原生“辅助对话”完全一致的可交互对话框，并自动从 SQLite 冷恢复历史消息、支持继续对话。

---

## 2. 总体架构与时序

### 2.1 状态所有者与边界

| 事实 / 职责 | 唯一 Owner | 说明 |
| --- | --- | --- |
| 辅助对话记录与消息正文 | 本地 CLI SQLite（`~/.zcode/cli/db/db.sqlite`） | 宿主扩展后端只读查询，不写入、不改表结构 |
| 辅助对话合法性校验与工作区解析 | Window Host（`extensions-service`） | 校验 `childSessionId` 未删除、归属 `parentSessionId` 且类型为 `selection_side_chat`，补全权威 `workspacePath` / `workspaceIdentity` |
| 右侧原生辅助对话标签页 | Renderer（`useAppPanels` / `taskSidePaneMemory`） | 复用 `handleOpenSelectionSideChat` 与 `<SelectionSideChatPane>`，不另造第二套聊天 UI |
| 辅助对话冷恢复与续发 | CLI V4 Runtime（`ColdSessionResumeCoordinator`） | 挂载 `<SessionPane selectionSideChat />` 订阅 child topic 后自动冷恢复；继承的父历史保持 UI 隐藏 |
| 列表展示、筛选与交互 | 扩展插件（`plugins/side-chat-history`） | 跑在扩展进程与扩展视图沙箱中，经能力表调用宿主 |

### 2.2 点击重开主流程

```text
用户点击扩展视图中的某条辅助对话
    │
    ▼
扩展视图页面 ──tools/call: open_side_chat──► 扩展进程（plugins/side-chat-history）
    │
    ├─ [当前主会话 == parentSessionId]
    │     └─► 直接调用 ctx.workbench.openSelectionSideChat({ parentSessionId, childSessionId })
    │
    └─ [跨会话/跨工作区点击]
          ├─► 1. 调用 ctx.sessions.openSession({ sessionId: parentSessionId })
          │      切换主窗口到目标父会话与工作区
          └─► 2. 调用 ctx.workbench.openSelectionSideChat({ parentSessionId, childSessionId })
    │
    ▼
Window Host（extensions-service / capabilityGateway）
    ├─ 校验入参 schema 与授权档位（sessions.read）
    ├─ 只读查询 db.sqlite：核验 child 存在、未删除/未 purge、task_type='selection_side_chat'、parent_id 匹配且父会话未删
    ├─ 补全权威 workspacePath / workspaceIdentity
    └─► selectionSideChatRelay.requestOpen(...)
            ──IExtensionViewsService.onDynamicSelectionSideChatRequests──► Renderer
    │
    ▼
Renderer（ExtensionViewsProvider → App.tsx）
    ├─ 情况 1：当前可见工作区 == targetWorkspaceKey 且 activeTaskId == parentSessionId
    │     └─► 直接调用 handleOpenSelectionSideChat(...)（展开侧栏 + 激活 tab）
    ├─ 情况 2：跨会话/跨工作区切换刚触发，目标 workspace 或 activeTaskId 尚未同步完成
    │     └─► 直接写入目标 workspaceKey 的 taskSidePaneMemory（openSelectionSideChatPane）
    │         并写入 saveTaskSidePaneCollapsedPreference(workspaceKey, parentSessionId, false)
    │         目标作用域就绪时自然还原并展开，不依赖 setTimeout 轮询
    └─► 回执 viewsService.ackSelectionSideChatRequest({ requestId, ok, error? })
    │
    ▼
<SelectionSideChatPane> 挂载 → <SessionPane selectionSideChat /> 订阅 V4 topic
    └─► CLI 从 SQLite 冷恢复历史轮次 → 用户可浏览历史并继续发消息
```

---

## 3. 宿主侧变更设计

### 3.1 扩展协议层（`extension-host-protocol`）

涉及文件：`packages/shared/src/extension-host/`（及同步导出的 `packages/plugin-api/`）

1. **新增能力 1：`sessions.listSelectionSideChats`**
   - `kind`: `"call"`，`backend`: `"service"`，`grant`: `"sessions.read"`
   - 入参 schema：
     ```ts
     {
       parentSessionId?: string;   // 省略时列出本机全部未删辅助对话；传入时仅列出该父会话名下
       includeEmpty?: boolean;     // 默认 false，是否包含尚未发送过可见消息的空辅助对话
       limit?: number;             // 1..200，默认 50
     }
     ```
   - 返回 schema：
     ```ts
     {
       items: Array<{
         childSessionId: string;
         parentSessionId: string;
         parentTitle: string;
         workspacePath: string;
         workspaceIdentity?: string;
         firstQuestion: string;        // 首条可见 user 消息纯文本摘要（剥离 # userselect 块；仅划词时提取首条选区文本）
         lastMessagePreview?: string;  // 末条可见消息简短摘要（可选）
         visibleMessageCount: number;  // 非 hidden 的可见消息条数
         createdAt: number;
         updatedAt: number;
       }>;
     }
     ```

2. **新增能力 2：`workbench.openSelectionSideChat`**
   - `kind`: `"call"`，`backend`: `"renderer"`，`grant`: `"sessions.read"`
   - 入参 schema：
     ```ts
     {
       parentSessionId: string;
       childSessionId: string;
     }
     ```
   - 返回：`undefined`（出错时按扩展标准错误码抛 `not-found` / `forbidden` / `host-unavailable` / `internal`）。
   - 不接受插件手拼的 `workspacePath` / `workspaceIdentity`，统一由 Window Host 从 SQLite 查出并补全，防止路径伪造或跨身份错绑。

3. **版本同步**
   - `EXTENSION_API_VERSION` 建议从 `1.4.0` 升级至 `1.5.0`（向后兼容已有 `^1.0.0` / `^1.4.0` 插件，新插件可声明 `^1.5.0` 以识别旧宿主不兼容）；同步核对 `packages/plugin-api/package.json` 及相关协议测试。

### 3.2 Window Host 扩展服务层（`extensions-service`）

涉及目录：`packages/services/src/extensions/`

1. **新增只读查询模块 `selectionSideChatsBackend.ts`（Node 侧，不进 Renderer bundle）**
   - 复用 `node:sqlite` 以 `readOnly: true` 访问本机 `~/.zcode/cli/db/db.sqlite`（参照 [localUsageEvidence.ts](../packages/services/src/onboarding/localUsageEvidence.ts) 的路径解析与只读模式，支持 `getDataBaseDir()` / 环境变量配置与单元测试注入自定义 dbPath）。
   - 提供两个纯后端方法：
     - `list(input)`：查 `session` 表（`task_type = 'selection_side_chat'`、`time_deleted IS NULL`、`NOT EXISTS (SELECT 1 FROM session_purge ...)`，同时 `INNER JOIN session parent` 确保父会话存在且 `parent.time_deleted IS NULL` 且未在 `session_purge` 中）。再批量查询命中 child 的 `message` + `part` 表，过滤掉继承历史（`visibility === 'model-only'` 或 `semantics.uiVisibility === 'hidden'`），计算 `visibleMessageCount`、`firstQuestion` 与 `lastMessagePreview`。
     - `resolveTarget({ parentSessionId, childSessionId })`：供 `workbench.openSelectionSideChat` 校验并解析出 `{ workspacePath, workspaceIdentity?, parentSessionId, childSessionId }`；不存在或类型/父子不匹配时抛 `ExtensionError("forbidden" | "unavailable", ...)`。
   - **标题摘要提取规则**：
     - 辅助对话在 `session.title` 中固定为 `"Selection side chat"`，没有辨识度。
     - 优先取第一条可见 `user` 消息的纯文本（去除末尾 `# userselect:` 结构块与 `# Conversation selections:` 旧结构块），单行规整并截断至 120 字；
     - 若首条消息只有划词引用/注释而无额外提问正文，则提取第一条选区文本并前缀 `[划词] `（或评论内容）；
     - 若没有任何可见消息（空壳），`firstQuestion` 返回空串，由 UI 展示占位文案「未发送消息的辅助对话」。

2. **新增中转模块 `selectionSideChatRelay.ts`**
   - 与现有 [draftRelay.ts](../packages/services/src/extensions/draftRelay.ts) 完全同构：维护在途 `pending` Map、监听计数、无窗口监听时立即拒为 `host-unavailable`、最后一个订阅者退订或 `dispose()` 时立即收敛在途请求、不靠超时。

3. **扩展视图门面 `IExtensionViewsService`（[views/contract.ts](../packages/services/src/extensions/views/contract.ts)）**
   - 当前已有 10 个方法，新增一对：
     - `onDynamicSelectionSideChatRequests(input?: undefined): Event<ExtensionSelectionSideChatRequest>`
     - `ackSelectionSideChatRequest(ack: ExtensionSelectionSideChatAck): Promise<void>`
   - 总计 **12 个方法**，严格守住 `extensions-service` 单接口 12 方法的架构门禁。

4. **能力网关接线**
   - 在 [capabilityGateway.ts](../packages/services/src/extensions/capabilityGateway.ts) 的 `CapabilityBackends` 与 `createCapabilityHandlers` 中补全这两个新能力的处理函数（`satisfies CapabilityHandlerMap` 静态保证不遗漏）。
   - 在 [windowHostExtensions.ts](../packages/services/src/extensions/windowHostExtensions.ts) 与 `createLocalServices` 中完成装配。

### 3.3 Renderer 层（`extension-slots` & `App.tsx`）

涉及文件：
- `packages/ui/src/extension-slots/contract.ts`：新增 `OpenExtensionSelectionSideChat` 类型。
- `packages/ui/src/extension-slots/adapters/ExtensionViewsProvider.tsx`：新增 `onOpenSelectionSideChat` prop，订阅 `viewsService.onDynamicSelectionSideChatRequests(undefined)`，调用回调后回执 `ackSelectionSideChatRequest`。
- `packages/ui/src/App.tsx`：实现 `handleOpenExtensionSelectionSideChat` 并传给 `<ExtensionViewsProvider>`：
  - 若目标工作区与当前激活工作区一致且 `activeTaskId === request.parentSessionId`：直接退出设置/自动化等非对话主视图（`handleNavigateToTaskMain()`），调用现有的 `handleOpenSelectionSideChat`。
  - 若处于跨工作区/跨父会话切换过渡窗口（当前工作区或 `activeTaskId` 尚未变成目标父会话）：
    - 直接读写目标 `workspaceKey` 的 `taskSidePaneMemory`（调用 `openSelectionSideChatPane` 写入该 tab，并用 `saveTaskSidePaneCollapsedPreference(workspaceKey, parentSessionId, false)` 标记为展开）；
    - 若当前就在目标工作区，顺带同步更新内存态侧栏 state；目标 `parentSessionId` 激活时侧栏即刻渲染并展开该 tab，无需超时重试。

---

## 4. 扩展插件设计（`plugins/side-chat-history`）

参考现有 `plugins/recent-tasks` 与 `plugins/subtask-panel` 的结构规范，新建独立插件目录 `plugins/side-chat-history/`：

```text
plugins/side-chat-history/
├── .zcode-plugin/
│   └── plugin.json           # 清单：声明 engines ^1.5.0、grants: ["sessions.write"]、scope: "app" 视图及插槽
├── package.json
├── README.md
├── extension/
│   ├── index.mjs             # 扩展入口：注册视图、tools（list_side_chats / open_side_chat）与 workbench 变更通知
│   └── tools.mjs             # 列表筛选、重开编排（同会话直开 / 跨会话先 sessions.openSession 再 openSelectionSideChat）
└── ui/
    ├── index.html            # 视图页面：遵守 DESIGN.md 浅/深色主题变量，轻量原生 HTML/CSS/JS
    └── app.mjs               # 渲染列表、当前对话/全部对话切换、关键词过滤、显示空对话开关、点击重开
```

### 4.1 入口与交互

- **入口插槽**：
  - `sidePane.launcher`：右侧空面板 / `+` 新标签页「UI 插件」分区显示 **辅助对话历史**（图标 `messages-square`）。
  - `nav.primary`（可选，待确认）：左侧导航栏底部「插件市场」下方同步放一个入口，便于全局随时查阅。
- **列表视图功能**：
  1. **范围切换**：
     - **当前对话**（默认，当主窗口存在焦点会话时）：仅列出当前主会话名下的历史辅助对话。
     - **全部对话**：列出本机所有主会话下的历史辅助对话，展示所属父会话标题，支持跨会话点击跳转并重开。
  2. **搜索与过滤**：
     - 顶部实时搜索框（按首条提问摘要、末条预览、父会话标题过滤）。
     - 默认隐藏 0 条可见消息的空壳辅助对话，提供「显示空对话」开关按需查看。
     - 手动刷新按钮；同时监听 `ctx.workbench.onDidChange`，切换主会话时自动推送刷新通知给页面。
  3. **条目信息**：
     - 首条提问摘要（主标题，最多两行省略）
     - 末条消息预览（浅色单行）
     - 元信息行：父会话标题（「全部对话」视图展示）· 消息数 · 相对更新时间
     - 点击整行直接重开对应原生辅助对话标签页（复用已打开的同 `childSessionId` tab，不重复创建）。

---

## 5. 文档、架构治理与验证计划

1. **规格文档更新（先于或同步于实现）**：
   - 更新 `docs/plugins/extension-host.md`：记录新增的两项能力（`sessions.listSelectionSideChats`、`workbench.openSelectionSideChat`）及其边界。
   - 更新 `docs/ui/conversation-selection-side-chat.md`：补充“经扩展能力从本地 SQLite 历史重新打开已有 `selection_side_chat` tab”的生命周期说明。
   - 更新受影响模块的 `CONTRACT.md`（`extension-host-protocol`、`extensions-service`、`extension-slots`）。
2. **自动化与工程验证**：
   - 工程单测（Vitest）：
     - `selectionSideChatsBackend` 真 SQLite 测试：过滤软删/purge/孤儿父会话/隐藏继承历史、`firstQuestion` 剥离 `# userselect:`、`includeEmpty` 开关、`resolveTarget` 拒绝非 `selection_side_chat` 与错配 `parentSessionId`。
     - `selectionSideChatRelay` & `capabilityGateway` 测试：入参校验、权限门禁、无监听者 `host-unavailable`、退订中止在途请求。
     - 插件工具单测（`plugins/side-chat-history`）：同会话直开、跨会话先 `openSession` 再 `openSelectionSideChat`、异常透传。
   - 仓库门禁：
     - `pnpm architecture:check --changed`
     - `pnpm typecheck`
     - `pnpm lint`（重点复核 React Hooks 规则）
     - 相关 `pnpm test:engineering ...`
3. **手工端到端实测**：
   - 启动本地桌面端，在主会话发起 1~2 个辅助对话并聊几轮，关闭辅助对话标签页或重启应用；
   - 打开「辅助对话历史」扩展视图，确认列表准确拉出刚才的辅助对话与提问摘要；
   - 分别在「当前对话」和「切换到其他主会话后的全部对话」下点击条目，确认右侧弹出原生辅助对话标签页、历史内容冷恢复完整，并能继续发送新消息且正常收到回复。

---

## 6. 动工前待确认事项

1. **当前工作区未提交改动与分支切法**：
   当前 `dev` 分支存在 4 项与本需求无关的未提交改动（`docs/electron/desktop-bundle.md`、`packages/desktop/scripts/bundle.mjs`、`scripts/engineering-test-files.json`、`packages/desktop/test/desktopBundleBuildPlan.test.ts`）。从 `dev` 拉新分支 `feat/side-chat-history-extension` 时，你希望：
   - **选项 1**：先 `git stash` 暂存这 4 项改动，在干净的新分支上开发（后续可再恢复回 `dev`）；
   - **选项 2**：直接带着这 4 项未提交改动切到新分支，不动它们；
   - **选项 3**：你先自行处理/提交这 4 项改动后再开始。
2. **插件形态确认**：
   - 默认新建独立插件 `plugins/side-chat-history`（推荐，职责单一），还是直接作为第三个视图并入现有的 `plugins/subtask-panel`？
3. **入口位置确认**：
   - 是否同时挂在右侧启动页（`sidePane.launcher`）和左侧主导航栏（`nav.primary`），还是只挂在右侧启动页（类似 `subtask-panel`）？
