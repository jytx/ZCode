#!/bin/bash
#
# ZCode server 安装脚本（CentOS 7 / 服务器侧）
#
# 由 Mac 侧 deploy-zcode-server.sh 自动调用，也可在服务器上手动执行：
#   ./zcode-server-install.sh <server-tar.gz路径> <node-tar.xz路径>
#
# 职责：解压官方 server 发布包 → 用 glibc 2.17 兼容 Node 替换内置官方
# Node → 重新打包 → 安装到 ~/.zcode/server → 启动 daemon → 验证状态。
#
# 背景：官方 Node 22 二进制需要 glibc 2.28，CentOS 7（glibc 2.17）无法
# 运行；unofficial-builds 提供的 glibc-217 构建版本号与官方一致，可直接
# 原位替换。node-pty / koffi 原生模块在 CentOS 7 上加载失败时为优雅降级
# （交互式终端不可用），不影响 server 核心功能。
#
# 幂等说明：重复执行即重装；传入新版本包即升级。旧版本包保留在
# /root/zcode-deploy/<旧版本>/ 下，需要时可用旧包重跑本脚本回滚。

set -euo pipefail

SERVER_TARBALL="${1:-}"
NODE_TARBALL="${2:-}"

if [[ -z "$SERVER_TARBALL" || -z "$NODE_TARBALL" ]]; then
  echo "用法: $0 <server-tar.gz> <node-tar.xz>" >&2
  exit 1
fi
[[ -f "$SERVER_TARBALL" ]] || { echo "[错误] 文件不存在: $SERVER_TARBALL" >&2; exit 1; }
[[ -f "$NODE_TARBALL" ]] || { echo "[错误] 文件不存在: $NODE_TARBALL" >&2; exit 1; }

WORK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$WORK_DIR/server-src"
FIXED_TARBALL="$WORK_DIR/zcode-server-fixed.tar.gz"
SERVER_ROOT="$HOME/.zcode/server"

log() { echo "[install] $*"; }
die() { echo "[install][错误] $*" >&2; exit 1; }

# ===================== 主流程 =====================

# ---- 步骤 1：解压官方 server 发布包 ----
log "解压 server 发布包..."
rm -rf "$SRC_DIR"
mkdir -p "$SRC_DIR"
tar -xzf "$SERVER_TARBALL" -C "$SRC_DIR" --strip-components=1

# ---- 步骤 2：解压替代 Node 并校验版本一致性 ----
log "解压 glibc-217 Node 构建..."
NODE_EXTRACT_DIR="$WORK_DIR/node-extract"
rm -rf "$NODE_EXTRACT_DIR"
mkdir -p "$NODE_EXTRACT_DIR"
tar -xJf "$NODE_TARBALL" -C "$NODE_EXTRACT_DIR" --strip-components=1

EXPECTED_NODE_VERSION="$(python3 -c "import json; print(json.load(open('$SRC_DIR/manifest.json'))['nodeVersion'])")"
# 不接管道取 node --version：管道的退出码属于末端命令，node 执行失败会被
# 掩盖，导致报错信息从"无法运行"漂移成"版本不一致"
NODE_VERSION_OUTPUT="$("$NODE_EXTRACT_DIR/bin/node" --version 2>&1)" \
  || die "替代 Node 无法在当前系统执行（glibc 不兼容？），请换 musl 构建重试"
ACTUAL_NODE_VERSION="${NODE_VERSION_OUTPUT#v}"
[[ "$ACTUAL_NODE_VERSION" == "$EXPECTED_NODE_VERSION" ]] \
  || die "Node 版本不一致: 包要求 ${EXPECTED_NODE_VERSION}，替代构建为 ${ACTUAL_NODE_VERSION}"
log "Node 版本一致: $ACTUAL_NODE_VERSION"

# ---- 步骤 3：替换包内 Node 二进制 ----
log "替换 runtime/node..."
cp "$NODE_EXTRACT_DIR/bin/node" "$SRC_DIR/runtime/node"
chmod +x "$SRC_DIR/runtime/node"

# ---- 步骤 4：成败判据一 —— 替换后的 node 能运行 ----
log "验证替换后的 node 可运行..."
"$SRC_DIR/runtime/node" --version >/dev/null || die "替换后的 node 仍无法运行"
log "node 运行验证通过"

# ---- 步骤 5：重新打包 ----
# 保留官方包的顶层目录结构（zcode-server-linux-x64/），与官方包布局一致，
# 确保 update --from-archive 的解压逻辑按预期处理
log "重新打包 server 包..."
STAGE_DIR="$WORK_DIR/stage"
rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR"
cp -a "$SRC_DIR" "$STAGE_DIR/zcode-server-linux-x64"
tar -czf "$FIXED_TARBALL" -C "$STAGE_DIR" zcode-server-linux-x64

# ---- 步骤 6：安装到 server root ----
log "安装到 $SERVER_ROOT ..."
# ZCODE_SERVER_SKIP_SERVICE_REGISTRATION=1：跳过 systemd user service
# 注册（CentOS 7 上 root 的 user instance 默认不随 SSH 会话保留）
ZCODE_SERVER_SKIP_SERVICE_REGISTRATION=1 \
  "$SRC_DIR/runtime/node" "$SRC_DIR/runtime/server-cli.js" update \
  --from-archive "$FIXED_TARBALL" \
  --server-root "$SERVER_ROOT" --json --progress

# ---- 步骤 7：启动 daemon（先停旧实例，保证幂等）----
log "启动 daemon..."
"$SERVER_ROOT/bin/zcode" stop >/dev/null 2>&1 || true
"$SERVER_ROOT/bin/zcode" serve --daemon --json

# ---- 步骤 8：成败判据二 —— 状态为 ready ----
log "验证 server 状态..."
STATUS_JSON="$("$SERVER_ROOT/bin/zcode" status --json)"
echo "$STATUS_JSON"
STATE="$(echo "$STATUS_JSON" | python3 -c "import json,sys; print(json.load(sys.stdin).get('state',''))")"
[[ "$STATE" == "ready" ]] || die "server 状态异常: ${STATE}（期望 ready）"
log "安装完成，server 已就绪。桌面端重新「Install and connect」即可连接。"
