// MCP 工具编排：参数校验、部署启动、状态查询、取消、打开缓存目录。
// 面板专用（不暴露给模型，工具仅在 ui.surfaces 面板内通过 callServerTool 调用）。
//
// 工具：
//   get_deploy_defaults —— 面板初始化：默认版本号、默认 Node 版本、可选连接、默认代理、sshpass 可用性；
//   start_deploy        —— 启动部署（busy 拒绝）；
//   get_deploy_status   —— 轮询增量日志与当前进度帧；
//   cancel_deploy       —— 取消在跑任务；
//   open_cache_dir      —— 打开本地下载缓存目录（~/.zcode-deploy-cache/<版本>/）。
//
// schema 与参数读取辅助在 toolDefs.mjs；部署执行在 deploymentService.mjs。

import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findSshConnection, listSshConnections } from "./connections.mjs";
import { DEFAULT_PROXY_URL, cancelDeployment, getDeploymentStatus, startDeployment } from "./deploymentService.mjs";
import { readAppVersion, resolveDeployScriptPath } from "./appVersion.mjs";
import { TOOL_DEFS, readBoolean, readPort, readString } from "./toolDefs.mjs";

export { TOOL_DEFS };

/** 插件根目录（server/ 的上一级）。 */
const PLUGIN_ROOT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

/** 版本号宽松校验：至少 x.y[.z]，避免把明显非法的字符串发给 CDN。 */
const VERSION_PATTERN = /^\d+\.\d+(\.\d+)?(-\S+)?$/;

/** Node 版本号宽松校验（与部署脚本共用同一形态）。 */
const NODE_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/** 默认 Node 版本：与当前 server 包（3.16.x）内置版本一致，面板可改。 */
const DEFAULT_NODE_VERSION = "22.16.0";

/** 本地下载缓存根目录：与部署脚本的 CACHE_DIR 规则一致（~/.zcode-deploy-cache）。 */
const DEPLOY_CACHE_ROOT = join(homedir(), ".zcode-deploy-cache");

/**
 * 某版本的本地缓存目录（server 包与 node 包都在这里，重复部署不重复下载）。
 * @param {string} version ZCode 版本号
 * @returns {string} 缓存目录绝对路径
 */
export function resolveCacheDir(version) {
  return join(DEPLOY_CACHE_ROOT, version.trim());
}

/**
 * 检测 sshpass 是否可用（密码认证依赖它）。
 * @returns {Promise<boolean>} 可用返回 true
 */
function detectSshpass() {
  return new Promise((resolve) => {
    execFile("which", ["sshpass"], (error) => {
      resolve(error === null);
    });
  });
}

/**
 * 把面板入参归一化为部署脚本参数。
 * @param {Record<string, unknown>} params start_deploy 原始参数
 * @returns {Promise<{ ok: true, value: import("./deploymentService.mjs").DeployParams }
 *   | { ok: false, error: string }>} 归一化结果或校验错误
 */
async function normalizeDeployParams(params) {
  const target = params.target;
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    return { ok: false, error: "target 必须是对象" };
  }
  const targetRecord = /** @type {Record<string, unknown>} */ (target);
  const mode = readString(targetRecord, "mode");
  const version = (readString(params, "version") ?? "").trim();
  if (!VERSION_PATTERN.test(version)) {
    return { ok: false, error: `版本号格式不正确: ${version || "(空)"}，应形如 3.17.2` };
  }
  // Node 版本可缺省（脚本回退读 manifest）；显式传入时校验形态
  const rawNodeVersion = (readString(params, "nodeVersion") ?? "").trim();
  if (rawNodeVersion.length > 0 && !NODE_VERSION_PATTERN.test(rawNodeVersion)) {
    return { ok: false, error: `Node 版本格式不正确: ${rawNodeVersion}，应形如 22.16.0` };
  }
  const nodeVersion = rawNodeVersion.length > 0 ? rawNodeVersion : null;
  const useProxy = readBoolean(params, "useProxy");
  const proxyUrl = useProxy ? (readString(params, "proxyUrl") ?? "").trim() : null;
  if (useProxy && (proxyUrl === null || !/^https?:\/\//.test(proxyUrl))) {
    return { ok: false, error: "使用代理时proxyUrl必须是以http://或https://开头的地址" };
  }
  const password = readString(targetRecord, "password");
  const sshPassword = password !== null && password.length > 0 ? password : null;

  if (mode === "saved") {
    const profileId = readString(targetRecord, "profileId") ?? "";
    const connection = await findSshConnection(profileId);
    if (connection === null) return { ok: false, error: `连接档案不存在或已失效: ${profileId || "(空)"}` };
    // ssh config 别名已含端口/密钥/用户，优先整体复用；否则按显式字段拼 user@host
    const sshTarget = connection.sshConfigAlias ?? `${connection.username}@${connection.host}`;
    const identityFile = readString(targetRecord, "privateKeyPath") ?? connection.privateKeyPath;
    return {
      ok: true,
      value: {
        sshTarget,
        sshPort: connection.sshConfigAlias !== null ? 22 : connection.port,
        identityFile: connection.sshConfigAlias !== null ? null : identityFile,
        version,
        nodeVersion,
        proxyUrl,
        // 已存连接的密码存在加密凭据里，插件不解读密；仅允许手动密码覆盖
        sshPassword,
      },
    };
  }
  if (mode === "manual") {
    const host = (readString(targetRecord, "host") ?? "").trim();
    if (host.length === 0) return { ok: false, error: "手动输入模式下 host 不能为空" };
    const username = (readString(targetRecord, "username") ?? "").trim() || "root";
    const port = readPort(targetRecord, "port") ?? 22;
    return {
      ok: true,
      value: {
        sshTarget: `${username}@${host}`,
        sshPort: port,
        identityFile: readString(targetRecord, "privateKeyPath") ?? null,
        version,
        nodeVersion,
        proxyUrl,
        sshPassword,
      },
    };
  }
  return { ok: false, error: `target.mode 必须是 saved 或 manual，当前为 ${String(mode)}` };
}

