# 辅助对话历史（side-chat-history）

列出本机 ZCode 已持久化的辅助对话（`selection_side_chat`），点击任意条目即可在右侧面板以原生「辅助对话」标签页重新打开、冷恢复历史消息并继续对话。

## 功能

- **当前对话 / 全部对话**：查看当前主会话名下的辅助对话，或跨对话检索本机全部辅助对话。
- **关键词筛选与空对话开关**：按首条提问摘要、末条预览、父会话标题与工作区目录名过滤；默认隐藏 0 条可见消息的空壳对话，可勾选「显示空对话」找回。
- **一键原生重开**：
  - 当前主会话名下：直接在右侧 Side Pane 打开对应的原生 `selection-side-chat` 标签页；
  - 跨会话条目：自动先切换到所属父会话，再在右侧展开并打开该辅助对话。

## 依赖宿主版本与权限

- 扩展 API 版本：`^1.5.0`（需要宿主提供 `sessions.listSelectionSideChats` 与 `workbench.openSelectionSideChat` 能力）
- 所需权限：`sessions.write`（包含读取辅助对话列表与跨会话切换父会话）

## 入口位置

- 左侧导航栏（`nav.primary`）：**辅助对话历史**
- 右侧新标签页 / 启动页（`sidePane.launcher`）：UI 插件分区 **辅助对话历史**

## 单元测试

```bash
node --test plugins/side-chat-history/test/extension.test.mjs
```
