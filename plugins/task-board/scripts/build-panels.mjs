// 构建两个视图页面：把 ui/scripts/ 下的脚本源按顺序内联进模板，产出 ui/board.html 与 ui/settings.html。
//
// 为什么需要这一步（与 recent-tasks 的 build-panel.mjs 同理）：宿主沙箱只服务一个 HTML 文件
// （packages/desktop/src/main/pluginSandbox/protocol.ts），页面没法引同源脚本；而视图入口必须是插件根目录下的
// 一个文件，宿主每次打开视图时直接读它的内容（docs/plugins/extension-host.md §8）。所以页面脚本以源文件形式
// 维护（各自不超过 300 行，也能做 JSDoc 类型检查），构建时内联成产物。产物入库（设计文档 13.1）。
//
// 两个页面与各自的内联顺序是工程约定的一部分：脚本没有模块系统，后一段脚本用前一段挂到 window.__taskBoard 上的成员，
// 所以内联顺序就是加载顺序，不能调换。
// - 两个页面共用的六段：shared（类型、状态、文案）→ normalize（判形与查询）→ host（宿主桥、渲染工具、启动）→ render（渲染工具）→ snapshot（看板快照判形）→ projection（快照投影）；
// - 看板页 board：共用六段 → board-core（状态、轮询、动作）→ board-chrome（顶栏、筛选、添加表单）→ board-cards（卡片与展开区）→ board-view（列表装配与事件）；
// - 设置页 settings：共用六段 → settings-form（运行参数表单）→ settings-view（分类、brief 与整页）。
// 模板里用 <!--__PANEL_SCRIPTS__--> 标出内联位置，必须恰好出现一次。
//
// 某一页缺文件时打印「跳过」并继续处理另一页，脚本正常退出（骨架阶段靠它逐步补齐；文件齐全后构建真正生效）。
// 模板存在但占位符不对属于错误，直接失败。
//
// 用法：node scripts/build-panels.mjs（由 scripts/smoke-test.sh 调用）
// 改完 ui/scripts/ 下的脚本或模板要重新构建，页面改动才会生效。
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = join(PLUGIN_ROOT, "ui");
/** 页面脚本源目录：每个文件是视图页面的一个部分，构建时内联。 */
const SCRIPTS_DIR = join(UI_DIR, "scripts");
/** 模板里的内联位置标记。 */
const PLACEHOLDER = "<!--__PANEL_SCRIPTS__-->";

/**
 * 一个视图页面的构建描述。
 * @typedef {object} PanelSpec
 * @property {string} viewId 清单里声明的视图 id；模板是 ui/<viewId>.template.html，产物是 ui/<viewId>.html
 * @property {string} label 中文名，只用于日志
 * @property {string[]} scripts 要内联的脚本源文件名（ui/scripts/ 下），数组顺序即页面里的执行顺序
 */

/**
 * 两个页面共用的脚本，放在 ui/scripts/common/ 下（目录里再分一层，避免 ui/scripts/ 挤满 8 个文件）。
 * 按加载顺序排列：后一段经 window.__taskBoard 取用前一段挂出的成员——
 * shared 定义类型与共用状态，normalize 提供判形，host 读宿主桥与调工具，render 给渲染工具，
 * snapshot 判形 getBoard 的返回，projection 从快照算出筛选、计数、分组与可用操作。
 */
const COMMON_SCRIPTS = [
  "common/shared.mjs",
  "common/normalize.mjs",
  "common/host.mjs",
  "common/render.mjs",
  "common/snapshot.mjs",
  "common/projection.mjs",
];

/**
 * 两个视图页面。看板页分成 core、chrome、cards、view 四段：状态与动作、框架部分、卡片构建、列表装配与事件；
 * 设置页分成 form、view 两段：运行参数表单、分类与 brief。各自不超过 300 行。
 * @type {PanelSpec[]}
 */
const PANELS = [
  {
    viewId: "board",
    label: "看板",
    scripts: [
      ...COMMON_SCRIPTS,
      "board-core.mjs",
      "board-chrome.mjs",
      "board-cards.mjs",
      "board-view.mjs",
    ],
  },
  {
    viewId: "settings",
    label: "设置",
    scripts: [...COMMON_SCRIPTS, "settings-form.mjs", "settings-view.mjs"],
  },
];

/**
 * 读一个文本文件；文件（或所在目录）不存在时返回 null，交给调用方决定跳过。
 * 其他读失败（例如路径被目录占用）照常抛出：那是需要修的错误，不能当成「还没写」。
 * @param {string} filePath 绝对路径
 * @returns {Promise<string | null>}
 */
async function readTextIfExists(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * 把一段脚本源包成 <script> 标签。脚本里出现 </script> 会提前结束 HTML 标签，
 * 所以把结束标签的斜杠转义——与宿主给 Gen UI 注入脚本的处理一致。
 * @param {string} source 脚本源
 * @returns {string}
 */
function toScriptTag(source) {
  return `<script>\n${source.replace(/<\/script/giu, "<\\/script")}\n</script>`;
}

for (const panel of PANELS) {
  const templatePath = join(UI_DIR, `${panel.viewId}.template.html`);
  const template = await readTextIfExists(templatePath);
  /** @type {string[]} 没读到的文件（模板或脚本源） */
  const missing = template === null ? [templatePath] : [];
  /** @type {string[]} 按内联顺序读到的脚本源 */
  const sources = [];
  for (const name of panel.scripts) {
    const scriptPath = join(SCRIPTS_DIR, name);
    const source = await readTextIfExists(scriptPath);
    if (source === null) missing.push(scriptPath);
    else sources.push(source);
  }
  if (template === null || missing.length > 0) {
    console.log(
      `跳过  ${panel.label}页：尚不存在 ${missing.map((path) => relative(PLUGIN_ROOT, path)).join("、")}`,
    );
    continue;
  }

  // 占位符必须恰好一个：没有或写重了都是模板错误，照常构建会把标记原样留进产物。
  if (template.split(PLACEHOLDER).length !== 2) {
    throw new Error(`${relative(PLUGIN_ROOT, templatePath)} 里的 ${PLACEHOLDER} 必须恰好出现一次`);
  }
  // 读齐全部脚本源之后才拼页面：中途读失败不会留下写了一半的产物。
  const html = template.replace(PLACEHOLDER, sources.map(toScriptTag).join("\n"));
  const outputPath = join(UI_DIR, `${panel.viewId}.html`);
  await writeFile(outputPath, html, "utf8");
  console.log(
    `已生成 ${relative(PLUGIN_ROOT, outputPath)}（${html.split("\n").length} 行，内联 ${sources.length} 个脚本）`,
  );
}
