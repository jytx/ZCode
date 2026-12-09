// 行内 Markdown 解析（纯函数，无 IO、无副作用）。
//
// 只解析一行摘要里最常见的行内语法：粗体、斜体、删除线、行内代码与链接文字。
// 输出结构化片段而不是 HTML 字符串：页面用 DOM API 逐段建节点，因此没有 innerHTML 注入风险。
//
// 不解析块级语法（表格、列表、代码块）：摘要是一行，块级结构在预览里没有意义。
// 链接只保留可见文字、不给可点击目标：插件页面跑在沙箱里，链接的打开行为不由插件控制。
//
// 使用方是页面，不是扩展进程：scripts/build-panel.mjs 把本模块内联进 ui/index.html，挂在
// window.__md 上。原因是页面与扩展进程的更新时机不同——页面每次打开视图都从磁盘重读，
// 扩展进程的代码只在进程重启时更新；解析放在页面里，页面更新后立即生效，不依赖扩展进程
// 是否已重启。扩展进程只传 title / preview 原文（见 viewModel.mjs）。
// 因此本模块不能有 import，导出也只允许顶层的 export function / const / let，否则构建失败。

/**
 * @typedef {{kind: "text", text: string}
 *   | {kind: "strong", text: string}
 *   | {kind: "em", text: string}
 *   | {kind: "strike", text: string}
 *   | {kind: "code", text: string}
 *   | {kind: "link", text: string}} InlineSegment
 */

/**
 * 标记表：open 长的排前面，同一起点优先匹配更长的标记。
 * @type {ReadonlyArray<{close: string, kind: InlineSegment["kind"], open: string}>}
 */
const MARKERS = [
  { close: "**", kind: "strong", open: "**" },
  { close: "~~", kind: "strike", open: "~~" },
  { close: "*", kind: "em", open: "*" },
  { close: "_", kind: "em", open: "_" },
  { close: "`", kind: "code", open: "`" },
];

/**
 * 匹配链接片段：[文字](地址)。
 * @param {string} text
 * @param {number} start "[" 的下标
 * @returns {{label: string, next: number} | null}
 */
function matchLink(text, start) {
  const closeBracket = text.indexOf("](", start + 1);
  if (closeBracket < 0) return null;
  const closeParen = text.indexOf(")", closeBracket + 2);
  if (closeParen < 0) return null;
  const label = text.slice(start + 1, closeBracket);
  if (!label) return null;
  return { label, next: closeParen + 1 };
}

/**
 * 片段拼接成纯文本（搜索匹配与降级渲染都用它）。
 * @param {readonly InlineSegment[]} segments
 * @returns {string}
 */
export function segmentsToPlainText(segments) {
  return segments.map((segment) => segment.text).join("");
}

/**
 * 解析一行文本里的行内 Markdown。
 * @param {string} raw
 * @returns {InlineSegment[]}
 */
export function parseInlineMarkdown(raw) {
  const text = typeof raw === "string" ? raw : "";
  /** @type {InlineSegment[]} */
  const segments = [];
  let buffer = "";
  let index = 0;

  const flush = () => {
    if (!buffer) return;
    segments.push({ kind: "text", text: buffer });
    buffer = "";
  };

  while (index < text.length) {
    const char = text[index];

    if (char === "[") {
      const link = matchLink(text, index);
      if (link) {
        flush();
        segments.push({ kind: "link", text: link.label });
        index = link.next;
        continue;
      }
    }

    const marker = MARKERS.find((candidate) => text.startsWith(candidate.open, index));
    if (marker) {
      const closeIndex = text.indexOf(marker.close, index + marker.open.length);
      // 找不到闭合标记时按普通文本处理：摘要可能被截断在半截标记里。
      if (closeIndex >= 0) {
        const inner = text.slice(index + marker.open.length, closeIndex);
        flush();
        segments.push({
          kind: marker.kind,
          // 标记内部不再嵌套解析：摘要层级浅，一层就够，嵌套会让样式边界变得不可预测。
          text: marker.kind === "code" ? inner : segmentsToPlainText(parseInlineMarkdown(inner)),
        });
        index = closeIndex + marker.close.length;
        continue;
      }
    }

    buffer += char;
    index += 1;
  }

  flush();
  return segments;
}