/**
 * 执行一个工具，返回 MCP content 载荷。
 * @param {string} name 工具名
 * @param {Record<string, unknown>} params 工具参数
 * @returns {Promise<{ isError?: boolean, content: Array<{ type: "text", text: string }> }>} 工具结果
 */
export async function callTool(name, params) {
  switch (name) {
    case "get_deploy_defaults": {
      const [appVersion, connections, sshpassAvailable] = await Promise.all([
        readAppVersion(), listSshConnections(), detectSshpass(),
      ]);
      return jsonResult({
        appVersion: appVersion.version,
        appVersionSource: appVersion.source,
        defaultNodeVersion: DEFAULT_NODE_VERSION,
        defaultProxyUrl: DEFAULT_PROXY_URL,
        sshpassAvailable,
        connections,
      });
    }
    case "start_deploy": {
      const normalized = await normalizeDeployParams(params);
      if (!normalized.ok) return errorResult(normalized.error);
      const started = startDeployment(normalized.value, resolveDeployScriptPath(PLUGIN_ROOT_DIR));
      if (!started.ok) return errorResult(started.error);
      return jsonResult({ ok: true });
    }
    case "get_deploy_status": {
      const rawSince = params.sinceSeq;
      const sinceSeq = typeof rawSince === "number" && Number.isFinite(rawSince) ? rawSince : 0;
      return jsonResult(getDeploymentStatus(sinceSeq));
    }
    case "cancel_deploy": {
      return jsonResult(cancelDeployment());
    }
    case "open_cache_dir": {
      const version = (readString(params, "version") ?? "").trim();
      if (version.length === 0) return errorResult("版本号不能为空");
      return jsonResult(openCacheDir(version));
    }
    default:
      return errorResult(`未知工具: ${name}`);
  }
}

/**
 * 用系统文件管理器打开缓存目录（macOS open / Linux xdg-open / Windows explorer）。
 * @param {string} version ZCode 版本号
 * @returns {{ ok: boolean, path: string, error?: string }} 打开结果与目录路径
 */
function openCacheDir(version) {
  const cacheDir = resolveCacheDir(version);
  const platform = process.platform;
  const command = platform === "win32" ? "explorer" : platform === "darwin" ? "open" : "xdg-open";
  try {
    // detached + unref：不阻塞 MCP server，也不随 server 退出被带走
    spawn(command, [cacheDir], { detached: true, stdio: "ignore" }).unref();
    return { ok: true, path: cacheDir };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, path: cacheDir, error: message };
  }
}

/**
 * 构造成功工具结果（JSON 序列化进 text content）。
 * @param {unknown} payload 结果载荷
 * @returns {{ content: Array<{ type: "text", text: string }> }} MCP 工具结果
 */
function jsonResult(payload) {
  return { content: [{ type: "text", text: JSON.stringify(payload) }] };
}

/**
 * 构造失败工具结果（isError 语义，面板展示 message）。
 * @param {string} message 错误说明
 * @returns {{ isError: boolean, content: Array<{ type: "text", text: string }> }} MCP 工具结果
 */
function errorResult(message) {
  return { isError: true, content: [{ type: "text", text: message }] };
}
