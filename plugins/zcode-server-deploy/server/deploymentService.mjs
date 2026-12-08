// 部署任务生命周期：以子进程驱动 deploy-zcode-server.sh，缓冲日志，支持取消。
//
// 约束：
//   - 同一时刻仅允许一个部署任务（重复 start 返回 busy）；
//   - 子进程 stdout/stderr 全部经管道捕获，绝不继承 MCP server 的 stdio
//     （stdout 只能输出 JSON-RPC 协议消息）；
//   - 子进程以独立进程组启动（detached），取消时整组发信号，
//     避免只杀 bash 而留下 ssh/curl 孤儿进程。
//
// 进度帧：curl --progress-bar 与 scp 的上传进度以 \r 刷新同一行（不进 lines 历史），
// 收进独立 progress 槽位按 key 覆盖；普通日志行照常追加。任务结束时 progress
// 定型为最后一行日志（下载/上传的 100% 帧留在日志里备查）。

import { spawn } from "node:child_process";

/** 默认本地代理出口（本机 v2rayN/xray 监听地址），面板可改。 */
export const DEFAULT_PROXY_URL = "http://127.0.0.1:7890";

/** 日志缓冲上限：超过后丢弃最旧的行，防止长时间挂跑的 ssh 会话撑爆内存。 */
const MAX_BUFFERED_LINES = 5000;

/** 单帧最大长度：超过视为异常输出，按普通日志处理（防止无换行的狂刷撑爆缓冲）。 */
const MAX_FRAME_CHARS = 200;

/** 进度帧特征：含百分比数值（curl " 45.0%  54MB"、scp "file 45% 54MB"）。 */
const PROGRESS_FRAME_PATTERN = /\b\d{1,3}(\.\d+)?%/;

/** 一条日志行。
 * @typedef {{ seq: number, stream: "out" | "err", text: string }} LogLine */

/** 当前进度帧（与日志行同构，独立槽位按新帧覆盖）。
 * @typedef {{ seq: number, stream: "out" | "err", text: string }} ProgressFrame */

/** start_deploy 的归一化入参。
 * @typedef {{ sshTarget: string, sshPort: number, identityFile: string | null,
 *   version: string, nodeVersion: string | null, proxyUrl: string | null,
 *   sshPassword: string | null }} DeployParams */

/** 模块级单例状态：MCP server 进程内唯一部署任务。 */
const deployment = {
  /** @type {import("node:child_process").ChildProcess | null} */
  child: null,
  running: false,
  /** @type {number | null} */
  exitCode: null,
  /** @type {string | null} */
  exitSignal: null,
  startedAt: 0,
  finishedAt: null,
  /** @type {LogLine[]} */
  lines: [],
  /** @type {ProgressFrame | null} */
  progress: null,
  nextSeq: 1,
};

/**
 * 分配下一个 seq（日志行与进度帧共用序列，面板按 sinceSeq 取两者增量）。
 * @returns {number} 序列号
 */
function nextSeq() {
  const seq = deployment.nextSeq;
  deployment.nextSeq += 1;
  return seq;
}

/**
 * 追加一行普通日志（超上限时从最旧行丢弃）。调用方保证串行（管道事件单线程触发）。
 * @param {"out" | "err"} stream 输出流
 * @param {string} text 行文本（不含换行）
 * @returns {void}
 */
function appendLine(stream, text) {
  if (deployment.lines.length >= MAX_BUFFERED_LINES) deployment.lines.shift();
  deployment.lines.push({ seq: nextSeq(), stream, text });
}

/**
 * 更新进度槽位（同槽位覆盖，只留最新帧；面板原地刷新，不追加历史）。
 * @param {"out" | "err"} stream 输出流
 * @param {string} text 进度帧文本
 * @returns {void}
 */
function updateProgress(stream, text) {
  deployment.progress = { seq: nextSeq(), stream, text };
}

/**
 * 把当前进度帧定型为日志行（任务结束或进度被日志打断时调用，保留最终帧备查）。
 * @returns {void}
 */
function flushProgressToLines() {
  if (deployment.progress === null) return;
  appendLine(deployment.progress.stream, deployment.progress.text);
  deployment.progress = null;
}

/**
 * 判断一帧输出是否为进度帧：短帧 + 含百分比 + 不是 [deploy]/[install] 日志。
 * @param {string} frame 单帧文本
 * @returns {boolean} 是进度帧返回 true
 */
function isProgressFrame(frame) {
  if (frame.length === 0 || frame.length > MAX_FRAME_CHARS) return false;
  if (frame.startsWith("[")) return false; // 脚本日志前缀，排除误判
  return PROGRESS_FRAME_PATTERN.test(frame);
}

/**
 * 把子进程的一路输出接入缓冲：按 \r / \n 分割帧（进度条用 \r 刷新同一行），
 * 跨 chunk 的不完整帧留在缓冲里等下一个 chunk。
 * @param {NodeJS.ReadableStream | null} stream 子进程 stdout 或 stderr
 * @param {"out" | "err"} tag 流标识
 * @returns {void}
 */
