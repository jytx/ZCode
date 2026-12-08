# zcode-server-deploy 插件设计

## 背景

CentOS 7（glibc 2.17）无法运行 ZCode server 发布包内置的官方 Node 22（需 glibc 2.28）。
已有两段式部署脚本（会话 session_8186cd04c512b7946eb3a60ed43ccbae 产出，用户实测跑通）：

- Mac 侧 `deploy-zcode-server.sh`：下载 server 包 + glibc-217 Node 构建、sha256 校验、scp 上传、远程触发安装；
- 服务器侧 `zcode-server-install.sh`：换 node、重打包、`update --from-archive` 安装、起 daemon、校验 `ready`。

本插件把该流程产品化为 ZCode UI 插件（`ui.surfaces` 侧栏面板），免去记命令、找脚本。

## 目标

1. 完整复刻两脚本能力，面板一键部署；
2. 服务器地址支持「已保存的远程连接」选择或手动输入 IP/端口/用户；
3. 代理开关 + 代理地址可编辑；
4. 版本号默认当前 ZCode 桌面端版本，可修改。

## 结构

```
plugins/zcode-server-deploy/
├── .zcode-plugin/plugin.json   # manifest：mcpServers.app + ui.surfaces（availability: session）
├── package.json                # type: module，零依赖，无构建链
├── scripts/
│   ├── deploy-zcode-server.sh  # Mac 侧（在最终版基础上增强端口/私钥/SSH 选项）
│   └── zcode-server-install.sh # 服务器侧（最终版原样）
├── server/
│   ├── index.mjs               # MCP stdio JSON-RPC 骨架（复用 subtask-panel 模式）
│   ├── tools.mjs               # 工具定义与参数校验
│   ├── deploymentService.mjs   # 部署生命周期：spawn、日志缓冲、取消
│   ├── connections.mjs         # 读 setting.json 的 SSH 连接档案
│   └── appVersion.mjs          # 读取桌面端版本号
└── ui/index.html               # 面板（原生单文件，CSP 全内联）
```

## 与原脚本的差异

`deploy-zcode-server.sh` 保持最终版全部逻辑，仅做三处增强：

| 增强 | 原因 |
| --- | --- |
| 第 4 参 SSH 端口（默认 22），ssh 用 `-p`、scp 用 `-P` | 手动输入非 22 端口 |
| 第 5 参私钥路径（可选），ssh/scp 加 `-i` | 已存连接档案带 `privateKeyPath` 时直接复用 |
| ssh/scp 增加 `-o StrictHostKeyChecking=accept-new -o ConnectTimeout=15` | 面板无人值守，首次连接避免卡在主机密钥确认 |

其余（缓存目录 `~/.zcode-deploy-cache/<版本>/`、CDN descriptor 校验、manifest 抽取、
bsdtar 兼容、bash 3.2 兼容、日志前缀）完全保留。

## MCP 工具契约（仅页面可调，不暴露给模型）

| 工具 | 参数 | 返回 |
| --- | --- | --- |
| `get_deploy_defaults` | 无 | `{ appVersion, appVersionSource, defaultProxyUrl, connections: SshConnection[] }` |
| `start_deploy` | `{ target: { mode: "saved", profileId } \| { mode: "manual", host, port, username, privateKeyPath? }, version, useProxy, proxyUrl }` | `{ ok, deploymentId }`；已有部署在跑时返回 busy 错误 |
| `get_deploy_status` | `{ sinceSeq }` | `{ running, exitCode, lines: [{seq, stream, text}], startedAt, finishedAt }` |
| `cancel_deploy` | 无 | `{ ok }`，杀脚本进程组 |

面板启动时调 `get_deploy_defaults` 预填；点「开始部署」后 800ms 轮询 `get_deploy_status` 增量行直至 `running=false`。

## 数据来源（只读，插件不写 ZCode 数据）

- 连接档案：`{ZCODE_DESKTOP_HOME_DIR || HOME}/.zcode/v2/setting.json` 的 `connectionProfiles`（过滤 `lifecycleState !== "retired"`，仅 `target.kind === "ssh"`）join `sourceServers` 拿 `displayName / lastSeenVersion / installState`。路径规则与 `settingService.ts:236` + `resolveUserHomeDir()` 一致（setting.json 不受 `ZCODE_DATA_BASE_DIR` 影响）。
- 版本号：`/Applications/ZCode.app/Contents/Info.plist` 的 `CFBundleShortVersionString`（正则抽取，不解 asar）；取不到时由用户手填。
- 代理默认值 `http://127.0.0.1:7890`（本机 v2rayN 出口），开关默认开。

## 边界与已知限制

- 仅 SSH 连接可用于部署；WSL/Docker 档案不出现在下拉里。
- 密码认证的连接无法驱动（ssh 非交互）；请用密钥或 `~/.ssh/config` 别名（档案的 `sshConfigAlias` 优先作为 SSH 目标）。
- 取消只杀本地进程组；远程已进入的安装步骤不中断。
- 同一时刻仅允许一个部署任务。
- 部署日志仅存内存，重进面板从空开始（当前部署的日志仍在）。
- 服务器重启后 daemon 不自动拉起（CentOS 7 root 无 lingering），需手动 `~/.zcode/server/bin/zcode serve --daemon`。

## 安装与验收

沿用 subtask-panel 模式：本地 marketplace 目录指向 `plugins/zcode-server-deploy`，CLI 安装启用后重启桌面端。
验收：侧栏「+」新标签页 → 「应用插件」→「Server 部署」→ 面板显示连接下拉、默认版本号、代理开关 → 选连接 → 开始部署 → 日志流式滚动 → `status` 为 ready 后桌面端「Install and connect」可连。
