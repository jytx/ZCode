#!/bin/bash
#
# ZCode 远程接入 server 一键部署脚本（Mac 侧）
#
# 背景：CentOS 7（glibc 2.17）无法运行 ZCode server 发布包内置的官方
# Node 22（需要 glibc 2.28）。本脚本自动完成：下载对应版本的 server
# 发布包与 glibc 2.17 兼容的 Node 构建、校验完整性、传输到目标服务器，
# 并调用服务器侧安装脚本完成"换 node + 重打包 + 安装 + 启动"全流程。
#
# 用法：
#   ./deploy-zcode-server.sh <版本号> <SSH目标> [代理地址] [SSH端口] [私钥路径] [Node版本]
#
# 示例：
#   ./deploy-zcode-server.sh 3.16.3 203.0.113.10
#   ./deploy-zcode-server.sh 3.16.3 203.0.113.10 http://127.0.0.1:7890
#   ./deploy-zcode-server.sh 3.16.3 root@203.0.113.10 http://127.0.0.1:7890 22 ~/.ssh/id_rsa 22.16.0
#
# 说明：
#   - 版本号需与桌面端 ZCode 版本一致（连接时桌面端会校验 server 版本）
#   - SSH 目标使用 ~/.ssh/config 中已配置的 Host（IP 或别名均可）；
#     需要指定用户时用 user@host 形式，端口与私钥用后两个位置参数
#   - Node 版本可省略：省略时读取 server 包 manifest 的 nodeVersion 自动匹配；
#     显式传入时按传入值下载，安装阶段仍会与 manifest 校验一致性
#   - 密码认证：设环境变量 ZCODE_DEPLOY_SSH_PASSWORD 即可（插件手动输入模式）。
#     已装 sshpass 走 sshpass -e；未装则用内置 SSH_ASKPASS 兜底，均无需额外配置。
#     密码只经环境变量传递，不落命令行参数，避免 ps 泄露
#   - 代理地址为可选项，不传则直连；海外数据源建议挂代理
#   - 下载的文件缓存在 ~/.zcode-deploy-cache/<版本号>/，重复部署同版本不重复下载
#
# 本脚本由 zcode-server-deploy 插件的 MCP 服务以非交互方式调用：
# ssh/scp 统一带 StrictHostKeyChecking=accept-new 与连接超时，
# 避免首次连接新主机时卡在主机密钥确认交互。

set -euo pipefail

# ===================== 参数解析 =====================

VERSION="${1:-}"
SSH_TARGET="${2:-}"
PROXY="${3:-}"
SSH_PORT="${4:-22}"
IDENTITY_FILE="${5:-}"
NODE_VERSION_INPUT="${6:-}"

if [[ -z "$VERSION" || -z "$SSH_TARGET" ]]; then
  echo "用法: $0 <版本号> <SSH目标> [代理地址] [SSH端口] [私钥路径] [Node版本]" >&2
  echo "示例: $0 3.16.3 203.0.113.10 http://127.0.0.1:7890 22 ~/.ssh/id_rsa 22.16.0" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CACHE_DIR="$HOME/.zcode-deploy-cache/$VERSION"
REMOTE_BASE_DIR="/root/zcode-deploy/$VERSION"

CDN_BASE="https://cdn-zcode.z.ai/zcode/electron/releases"
UNOFFICIAL_NODE_BASE="https://unofficial-builds.nodejs.org/download/release"
# unofficial-builds 为 glibc 2.17 系统提供的构建变体后缀
NODE_GLIBC_VARIANT="glibc-217"

# ===================== 工具函数 =====================

log() { echo "[deploy] $*"; }
die() { echo "[deploy][错误] $*" >&2; exit 1; }

# 统一网络下载：失败重试 + 超时控制（代理走环境变量）。
# --progress-bar：进度走 stderr 且以 \r 刷新同一行，宿主按帧解析实时展示。
fetch() {
  local url="$1" output="$2"
  curl -fL --retry 3 --connect-timeout 15 --max-time 600 --progress-bar -o "$output" "$url"
}

# 可选代理：传入则导出 curl 使用的环境变量（避免 bash 3.2 空数组展开问题）。
# 必须留在 log() 定义之后：函数定义是顺序执行的，提前调用会落到 macOS 系统的
# /usr/bin/log，报 "Unknown subcommand" 并因 set -e 中断脚本。
if [[ -n "$PROXY" ]]; then
  export https_proxy="$PROXY" http_proxy="$PROXY"
  log "使用代理: $PROXY"
fi

