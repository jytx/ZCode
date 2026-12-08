// 桌面端版本号读取：为部署表单提供默认版本号（连接时桌面端会校验 server 版本一致）。
//
// 来源优先级：
//   1. /Applications/ZCode.app/Contents/Info.plist 的 CFBundleShortVersionString
//      （ Electron 标准版本字段，正则抽取，无需解 app.asar ）；
//   2. 环境变量 ZCODE_VERSION（ CLI 子进程等注入场景 ）；
//   3. 都取不到返回 null，由面板留空让用户手填。

import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** macOS 桌面端安装位置（ Electron Builder 默认产物路径 ）。 */
const MACOS_APP_PLIST_PATH = "/Applications/ZCode.app/Contents/Info.plist";

/** Info.plist 中 CFBundleShortVersionString 的取值行（键名后紧跟一个 string 元素）。 */
const BUNDLE_SHORT_VERSION_PATTERN = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/;

/**
 * 从 Info.plist 文本中抽取 CFBundleShortVersionString。
 * @param {string} plistText plist XML 文本
 * @returns {string | null} 版本号；字段缺失返回 null
 */
export function parseBundleShortVersion(plistText) {
  const matched = BUNDLE_SHORT_VERSION_PATTERN.exec(plistText);
  return matched !== null ? matched[1].trim() : null;
}

/**
 * 读取当前桌面端版本号。
 * @returns {Promise<{ version: string | null, source: string }>} 版本号与来源标识；
 *   source 取 "app-plist" / "env" / "none"，面板据此提示用户确认
 */
export async function readAppVersion() {
  try {
    const plistText = await readFile(MACOS_APP_PLIST_PATH, "utf8");
    const version = parseBundleShortVersion(plistText);
    if (version !== null && version.length > 0) return { version, source: "app-plist" };
  } catch {
    // 非 macOS 或未安装到 /Applications：落到环境变量
  }
  const envVersion = process.env.ZCODE_VERSION?.trim();
  if (envVersion !== undefined && envVersion.length > 0) return { version: envVersion, source: "env" };
  return { version: null, source: "none" };
}

/**
 * 部署脚本在插件包内的绝对路径（server/ 的上一级即插件根）。
 * @param {string} pluginRootDir 插件根目录绝对路径
 * @returns {string} deploy-zcode-server.sh 路径
 */
export function resolveDeployScriptPath(pluginRootDir) {
  return join(pluginRootDir, "scripts", "deploy-zcode-server.sh");
}
