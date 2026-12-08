// 把 <style> 块里被 oxfmt 展开的 CSS 压回「一行一规则」的紧凑风格。
//
// 为什么需要：oxfmt 会把每条声明拆成单独一行，两个页面模板因此从 123 / 149 行涨到 438 / 413 行，
// 越过 300 行硬上限。而模板不能拆文件——宿主沙箱只服务一个 HTML 文件，CSS 必须内联
// （plugins/recent-tasks/ui/panel.template.html 与 plugins/subtask-panel/ui/index.html 都是这个紧凑风格）。
//
// 只压平级 CSS：规则内多行声明合成一行，注释原样保留。嵌套规则（@media 里再有规则）不适用，
// 所以脚本遇到嵌套会直接报错退出，不猜。
//
// 校验：压缩前后的 CSS 去掉全部空白后必须完全一致，否则退出码非 0——证明这只是排版变化。
import { readFile, writeFile } from "node:fs/promises";

/** @typedef {string} Path */

/**
 * 压缩一个 <style> 块。
 *
 * 规则：块级注释原样保留（跨行的合成一行）；其余声明行压到上一条声明后面，用分号加空格分隔；
 * 选择器行与右花括号各自成行。不支持的嵌套规则直接报错，不猜。
 * @param {string} style 块内文本（不含 <style> 与 </style>）
 * @returns {string} 压缩后的文本
 */
function compactCss(style) {
  const lines = style.split("\n");
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  let comment = [];
  let depth = 0;
  /** 把攒着的注释行合成一条写出去。 */
  const flushComment = () => {
    if (comment.length === 0) return;
    out.push(comment.join(" ").replace(/\s+/gu, " "));
    comment = [];
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line === "") continue;
    // 注释段：从 /* 开始，到出现 */ 的那一行为止，原样收起。
    if (comment.length > 0 || line.startsWith("/*")) {
      comment.push(line);
      if (line.includes("*/")) flushComment();
      continue;
    }
    if (line.endsWith("{")) {
      depth += 1;
      if (depth > 1) throw new Error("不支持的嵌套规则（@media 等）：请手工处理");
      out.push(line);
      continue;
    }
    if (line === "}") {
      depth -= 1;
      if (depth !== 0) throw new Error("CSS 块结构不完整");
      out.push("}");
      continue;
    }
    // 选择器续行：oxfmt 会把 ".a,\n.b,\n.c {" 拆成三行。续行以逗号结尾，且下一行不是声明
    // （声明一定是 "名字: 值" 的形状），所以按「以逗号结尾」认它，直接拼到上一条后面。
    const last = out.length - 1;
    const previous = out[last];
    const isSelectorTail = line.endsWith(",");
    // 能往上拼的条件：上一条既不是块开始（选择器行，它后面要新起声明）、也不是块结束。
    // 注意不排斥「上一条以分号结尾」——那正说明上一条是声明，这条要接在它后面。
    const canAppend =
      last >= 0 &&
      previous !== undefined &&
      !previous.endsWith("{") &&
      !previous.endsWith("}") &&
      !previous.startsWith("/*");
    if (isSelectorTail && canAppend) {
      out[last] = `${previous} ${line}`;
      continue;
    }
    if (canAppend) {
      // oxfmt 展开后每条声明自带分号，所以只在缺分号时才补；否则会出现 ";;"。
      out[last] = previous.endsWith(";") ? `${previous} ${line}` : `${previous}; ${line}`;
    } else {
      out.push(line);
    }
  }
  flushComment();
  if (depth !== 0) throw new Error("CSS 块没有闭合");
  return out.join("\n");
}

/** 去掉全部空白，用来比对压缩前后的语义是否一致。 */
function normalize(/** @type {string} */ text) {
  return text.replace(/\s+/gu, "");
}

/**
 * 处理一个模板文件。
 * @param {Path} file 模板路径
 * @returns {Promise<{before: number, after: number}>} 压缩前后的行数
 */
async function compactTemplate(file) {
  const original = await readFile(file, "utf8");
  const start = original.indexOf("<style>");
  const end = original.indexOf("</style>");
  if (start < 0 || end < 0 || end < start) throw new Error(`${file} 里找不到完整的 <style> 块`);
  const before = original.slice(start + "<style>".length, end);
  const after = compactCss(before);
  if (normalize(before) !== normalize(after)) {
    throw new Error(`${file} 压缩后语义变了，已放弃写入`);
  }
  const next = `${original.slice(0, start + "<style>".length)}\n${after}\n${original.slice(end)}`;
  await writeFile(file, next, "utf8");
  return { before: original.split("\n").length, after: next.split("\n").length };
}

for (const file of process.argv.slice(2)) {
  const { before, after } = await compactTemplate(file);
  console.log(`${file}: ${before} 行 → ${after} 行`);
}