# ssh / scp 命令构造：数组承载可选参数，规避 bash 3.2 空数组展开问题；
# accept-new 对首次连接的新主机密钥自动接受，已知主机指纹变更仍会拒绝。
SSH_BASE=(ssh -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -p "$SSH_PORT")
# scp 不加 -q：上传进度（stderr，\r 帧）由宿主机解析展示
SCP_BASE=(scp -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -P "$SSH_PORT")
if [[ -n "$IDENTITY_FILE" ]]; then
  SSH_BASE+=(-i "$IDENTITY_FILE")
  SCP_BASE+=(-i "$IDENTITY_FILE")
  log "使用私钥: $IDENTITY_FILE"
fi
# 密码认证：密码只经环境变量 ZCODE_DEPLOY_SSH_PASSWORD 传递，不进命令行参数（ps 可见），
# 也不写任何文件。两条驱动路径，按可用性二选一：
#   1. sshpass -e（已安装时优先，最稳）；
#   2. 内置 SSH_ASKPASS 兜底（零依赖）：生成一个从环境变量读密码的 askpass 脚本，
#      export SSH_ASKPASS + SSH_ASKPASS_REQUIRE=force，ssh/scp 会自动调它喂密码。
#      OpenSSH 8.4+ 的 force 模式不需要 DISPLAY；旧版本在无 TTY 时同样触发。
#      脚本内容不含密码，退出时经 trap 删除。
if [[ -n "${ZCODE_DEPLOY_SSH_PASSWORD:-}" ]]; then
  if command -v sshpass >/dev/null 2>&1; then
    SSH_BASE=(sshpass -e "${SSH_BASE[@]}")
    SCP_BASE=(sshpass -e "${SCP_BASE[@]}")
    log "使用密码认证（sshpass）"
  else
    # 注意时机：本段先于主流程的 mkdir -p "$CACHE_DIR" 执行，缓存目录可能不存在，
    # 用 mktemp 生成唯一路径，不依赖任何目录预先存在
    ASKPASS_SCRIPT="$(mktemp "${TMPDIR:-/tmp}/zcode-askpass.XXXXXX")"
    printf '#!/bin/sh\nprintf "%%s\\n" "$ZCODE_DEPLOY_SSH_PASSWORD"\n' > "$ASKPASS_SCRIPT"
    chmod +x "$ASKPASS_SCRIPT"
    export SSH_ASKPASS="$ASKPASS_SCRIPT"
    export SSH_ASKPASS_REQUIRE="force"
    trap 'rm -f "$ASKPASS_SCRIPT"' EXIT
    log "使用密码认证（内置 SSH_ASKPASS，无需 sshpass）"
  fi
else
  log "未设置密码，按密钥/agent 认证尝试"
fi
log "SSH 目标: $SSH_TARGET (端口 $SSH_PORT)"

# 从 server 发布包的 manifest.json 读取内置 Node 版本号（如 22.16.0）
read_manifest_node_version() {
  local manifest_path="$1"
  python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['nodeVersion'])" "$manifest_path"
}

# 从 release descriptor 读取 linux-x64 包的 sha256
read_descriptor_sha256() {
  local descriptor_path="$1"
  python3 -c "
import json, sys
d = json.load(open(sys.argv[1]))
archive = next(a for a in d['archives'] if a['target'] == 'linux-x64')
print(archive['sha256'])
" "$descriptor_path"
}

# 校验文件 sha256，不符立即终止
verify_sha256() {
  local file="$1" expected="$2"
  local actual
  actual="$(shasum -a 256 "$file" | awk '{print $1}')"
  [[ "$actual" == "$expected" ]] || die "sha256 校验失败: $file 期望 $expected 实际 $actual"
  log "sha256 校验通过: $(basename "$file")"
}

# ===================== 主流程 =====================

mkdir -p "$CACHE_DIR"

# ---- 步骤 1：获取 release descriptor，确定 server 包的 sha256 ----
log "获取 $VERSION 的 release descriptor..."
DESCRIPTOR="$CACHE_DIR/source-server-release.json"
fetch "$CDN_BASE/$VERSION/source-server-release.json" "$DESCRIPTOR"
SERVER_SHA256="$(read_descriptor_sha256 "$DESCRIPTOR")"
[[ -n "$SERVER_SHA256" ]] || die "descriptor 中未找到 linux-x64 条目，请确认版本号 $VERSION 是否有效"

# ---- 步骤 2：下载 server 发布包（带缓存）----
SERVER_TARBALL="$CACHE_DIR/zcode-server-linux-x64.tar.gz"
if [[ ! -f "$SERVER_TARBALL" ]]; then
  log "下载 zcode-server-linux-x64.tar.gz ($VERSION)..."
  fetch "$CDN_BASE/$VERSION/zcode-server-linux-x64.tar.gz" "$SERVER_TARBALL"
