// 构建面板页面：把页面脚本源文件内联进模板，产出 ui/index.html。
//
// 为什么需要这一步：宿主沙箱只服务一个 HTML 文件（packages/desktop/src/main/pluginSandbox/protocol.ts），
// 页面没法引同源脚本；而视图入口必须是插件根目录下的一个文件（宿主直接读它的内容）。
// 所以页面脚本以源文件形式维护（各自不超过 300 行），构建时内联成产物。
//
// 页面与扩展进程的更新时机不同（改插件前先读这段，见 README「更新与重新加载」）：
// - 页面（ui/index.html）：宿主每次打开视图都从磁盘重读，更新插件后重新打开视图就是新页面。
// - 扩展进程代码（extension/index.mjs 及它 import 的模块）：入口按文件 URL import，同一个进程里
//   只加载一次；重装写回同一路径时拿到的仍是内存里的旧模块。只有扩展声明变了（例如递增了版本号，
//   安装路径随之改变）或扩展进程重启（命令面板「重新加载扩展」、重启应用）才会加载新代码。
//
// 用法：node scripts/build-panel.mjs
// 产物：ui/index.html（清单里的视图入口指向它）。改完脚本要重新构建再更新插件。
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE = join(PLUGIN_ROOT, "ui", "panel.template.html");
const OUTPUT = join(PLUGIN_ROOT, "ui", "index.html");
/** 模板里的占位符。 */
const PLACEHOLDER = "<!--__PANEL_SCRIPTS__-->";

/**
 * 内联顺序即执行顺序：解析器先挂到 window.__md，core 再定义 window.__rt，view 最后用这两者。
 *
 * @type {ReadonlyArray<{file: string, globalName?: string}>}
 */
const SCRIPTS = [
  { file: "extension/markdown.mjs", globalName: "__md" },
  { file: "extension/panel-core.mjs" },
  { file: "extension/panel-view.mjs" },
];

/**
 * 内联一个脚本文件。脚本里出现 `</script>` 会提前结束 HTML 标签，
 * 所以把结束标签的斜杠转义——与宿主给 Gen UI 注入脚本的处理一致。
 * @param {string} source
 * @returns {string}
 */
function toScriptTag(source) {
  return `<script>\n${source.replace(/<\/script/giu, "<\\/script")}\n</script>`;
}

/**
 * 把没有依赖的 ESM 模块改成页面脚本：去掉顶层 export，把导出的名字挂到 window[globalName] 上。
 *
 * 页面脚本是经典脚本，不能出现 import / export。被内联的模块只有纯函数，不需要通用打包；
 * 写法超出「顶层 export function / const / let」时让构建失败，而不是悄悄内联出一份缺东西的代码。
 *
 * @param {string} source 模块源码
 * @param {string} globalName 挂到 window 上的名字
 * @returns {string}
 */
function toPageModule(source, globalName) {
  /** @type {string[]} */
  const names = [];
  const body = source.replace(
    /^export ((?:async )?function\*?|const|let)(\s+)(\w+)/gmu,
    (_match, kind, space, name) => {
      names.push(name);
      return `${kind}${space}${name}`;
    },
  );
  if (names.length === 0) {
    throw new Error("没有找到顶层的 export 声明");
  }
  if (/^\s*(?:import|export)\b/mu.test(body)) {
    throw new Error("只支持顶层的 export function / const / let，且不能有 import");
  }
  return `window.${globalName} = (() => {\n"use strict";\n${body}\nreturn { ${names.join(", ")} };\n})();`;
}

const template = await readFile(TEMPLATE, "utf8");
if (!template.includes(PLACEHOLDER)) {
  throw new Error(`模板缺少占位符 ${PLACEHOLDER}`);
}
const scripts = [];
for (const { file, globalName } of SCRIPTS) {
  const source = await readFile(join(PLUGIN_ROOT, file), "utf8");
  scripts.push(toScriptTag(globalName ? toPageModule(source, globalName) : source));
}
const html = template.replace(PLACEHOLDER, scripts.join("\n"));
await writeFile(OUTPUT, html, "utf8");
console.log(`已生成 ${OUTPUT}（${html.split("\n").length} 行，含 ${SCRIPTS.length} 个脚本）`);
