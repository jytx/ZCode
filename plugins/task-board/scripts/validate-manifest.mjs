// 用宿主的清单校验代码核对 task-board 的插件清单（docs/plugins/extension-host.md §5、§16.2、§17.7）。
//
// 宿主读清单时用的就是这几个函数：清单不合法时扩展显示「清单非法」、版本对不上显示「版本不兼容」，
// 两种情况扩展都不会激活。这里直接加载仓库里的同一份实现，避免在插件里另写一套校验规则。
// 逐项断言的依据是 discuss/task-board-plugin-design.md 13.7（清单要点）。
//
// 关于「跳过」：扩展入口、MCP 入口与两个视图页面在骨架阶段还没有写出来。它们不存在时，对应的存在性检查
// 记为「跳过」并单列统计，不让脚本失败；文件一旦出现，检查就真正生效。
//
// 依赖仓库的 tsx 与 @zcode/shared 源码，只能在仓库检出目录里运行（由 scripts/smoke-test.sh 调用）。
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXTENSION_API_VERSION,
  isExtensionEngineCompatible,
  validateExtensionManifest,
} from "../../../packages/shared/src/extension-host/manifest.ts";
import { parseManifestSlots } from "../../../packages/shared/src/extension-host/manifestSlots.ts";
import { EXTENSION_PROTOCOL_VERSIONS } from "../../../packages/shared/src/extension-host/grants.ts";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** 仓库根目录：跳过项里的路径相对它书写，与本插件其余脚本的输出一致。 */
const REPO_ROOT = resolve(PLUGIN_ROOT, "..", "..");

/**
 * 设计文档 §2 记录的本机客户端扩展 API 版本；清单的版本要求必须与它兼容，否则装上也不激活。
 * 这里的数值取自设计文档，没有从已安装客户端的安装包里单独核对；改引擎版本要求时请一并核对。
 */
const INSTALLED_HOST_API_VERSION = "1.4.0";

/** MCP server 名（设计文档 13.6：server 名 board）。 */
const MCP_SERVER_NAME = "board";

/** CLI 启动插件 MCP server 时把它换成插件根目录（apps/zcode-cli/packages/adapters/src/plugins/mcp.ts 的变量上下文）。 */
const PLUGIN_ROOT_VARIABLE = "${ZCODE_PLUGIN_ROOT}";

/**
 * 是否为普通对象（不是 null，也不是数组）。
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 路径上是否是一个文件（目录、不存在、无权限都算不是）。
 * @param {string} filePath 绝对路径
 * @returns {Promise<boolean>}
 */