else
  log "使用缓存的 server 包: $SERVER_TARBALL"
fi
verify_sha256 "$SERVER_TARBALL" "$SERVER_SHA256"

# ---- 步骤 3：确定 Node 版本，下载对应的 glibc-217 构建 ----
# 优先级：显式传入的第 6 参 > server 包 manifest 的 nodeVersion。
# 注意：macOS 的 tar 是 bsdtar，不支持 GNU 的 --wildcards，这里先列出
# manifest 成员名再按名抽取，两种 tar 实现都兼容
MANIFEST_EXTRACT_DIR="$CACHE_DIR/manifest-extract"
rm -rf "$MANIFEST_EXTRACT_DIR"
mkdir -p "$MANIFEST_EXTRACT_DIR"
MANIFEST_MEMBER="$(tar -tzf "$SERVER_TARBALL" | grep -m1 'manifest\.json$')"
[[ -n "$MANIFEST_MEMBER" ]] || die "server 包中未找到 manifest.json"
tar -xzf "$SERVER_TARBALL" -C "$MANIFEST_EXTRACT_DIR" "$MANIFEST_MEMBER"
MANIFEST_TMP="$MANIFEST_EXTRACT_DIR/$MANIFEST_MEMBER"
MANIFEST_NODE_VERSION="$(read_manifest_node_version "$MANIFEST_TMP")"
NODE_VERSION="${NODE_VERSION_INPUT:-$MANIFEST_NODE_VERSION}"
if [[ -n "$NODE_VERSION_INPUT" ]]; then
  log "Node 版本（手动指定）: $NODE_VERSION"
else
  log "Node 版本（server 包 manifest）: $NODE_VERSION"
fi
if [[ -n "$NODE_VERSION_INPUT" && "$NODE_VERSION_INPUT" != "$MANIFEST_NODE_VERSION" ]]; then
  log "[警告] 指定 Node 版本 $NODE_VERSION_INPUT 与 server 包内置 $MANIFEST_NODE_VERSION 不一致，安装阶段会校验失败"
fi

NODE_TARBALL="$CACHE_DIR/node-v${NODE_VERSION}-linux-x64-${NODE_GLIBC_VARIANT}.tar.xz"
if [[ ! -f "$NODE_TARBALL" ]]; then
  log "下载 node-v${NODE_VERSION}-linux-x64-${NODE_GLIBC_VARIANT}.tar.xz..."
  fetch "$UNOFFICIAL_NODE_BASE/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64-${NODE_GLIBC_VARIANT}.tar.xz" "$NODE_TARBALL" \
    || die "unofficial-builds 上没有 v${NODE_VERSION} 的 ${NODE_GLIBC_VARIANT} 构建，请检查该版本是否提供"
else
  log "使用缓存的 node 包: $NODE_TARBALL"
fi
NODE_SHASUMS="$CACHE_DIR/node-SHASUMS256.txt"
fetch "$UNOFFICIAL_NODE_BASE/v${NODE_VERSION}/SHASUMS256.txt" "$NODE_SHASUMS"
NODE_SHA256="$(grep "node-v${NODE_VERSION}-linux-x64-${NODE_GLIBC_VARIANT}.tar.xz" "$NODE_SHASUMS" | awk '{print $1}')"
verify_sha256 "$NODE_TARBALL" "$NODE_SHA256"

# ---- 步骤 4：传输到服务器 ----
log "创建远程目录 $SSH_TARGET:$REMOTE_BASE_DIR ..."
"${SSH_BASE[@]}" "$SSH_TARGET" "mkdir -p $REMOTE_BASE_DIR"
log "上传安装包（约 120MB，视带宽耐心等待）..."
"${SCP_BASE[@]}" "$SERVER_TARBALL" "$NODE_TARBALL" "$SSH_TARGET:$REMOTE_BASE_DIR/"
"${SCP_BASE[@]}" "$SCRIPT_DIR/zcode-server-install.sh" "$SSH_TARGET:$REMOTE_BASE_DIR/"

# ---- 步骤 5：远程执行安装 ----
log "远程执行安装..."
"${SSH_BASE[@]}" "$SSH_TARGET" "chmod +x $REMOTE_BASE_DIR/zcode-server-install.sh && $REMOTE_BASE_DIR/zcode-server-install.sh $REMOTE_BASE_DIR/$(basename "$SERVER_TARBALL") $REMOTE_BASE_DIR/$(basename "$NODE_TARBALL")"

log "部署完成。桌面端重新「Install and connect」即可连接 ${SSH_TARGET}。"