function pipeStreamFrames(stream, tag) {
  if (stream === null) return;
  let pending = "";
  stream.on("data", (/** @type {Buffer | string} */ chunk) => {
    pending += chunk.toString("utf8");
    // 最后一个分隔符之后的部分可能是不完整帧，留给下一个 chunk
    const boundary = Math.max(pending.lastIndexOf("\r"), pending.lastIndexOf("\n"));
    if (boundary < 0) return; // 一个完整分隔符都没有：继续等
    const complete = pending.slice(0, boundary + 1);
    pending = pending.slice(boundary + 1);
    for (const frame of complete.split(/[\r\n]+/)) {
      const text = frame.trim();
      if (text.length === 0) continue;
      if (isProgressFrame(text)) {
        updateProgress(tag, text);
      } else {
        flushProgressToLines();
        appendLine(tag, text);
      }
    }
  });
  stream.on("end", () => {
    const tail = pending.trim();
    if (tail.length > 0) appendLine(tag, tail);
    pending = "";
  });
}

/**
 * 启动部署任务。
 * @param {DeployParams} params 归一化参数
 * @param {string} deployScriptPath deploy-zcode-server.sh 绝对路径
 * @returns {{ ok: true } | { ok: false, error: string }} busy 时返回错误
 */
export function startDeployment(params, deployScriptPath) {
  if (deployment.running) return { ok: false, error: "已有部署任务在进行中，请先等待或取消" };
  const scriptArgs = [
    params.version,
    params.sshTarget,
    params.proxyUrl ?? "",
    String(params.sshPort),
    params.identityFile ?? "",
    params.nodeVersion ?? "",
  ];
  // 密码只经环境变量传给脚本（sshpass -e 读取），不进命令行参数（ps 可见）
  const env = { ...process.env };
  if (params.sshPassword !== null && params.sshPassword.length > 0) {
    env.ZCODE_DEPLOY_SSH_PASSWORD = params.sshPassword;
  } else {
    delete env.ZCODE_DEPLOY_SSH_PASSWORD;
  }
  // 独立进程组：取消时 kill(-pid) 能覆盖 bash 派生的 ssh/curl
  const child = spawn("bash", [deployScriptPath, ...scriptArgs], { detached: true, env });
  deployment.child = child;
  deployment.running = true;
  deployment.exitCode = null;
  deployment.exitSignal = null;
  deployment.startedAt = Date.now();
  deployment.finishedAt = null;
  deployment.lines = [];
  deployment.progress = null;
  deployment.nextSeq = 1;
  appendLine("out", `[deploy] 启动部署：版本 ${params.version}，目标 ${params.sshTarget}:${params.sshPort}` +
    (params.nodeVersion !== null ? `，Node ${params.nodeVersion}` : "") +
    (params.proxyUrl !== null ? `，代理 ${params.proxyUrl}` : "，直连") +
    (params.sshPassword !== null ? "，密码认证" : ""));
  pipeStreamFrames(child.stdout, "out");
  pipeStreamFrames(child.stderr, "err");
  child.on("error", (error) => {
    appendLine("err", `[deploy][错误] 无法启动部署脚本: ${error.message}`);
  });
  child.on("close", (code, signal) => {
    flushProgressToLines(); // 下载/上传的最后进度帧留在日志里
    deployment.running = false;
    deployment.exitCode = code;
    deployment.exitSignal = signal;
    deployment.finishedAt = Date.now();
    deployment.child = null;
    const tail = signal !== null ? `（信号 ${signal}）` : "";
    appendLine(code === 0 ? "out" : "err",
      code === 0 ? "[deploy] 部署流程结束，退出码 0" : `[deploy][错误] 部署失败，退出码 ${String(code)}${tail}`);
  });
  return { ok: true };
}

/**
 * 查询部署状态（增量日志 + 当前进度帧）。
 * @param {number} sinceSeq 已收到的最大 seq；返回严格大于它的行与进度帧
 * @returns {{ running: boolean, exitCode: number | null, exitSignal: string | null,
 *   startedAt: number, finishedAt: number | null, lines: LogLine[],
 *   progress: ProgressFrame | null }} 状态快照；
 *   exitSignal 非空表示进程被信号终止（取消时为 SIGTERM/SIGKILL）
 */
export function getDeploymentStatus(sinceSeq) {
  const from = Number.isFinite(sinceSeq) && sinceSeq > 0 ? Math.floor(sinceSeq) : 0;
  return {
    running: deployment.running,
    exitCode: deployment.exitCode,
    exitSignal: deployment.exitSignal,
    startedAt: deployment.startedAt,
    finishedAt: deployment.finishedAt,
    lines: deployment.lines.filter((line) => line.seq > from),
    progress: deployment.progress !== null && deployment.progress.seq > from ? deployment.progress : null,
  };
}

/**
 * 取消进行中的部署：先 TERM 整组，300ms 后仍存活则 KILL。
 * @returns {{ ok: true, cancelled: boolean }} cancelled 表示确实取消了在跑任务
 */
export function cancelDeployment() {
  if (!deployment.running || deployment.child === null || deployment.child.pid === undefined) {
    return { ok: true, cancelled: false };
  }
  const pid = deployment.child.pid;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    // 进程组已消失：按已结束处理，close 事件会收尾状态
    return { ok: true, cancelled: false };
  }
  const killTimer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // 已退出：无需补刀
    }
  }, 300);
  killTimer.unref(); // 不因定时器持有事件循环
  appendLine("out", "[deploy] 已请求取消部署（SIGTERM）");
  return { ok: true, cancelled: true };
}
