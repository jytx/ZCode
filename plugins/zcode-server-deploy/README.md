# zcode-server-deploy：远程 server 一键部署面板

ZCode UI 插件。把「CentOS 7（glibc 2.17）无法运行官方 Node 22」的部署流程产品化：面板填参数 → 一键下载校验 → scp 上传 → 远程换 node、重打包、安装、起 daemon → 校验 `ready`。

背景与脚本来历见设计文档 `discuss/zcode-server-deploy-plugin-design.md`；两个 bash 脚本来自会话 `session_8186cd04c512b7946eb3a60ed43ccbae` 的实测最终版。

## 功能

- 目标支持两种方式：**已保存的连接**（读 ZCode 桌面端 `setting.json` 的 `connectionProfiles`，SSH 类档案自动列入下拉）或**手动输入** IP / 端口 / 用户 / 私钥 / 密码；
- 手动输入支持**密码认证**：密码仅本次部署内存传递、不缓存、不写文件，经环境变量交 `sshpass -e`（已装时优先）或内置 `SSH_ASKPASS` 兜底（零依赖，OpenSSH 8.4+ 无需任何配置）；两者都不可用时面板提示；
- **代理开关 + 代理地址可编辑**（默认 `http://127.0.0.1:7890`，仅用于下载 CDN 与 Node 构建）；
- **版本号默认当前 ZCode 桌面端版本**（读 `/Applications/ZCode.app/Contents/Info.plist` 的 `CFBundleShortVersionString`），可修改；连接时桌面端会校验 server 版本一致；
- **Node 版本默认 22.16.0**（glibc-217 构建），可修改；须与 server 包内置版本一致，否则安装阶段校验失败；
- **下载/上传进度**：curl 与 scp 的进度帧实时刷新（同一行原地更新），完成后以 100% 帧留在日志；
- **缓存目录**：下载的 server 包与 node 包按版本保留在 `~/.zcode-deploy-cache/<版本>/`，「打开缓存目录」按钮直接用 Finder 打开；重装同版本不重复下载；
- 部署日志流式展示（800ms 轮询增量），可取消。

## 工程结构

```
plugins/zcode-server-deploy/
├── .zcode-plugin/plugin.json   # 安装清单：mcpServers.app + ui.surfaces 面板声明
├── package.json                # 仅声明 "type": "module"，零第三方依赖、无构建链
├── scripts/
│   ├── deploy-zcode-server.sh  # Mac 侧部署脚本（最终版增强：端口/私钥/SSH 选项）
│   └── zcode-server-install.sh # 服务器侧安装脚本（最终版原样）
├── server/
│   ├── index.mjs               # MCP server（stdio JSON-RPC）：资源 + 工具分发
│   ├── tools.mjs               # 四个工具的定义、参数校验与编排
│   ├── deploymentService.mjs   # 部署生命周期：spawn、日志缓冲、取消
│   ├── connections.mjs         # 只读 setting.json 的 SSH 连接档案
│   └── appVersion.mjs          # 读取桌面端版本号
└── ui/index.html               # 面板页面（原生 HTML/CSS/JS 单文件，全部内联）
```

## 工作原理

1. manifest 声明面板：`ui.surfaces[0] = { id: "deploy", server: "app", resourceUri: "ui://zcode-server-deploy/index.html" }`；
2. 宿主按 `mcpServers.app` 启动 `server/index.mjs`（Node ESM），面板经 `resources/read` 加载进沙箱；
3. 面板打开时调 `get_deploy_defaults`：返回默认版本号、默认 Node 版本、连接列表、默认代理、sshpass 可用性；
4. 点「开始部署」→ `start_deploy` 归一化参数后 spawn `scripts/deploy-zcode-server.sh <版本> <SSH目标> <代理> <端口> <私钥> <Node版本>`，stdout/stderr 按帧接入缓冲：curl/scp 的 `\r` 进度帧进独立槽位原地刷新，普通日志行照常追加；
5. 面板 800ms 轮询 `get_deploy_status`（带 `sinceSeq` 增量）直至 `running=false`；`cancel_deploy` 杀脚本进程组；「打开缓存目录」调 `open_cache_dir` 用系统文件管理器打开 `~/.zcode-deploy-cache/<版本>/`。

## 安装（本地开发）

沿用普通插件流程：注册一个本地 marketplace 来源，再安装启用。CLI 与桌面必须使用同一份数据配置（默认 `~/.zcode`）。

```sh
ZCODE_REPO=/path/to/ZCode          # 本仓库检出目录
PLUGIN_DIR="$ZCODE_REPO/plugins/zcode-server-deploy"

# 1. 准备本地 marketplace 目录（清单里用绝对路径直接指向插件目录，无需拷贝文件）
mkdir -p ~/.zcode-local-marketplace
cat > ~/.zcode-local-marketplace/marketplace.json <<JSON
{
  "name": "zcode-local-dev",
  "description": "本地开发插件源",
  "plugins": [
    { "name": "zcode-server-deploy", "source": { "source": "directory", "path": "$PLUGIN_DIR" } }
  ]
}
JSON

# 2. 注册来源并安装启用（首次需先在仓库根执行 pnpm bootstrap 产出 CLI 构建产物）
cd "$ZCODE_REPO"
node apps/zcode-cli/packages/cli/dist/zcode.cjs plugins marketplace add ~/.zcode-local-marketplace --scope user
node apps/zcode-cli/packages/cli/dist/zcode.cjs plugins install zcode-server-deploy@zcode-local-dev --scope user
node apps/zcode-cli/packages/cli/dist/zcode.cjs plugins enable zcode-server-deploy@zcode-local-dev --scope user
node apps/zcode-cli/packages/cli/dist/zcode.cjs plugins list --json   # 确认 installed + enabled
```

安装前可先做静态校验：`node apps/zcode-cli/packages/cli/dist/zcode.cjs plugins validate "$PLUGIN_DIR"`。

### 验收路径

桌面端打开本地工作区会话 → 侧栏「+」新标签页 → 「应用插件」分区点击「Server 部署」→ 面板显示连接下拉、默认版本号、代理开关 → 选连接或手输 IP/端口 → 开始部署 → 日志流式滚动 → 徽标变「部署成功」→ 桌面端远程连接面板「Install and connect」可连。

### 修改后的更新循环

本插件无构建链，改完源码后刷新来源并重装（同版本重装会重新复制目录），再重启桌面实例：

```sh
node apps/zcode-cli/packages/cli/dist/zcode.cjs plugins marketplace update zcode-local-dev
node apps/zcode-cli/packages/cli/dist/zcode.cjs plugins install zcode-server-deploy@zcode-local-dev --scope user
```

## 边界与已知限制

- 仅 SSH 连接可用于部署；WSL/Docker 档案不出现在下拉里；
- 已存连接的密码存在加密凭据里，插件不解读密——需要密码时用手动输入模式（有 sshpass 走 sshpass，没有则自动走内置 SSH_ASKPASS，均无需额外安装）；
- 取消只杀本地进程组；远程已进入的安装步骤不中断；
- 同一时刻仅允许一个部署任务；
- 部署日志仅存内存，重进面板从空开始（在跑任务的日志仍在，轮询自动恢复）；
- Node 版本填错时安装阶段会报「版本不一致」，需与 server 包内置版本一致；
- 服务器重启后 daemon 不自动拉起（CentOS 7 root 无 lingering），需手动 `~/.zcode/server/bin/zcode serve --daemon`；
- 升级只改版本号重跑；回滚用旧版本号重跑（缓存和服务器工作目录按版本保留）。
