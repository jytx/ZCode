# subtask-panel：子任务面板

ZCode **扩展**（extension）。解决「主会话干完分析，后续工作散落各处找不回来」的痛点：
把主会话分叉（fork）成独立子任务，在同一个面板里集中回访、继续对话。

- 面板列出当前会话的全部分叉子任务（按更新时间倒序）；
- 「新建子任务」：填一句这个子任务要做什么 → fork 当前会话 → **立刻把这句话派发给子任务**，它马上开始干活；
- 点条目标题：在主窗口打开该子任务（可看完整对话）；
- 点「继续对话」：直接在面板里给子任务发消息，子任务在自己的会话里跑，不打扰主会话；
- 子任务同样出现在左侧栏（fork 的原生行为）。面板提供的是「一个入口看全部派生工作」的回访视图。

## 工程结构

```
plugins/subtask-panel/
├── .zcode-plugin/plugin.json   # 安装清单：extension 段 + sidePane.launcher 插槽
├── package.json                # 仅声明 "type": "module"，零第三方依赖、无构建链
├── extension.js                # 扩展入口：注册视图 + 四个视图工具
├── lib/
│   ├── childSessionStore.js    # 父子关系映射的存储（<dataPath>/child-sessions.json）
│   └── sessionApi.js           # ctx.sessions.* 的语义封装（fork / list / send / open）
└── ui/index.html               # 面板页面（原生 HTML/CSS/JS 单文件，全部内联，适配沙箱 CSP）
```

规范见仓库 `docs/plugins/extension-host.md`；设计讨论见仓库 `discuss/subtask-panel-plugin-design.md`。

## 工作原理

1. 清单声明扩展与入口：
   - `extension.engines.zcode = "^1.4.0"`（扩展 API 版本，主版本须与宿主一致）；
   - `extension.grants = ["sessions.write"]`（含读能力；用户首次使用前需在「扩展」分区授权）；
   - `extension.contributes.views` 声明视图 `subtasks`；
   - `slots["sidePane.launcher"]` 把视图挂到**侧栏新标签页启动页的「扩展」分区**（这是官方插槽，不需要远端推荐配置）。
2. 扩展进程激活后 `ctx.views.register("subtasks", ...)` 注册视图（官方「写法一」：宿主把视图包成 MCP server，插件不用自己起 MCP 进程）。
3. 面板页面在沙箱里通过 `window.zcode.callTool(...)` 调四个视图工具，工具在扩展进程里执行，再经 `ctx.sessions.*` 访问会话：
   - `listChildSessions`：列出当前会话的子任务；
   - `forkChildSession`：把当前会话分叉成子任务；
   - `sendToChildSession`：给子任务发消息；
   - `openChildSession`：在主窗口打开子任务。

## 两个已知限制（都源于宿主当前的能力边界）

| 限制 | 原因 | 表现 |
| --- | --- | --- |
| 只能列出**本扩展创建过**的子任务 | 扩展的会话列表只列根会话（CLI 侧 `listStored` 固定 `roots: true`），且会话摘要不含 `parentSessionId`，宿主也没有「按父枚举子会话」的读接口 | 父子关系由扩展在 `dataPath` 里维护（`lib/childSessionStore.js`）；手动创建的同名会话不会出现在面板里 |
| fork 的边界取「最近一条可分叉的助手消息」 | 宿主的 fork 动作必须给一个稳定边界（某条助手消息的 id），且只接受 owner 标记可分叉的轮尾段 | 依次尝试最近的几条助手消息，命中的即分叉点，历史完整复制；会话还没有助手回复时无法创建 |

## 安装

插件通过本地 marketplace 安装。`source: directory` 的市场有**源目录**与**镜像**两处：
源目录在 `known_marketplaces.json` 里登记的 `source.path`（例如 `~/.zcode-local-marketplace`），
镜像在 `~/.zcode/cli/plugins/marketplaces/<市场名>/marketplace.json`。**改镜像会被同步覆盖，要改源目录。**

```jsonc
// <源目录>/marketplace.json —— 加一条条目
{
  "name": "zcode-local-dev",
  "plugins": [
    { "name": "subtask-panel",
      "source": { "source": "directory",
                  "path": "<本插件目录的绝对路径>" } }
  ]
}
```

```bash
# 安装（CLI 入口：/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs）
zcode plugins install subtask-panel@zcode-local-dev --scope user
```

装好后：

1. 侧栏点「+」打开新标签页，**扩展**分区出现「子任务」条目；
2. 首次点击时弹出授权框（「允许「subtask-panel」读取和操作会话？」），同意后才能调用会话能力；
3. 左侧先打开一个**有助手回复**的会话，再进面板：填一句这个子任务要做什么 → 点「新建子任务」。

> 扩展进程与其它扩展跑在同一进程，权限共享（宿主授权文案里会说明）。只启用你信任的插件。

### 改了源码之后

插件装的是**缓存副本**（`~/.zcode/cli/plugins/cache/<市场名>/subtask-panel/<版本>/`），源码改动不会自动生效：

```bash
zcode plugins install subtask-panel@zcode-local-dev --scope user   # 重新拷贝到缓存
```

（`zcode plugins update` 在本插件上会报 `plugin_dependency_missing` 的自依赖错误，是 CLI 的已知毛病；
用 `install` 覆盖即可。）改完还要**重启 ZCode**，让扩展进程换代重激活。

## 调试

- 扩展日志：宿主日志里的 `[extension-host]` / `[extensions]` 前缀，插件侧用 `ctx.log.info(...)`。
- 插件目录下的 `dataPath`（宿主按插件派生）里是父子关系映射文件 `child-sessions.json`。
- 宿主重启会让扩展换代（`gen` 变化），旧视图实例失效并重建。
