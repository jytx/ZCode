// 面板资源解析：ui/ 目录递归扫描 + 安全读取。
//
// 资源都是随包分发的静态 HTML；扫描而非硬编码清单，后续加文件无需改调用方。
// 路径安全：先剥离 URI 前缀，再用 join 归一化后校验仍位于 UI_DIR 内，拒绝目录穿越。

import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

/** MCP Apps 面板资源的标准 MIME 类型：宿主据此识别 HTML 是交互页面而非普通文档。 */
export const MCP_APP_HTML_MIME_TYPE = "text/html;profile=mcp-app";

/** 资源 URI 前缀：manifest 中 ui.surfaces[].resourceUri 使用同一前缀。 */
export const RESOURCE_URI_PREFIX = "ui://zcode-server-deploy/";

/**
 * 递归收集 dir 下全部 .html 文件的相对路径（POSIX 分隔符）。
 * @param {string} dir 要扫描的目录绝对路径
 * @returns {Promise<string[]>} 相对路径列表（含子目录），扫描失败时返回空数组（资源缺失会在
 *   resources/list 中体现为空清单，宿主侧报"面板资源不存在"，优于进程崩溃）。
 */
export async function collectHtmlRelativePaths(dir) {
  /** @type {string[]} */
  const found = [];
  /** @type {string[]} 待处理目录队列（初始只有根目录） */
  const queue = [dir];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined) continue; // 队列元素类型收窄（pop 可能返回 undefined）
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue; // 单个目录不可读时跳过，不影响其余资源
    }
    for (const entry of entries) {
      const entryPath = join(current, entry.name);
      if (entry.isDirectory()) queue.push(entryPath);
      else if (entry.isFile() && entry.name.endsWith(".html")) {
        found.push(relative(dir, entryPath).split(sep).join("/"));
      }
    }
  }
  return found.sort();
}

/**
 * 枚举全部面板资源描述符。
 * @param {string} uiDir 面板静态文件目录（插件根下的 ui/）
 * @returns {Promise<Array<{ uri: string, name: string, mimeType: string }>>} 资源描述符列表
 */
export async function listResources(uiDir) {
  const paths = await collectHtmlRelativePaths(uiDir);
  return paths.map((path) => ({
    uri: RESOURCE_URI_PREFIX + path,
    name: "zcode-server-deploy: " + path,
    mimeType: MCP_APP_HTML_MIME_TYPE,
  }));
}

/**
 * 读取一个 ui:// 资源并返回 resources/read 的 contents 载荷。
 * @param {string} uri 客户端请求的资源 URI
 * @param {string} uiDir 面板静态文件目录
 * @returns {Promise<{ contents: Array<{ uri: string; mimeType: string; text: string }> }>}
 * @throws {Error} URI 非法、越界或文件读取失败时抛出，由调用方映射为 JSON-RPC 错误
 */
export async function readResource(uri, uiDir) {
  if (!uri.startsWith(RESOURCE_URI_PREFIX)) {
    throw new Error(`Unsupported resource uri: ${uri}`);
  }
  const relativePath = uri.slice(RESOURCE_URI_PREFIX.length);
  if (relativePath.length === 0 || relativePath.includes("..")) {
    throw new Error(`Invalid resource uri: ${uri}`);
  }
  const filePath = join(uiDir, relativePath);
  if (!filePath.startsWith(uiDir + sep)) {
    throw new Error(`Resource escapes plugin ui dir: ${uri}`);
  }
  const text = await readFile(filePath, "utf8");
  return { contents: [{ uri, mimeType: MCP_APP_HTML_MIME_TYPE, text }] };
}