async function isFile(filePath) {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

/**
 * 读清单，并确认顶层是 JSON 对象。各字段取出来都是 unknown：extension 交给宿主的 validateExtensionManifest 校验，
 * 后面的断言只用它通过后返回的结果；slots、mcpServers 在用到的地方各自判形。
 * @returns {Record<string, unknown>}
 */
function readManifest() {
  /** @type {unknown} */
  const parsed = JSON.parse(
    readFileSync(resolve(PLUGIN_ROOT, ".zcode-plugin/plugin.json"), "utf8"),
  );
  if (!isRecord(parsed)) throw new Error("plugin.json 的顶层必须是 JSON 对象");
  return parsed;
}

/**
 * 取 MCP 入口脚本的绝对路径。入口必须以 ${ZCODE_PLUGIN_ROOT} 开头，换算后仍在插件目录内（不许用 .. 跳出去）。
 * @param {unknown} mcpServers 清单的 mcpServers 原值
 * @returns {string | null} 形状不对或路径不在插件目录内时为 null
 */
function readMcpEntryScript(mcpServers) {
  /** @type {unknown} */
  const server = isRecord(mcpServers) ? mcpServers[MCP_SERVER_NAME] : undefined;
  /** @type {unknown} */
  const args = isRecord(server) ? server.args : undefined;
  /** @type {unknown} */
  const first = Array.isArray(args) ? args[0] : undefined;
  if (typeof first !== "string" || !first.startsWith(`${PLUGIN_ROOT_VARIABLE}/`)) return null;
  const scriptPath = resolve(first.replace(PLUGIN_ROOT_VARIABLE, PLUGIN_ROOT));
  return scriptPath.startsWith(PLUGIN_ROOT + sep) ? scriptPath : null;
}

const manifest = readManifest();
const validation = validateExtensionManifest(manifest.extension, EXTENSION_API_VERSION);
/** 宿主校验通过后的 extension 清单；没通过时为 null，依赖它的检查记失败而不是悄悄跳过。 */
const validated = validation.status === "ok" ? validation.manifest : null;

let failed = 0;
let total = 0;
/** 全部跳过项，统计时单列。 @type {string[]} */
const allSkipped = [];

/**
 * 跑一项检查：通过打印「通过」，抛错打印「失败」并计数，调用 skip 记一条跳过（不算失败）。
 * @param {string} name 检查名
 * @param {(skip: (entry: string) => void) => Promise<void>} run 检查体；skip 的入参是「哪个入口尚不存在」的说明
 */
const check = async (name, run) => {
  total += 1;
  /** @type {string[]} */
  const skipped = [];
  /** @param {string} entry */
  const skip = (entry) => skipped.push(entry);
  try {
    await run(skip);
    console.log(`通过  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`失败  ${name}\n${error instanceof Error ? error.stack : String(error)}`);
  }
  for (const entry of skipped) console.log(`      跳过  ${entry}`);
  allSkipped.push(...skipped);
};

/**
 * 取宿主校验通过后的 extension 清单。
 * @returns {NonNullable<typeof validated>}
 */
function requireValidated() {
  if (validated === null) throw new Error("extension 键没有通过宿主校验，无法继续核对它的内容");
  return validated;
}

await check("extension 键通过宿主的严格校验", async () => {
  assert.equal(validation.status, "ok", JSON.stringify(validation));
});

await check("引擎版本、入口与激活事件按设计文档 13.7 声明", async () => {
  const extension = requireValidated();
  // 引擎版本写 ^1.4.0：子会话的权限模式（createSession.mode）是扩展 API 1.4.0 才有的能力。
  assert.equal(extension.engines.zcode, "^1.4.0");
  assert.equal(extension.main, "./extension/index.mjs");
  // onAvailable：App 启动即常驻，定时扫描不依赖面板是否打开（设计文档第 2 节，宿主契约 §12.2）。
  assert.deepEqual(extension.activationEvents, ["onAvailable"]);
});

await check("版本要求与本机已安装的宿主兼容", async () => {
  const required = requireValidated().engines.zcode;
  assert.ok(
    isExtensionEngineCompatible(required, INSTALLED_HOST_API_VERSION),
    `${required} 与本机宿主的扩展 API ${INSTALLED_HOST_API_VERSION} 不兼容`,
  );
});

await check("申请的档位与协议版本是宿主认识的取值", async () => {
  const extension = requireValidated();
  assert.deepEqual(extension.grants, ["sessions.write", "notifications"]);
  assert.deepEqual(extension.protocols, { sessions: 1 });
  // 协议版本要与宿主一致：宿主认得的取值见 grants.ts 的 EXTENSION_PROTOCOL_VERSIONS，对不上报 incompatible。
  for (const [name, version] of Object.entries(extension.protocols)) {
    assert.equal(
      version,
      EXTENSION_PROTOCOL_VERSIONS[/** @type {keyof typeof EXTENSION_PROTOCOL_VERSIONS} */ (name)],
    );
  }
});

await check("两个视图：看板与设置，都是 App 作用域", async () => {
  const views = requireValidated().contributes?.views ?? [];
  assert.deepEqual(
    views.map((view) => ({ id: view.id, scope: view.scope ?? null })),
    [
      { id: "board", scope: "app" },
      { id: "settings", scope: "app" },
    ],
  );
});

await check("顶层 slots 恰为三个条目，全部可用且没有被忽略的插槽", async () => {
  const parsed = parseManifestSlots(manifest.slots);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.ignored, []);
  assert.deepEqual(
    parsed.items.map((item) => `${item.slot}:${item.target.kind}:${item.target.id}`),
    ["nav.primary:view:board", "sidePane.launcher:view:board", "sidePane.launcher:view:settings"],
  );
});

await check("入口与引用的视图都存在", async (skip) => {
  const extension = requireValidated();
  const declaredViews = new Set((extension.contributes?.views ?? []).map((view) => view.id));
  for (const item of parseManifestSlots(manifest.slots).items) {
    if (item.target.kind === "view") {
      assert.ok(declaredViews.has(item.target.id), `插槽条目引用了未声明的视图：${item.target.id}`);
    }
  }
  // 入口文件：扩展入口由扩展进程 import，MCP 入口由 CLI 用 node 启动，视图页面每次打开时由宿主读取。
  // 扩展入口与视图 id 的取值已在前面断言过，这里只查文件在不在；main 没写的情况由那项断言报失败。
  // 视图页面的路径按设计文档 13.1 的约定是 ui/<视图 id>.html（清单不记录页面路径，由扩展注册视图时给出）。
  /** @type {[string, string][]} 入口的说明与绝对路径 */
  const entries = [];
  if (extension.main !== undefined)
    entries.push([`扩展入口 ${extension.main}`, resolve(PLUGIN_ROOT, extension.main)]);
  const mcpEntry = readMcpEntryScript(manifest.mcpServers);
  if (mcpEntry !== null) entries.push([`MCP 入口 ${MCP_SERVER_NAME} 的脚本`, mcpEntry]);
  for (const viewId of declaredViews) {
    entries.push([`视图页面 ui/${viewId}.html`, resolve(PLUGIN_ROOT, "ui", `${viewId}.html`)]);
  }
  for (const [label, entryPath] of entries) {
    if (!(await isFile(entryPath))) skip(`${label}（${relative(REPO_ROOT, entryPath)}）尚不存在`);
  }
});

await check("mcpServers.board 与设计文档 13.7 一致，脚本位于插件目录内", async () => {
  assert.deepEqual(manifest.mcpServers, {
    [MCP_SERVER_NAME]: {
      type: "stdio",
      command: "node",
      args: [`${PLUGIN_ROOT_VARIABLE}/server/index.mjs`],
    },
  });
  assert.notEqual(readMcpEntryScript(manifest.mcpServers), null);
});

console.log(`\n共 ${total} 项，${total - failed} 项通过，${failed} 项失败`);
if (allSkipped.length > 0) {
  console.log(`跳过 ${allSkipped.length} 处（入口文件尚不存在，不计失败；文件出现后检查生效）：`);
  for (const entry of allSkipped) console.log(`  - ${entry}`);
}
process.exitCode = failed === 0 ? 0 : 1;
