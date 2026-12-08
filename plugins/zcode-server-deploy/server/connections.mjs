// 远程连接档案读取：从 ZCode 桌面端的 setting.json 提取可用的 SSH 连接。
//
// 只读，不写任何 ZCode 数据。路径规则与宿主 settingService 保持一致：
//   setting.json = {ZCODE_DESKTOP_HOME_DIR || HOME || homedir()}/.zcode/v2/setting.json
// 注意 setting.json 不受 ZCODE_DATA_BASE_DIR 影响（该变量只改数据目录，
// 不改 setting.json 位置，见 packages/services/src/paths.ts 的 copyDataDirectory 注释）。

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** SSH 目标字段（对应 shared 的 sshProfileTargetSchema）。
 * @typedef {{ kind: "ssh", host: string, port?: number, username: string,
 *   sshConfigAlias?: string, privateKeyPath?: string, passwordCredentialKey?: string }} SshTarget */

/** 连接档案（对应 shared 的 connectionProfileSchema，只取插件关心的字段）。
 * @typedef {{ profileId: string, displayName?: string, sourceServerId?: string,
 *   lastConnectedAt?: number, lifecycleState: string, target: SshTarget }} ConnectionProfile */

/** 设备记录（对应 shared 的 sourceServerRecordSchema，只取插件关心的字段）。
 * @typedef {{ sourceServerId: string, displayName?: string, hostname?: string,
 *   lastSeenVersion?: string, installState?: string }} SourceServerRecord */

/** 面板连接下拉使用的一条连接。
 * @typedef {{ profileId: string, displayName: string, host: string, port: number,
 *   username: string, privateKeyPath: string | null, sshConfigAlias: string | null,
 *   hasSavedPassword: boolean, installState: string | null, lastSeenVersion: string | null,
 *   lastConnectedAt: number | null }} SshConnection */

/**
 * 解析 setting.json 路径：与 settingService.resolveUserHomeDir() 同优先级
 * （ZCODE_DESKTOP_HOME_DIR → HOME → homedir()）。
 * @returns {string} setting.json 绝对路径
 */
export function resolveSettingsFilePath() {
  const home = process.env.ZCODE_DESKTOP_HOME_DIR?.trim()
    || process.env.HOME?.trim()
    || homedir();
  return join(home, ".zcode", "v2", "setting.json");
}

/**
 * 读取并规范化 SSH 连接列表：过滤 retired 与非 ssh 档案，
 * 与 sourceServers join 出展示名、安装态与远端版本。
 * @returns {Promise<SshConnection[]>} 连接列表；setting.json 缺失或损坏时返回空数组
 */
export async function listSshConnections() {
  /** @type {{ connectionProfiles?: ConnectionProfile[], sourceServers?: SourceServerRecord[] }} */
  let settings;
  try {
    settings = JSON.parse(await readFile(resolveSettingsFilePath(), "utf8"));
  } catch {
    return []; // 未安装过桌面端 / 文件损坏：没有可选择的连接，面板退回手动输入
  }
  const servers = Array.isArray(settings.sourceServers) ? settings.sourceServers : [];
  const profiles = Array.isArray(settings.connectionProfiles) ? settings.connectionProfiles : [];
  /** @type {SshConnection[]} */
  const connections = [];
  for (const profile of profiles) {
    if (profile.lifecycleState === "retired") continue;
    const target = profile.target;
    if (target === undefined || target.kind !== "ssh") continue; // WSL/Docker 档案不适用于 SSH 部署
    const server = servers.find((item) => item.sourceServerId === profile.sourceServerId);
    connections.push({
      profileId: profile.profileId,
      displayName: server?.displayName ?? profile.displayName ?? `${target.username}@${target.host}`,
      host: target.host,
      port: target.port ?? 22,
      username: target.username,
      privateKeyPath: target.privateKeyPath ?? null,
      sshConfigAlias: target.sshConfigAlias ?? null,
      hasSavedPassword: typeof target.passwordCredentialKey === "string",
      installState: server?.installState ?? null,
      lastSeenVersion: server?.lastSeenVersion ?? null,
      lastConnectedAt: profile.lastConnectedAt ?? null,
    });
  }
  return connections;
}

/**
 * 按 profileId 查一条连接档案（start_deploy 时二次校验，防止面板拿到过期 id）。
 * @param {string} profileId 档案 id
 * @returns {Promise<SshConnection | null>} 命中返回连接，否则 null
 */
export async function findSshConnection(profileId) {
  const connections = await listSshConnections();
  return connections.find((item) => item.profileId === profileId) ?? null;
}
