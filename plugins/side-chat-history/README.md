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
extension/index.mjs        扩展入口：订阅会话列表、注册视图与工具
extension/markdown.mjs     行内 Markdown 解析：输出结构化片段，不产出 HTML 字符串
extension/viewModel.mjs    视图模型：条目、片段、文案与相对时间
extension/tools.mjs        视图工具：刷新、重开辅助对话、请求授权
extension/panel-core.mjs   面板页面的核心：状态、宿主桥、纯函数（页面源文件）
extension/panel-view.mjs   面板页面的视图：DOM 渲染与事件分发（页面源文件）
ui/panel.template.html     面板页面模板（页面源文件）
ui/index.html              构建产物：模板 + 内联脚本，清单里的视图入口指向它
scripts/build-panel.mjs    构建脚本：内联两个页面脚本
scripts/smoke-test.sh      测试入口：构建 → 行数门禁 → 语法检查 → 类型检查 → 测试
```

## 开发

改完页面源文件要重新构建再安装（沙箱只服务一个 HTML 文件）：

```bash
node plugins/side-chat-history/scripts/build-panel.mjs
```

跑完整检查：

```bash
bash plugins/side-chat-history/scripts/smoke-test.sh
```

单元测试与页面冒烟也挂在仓库的工程门禁里：

```bash
pnpm test:engineering plugins/side-chat-history/test/extension.test.mjs \
  plugins/side-chat-history/test/markdown.test.mjs \
  plugins/side-chat-history/test/page.test.mjs
```
