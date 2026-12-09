# 辅助对话历史（side-chat-history）

列出本机 ZCode 已持久化的辅助对话（`selection_side_chat`），点击任意条目即可在右侧面板以原生「辅助对话」标签页重新打开、冷恢复历史消息并继续对话。

## 功能

- **当前对话 / 全部对话**：查看当前主会话名下的辅助对话，或跨对话检索本机全部辅助对话。
- **关键词筛选与空对话开关**：按首条提问摘要、末条预览、父会话标题与工作区目录名过滤；默认隐藏 0 条可见消息的空壳对话，可勾选「显示空对话」找回。
- **富文本摘要**：标题与末条预览按行内 Markdown 渲染（加粗、斜体、删除线、行内代码），界面上不再出现 `**` 与反引号源码。搜索按纯文本匹配，不受标记影响。
- **一键原生重开**：
  - 当前主会话名下：直接在右侧 Side Pane 打开对应的原生 `selection-side-chat` 标签页；
  - 跨会话条目：自动先切换到所属父会话，再在右侧展开并打开该辅助对话。

## 依赖宿主版本与权限

- 扩展 API 版本：`^1.5.0`（需要宿主提供 `sessions.listSelectionSideChats` 与 `workbench.openSelectionSideChat` 能力）
- 所需权限：`sessions.write`（包含读取辅助对话列表与跨会话切换父会话）

## 入口位置

- 左侧导航栏（`nav.primary`）：**辅助对话历史**
- 右侧新标签页 / 启动页（`sidePane.launcher`）：UI 插件分区 **辅助对话历史**

## 目录结构

```text
extension/index.mjs        扩展入口（扩展进程代码）：订阅会话列表、注册视图与工具
extension/viewModel.mjs    视图模型（扩展进程代码）：条目原文、文案与相对时间
extension/tools.mjs        视图工具（扩展进程代码）：刷新、重开辅助对话、请求授权
extension/markdown.mjs     行内 Markdown 解析器（页面代码）：输出结构化片段，不产出 HTML 字符串
extension/panel-core.mjs   页面核心（页面代码）：状态、宿主桥、筛选
extension/panel-view.mjs   页面视图（页面代码）：DOM 渲染与事件分发
ui/panel.template.html     页面模板
ui/index.html              构建产物：模板 + 内联脚本，清单里的视图入口指向它
scripts/build-panel.mjs    构建脚本：把 markdown、core、view 三个脚本按顺序内联进模板
scripts/smoke-test.sh      测试入口：构建 → 行数门禁 → 语法检查 → 类型检查 → 测试
test/                      单元测试、页面冒烟与「扩展 → 页面」契约测试
```

## 更新与重新加载

插件的两部分代码更新时机不同，改插件前先分清改的是哪一部分：

| 部分                                                    | 什么时候生效                                                                                        |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 页面（`ui/index.html`）                                 | 宿主每次打开视图都从磁盘重读。更新插件后重新打开视图即可。                                          |
| 扩展进程代码（`extension/` 下的入口及它 import 的模块） | 入口按文件 URL `import()`，同一个扩展进程里只加载一次。只有扩展声明变了或扩展进程重启才加载新代码。 |

所以：

- **只改页面**：`node plugins/side-chat-history/scripts/build-panel.mjs`，更新插件，重新打开视图。
- **改了扩展进程代码**：除了构建，还要**递增 `plugin.json` 与 `package.json` 的版本号**。安装路径带版本号，
  版本一变扩展声明才变，宿主会重启扩展进程并加载新代码。不递增版本号的话，重装写回同一路径，
  扩展进程拿到的仍是内存里的旧模块——即使卸载重装也一样。临时代替办法是命令面板的「重新加载扩展」或重启应用。

**视图模型只传原文**（`title` / `preview` 是宿主给出的 Markdown 原文），解析与渲染全部放在页面里。
这样页面更新后立即生效，不依赖扩展进程是否已经重启。曾经把解析放在扩展进程、页面只渲染片段：
页面更新后扩展进程还在跑旧代码，视图模型里没有片段字段，标题和预览整行消失（2026-12-09）。
新增视图模型字段前先读 `extension/viewModel.mjs` 顶部说明。

## 开发

跑完整检查（构建 → 行数门禁 → 语法检查 → 类型检查 → 全部测试）：

```bash
bash plugins/side-chat-history/scripts/smoke-test.sh
```

测试也挂在仓库的工程门禁里：

```bash
pnpm test:engineering plugins/side-chat-history/test/
```

- `contract.test.mjs`：真实扩展产出的视图模型直接喂给真实页面产物，并钉住视图模型的字段形状。
- `page.test.mjs`：跑的是**构建产物** `ui/index.html` 里的脚本，改了页面源文件要先重新构建。
- `extension.test.mjs`、`markdown.test.mjs`：扩展入口与解析器的单元测试。
