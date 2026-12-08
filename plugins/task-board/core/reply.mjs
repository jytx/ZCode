// 子任务回复的解析与文本裁剪：MCP server 与扩展进程共用的纯函数。
//
// 从 model.mjs 拆出来是因为职责不同：model 管看板的数据形状，这里管「模型写出来的文本」——
// 子任务最后一条回复的小节切分，以及汇报前把长文本压成一句话。
//
// 设计依据见 discuss/task-board-plugin-design.md 5.4（回复格式）与第 6 节（上下文治理）。

/**
 * 把一段文本压成一行并截断，用于汇报里「结果一句话」。
 * 去掉代码块（汇报里放代码没有意义，还占主任务的上下文）、合并空白，超长时截断并加省略号。
 * @param {string} text 原文
 * @param {number} maxChars 最多保留的字符数
 * @returns {string}
 */
export function clipText(text, maxChars) {
  const flat = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, Math.max(0, maxChars - 1))}…`;
}

/** 小节标题的两种写法：Markdown 标题（`### 执行结果`）或加粗行（`**文档更新**`）。 */
const SECTION_HEADING =
  /^\s*(?:#{1,6}\s*|\*\*)(执行结果|结果|完成情况|文档更新|文档同步|文档变更|文档)\s*(?:\*\*)?\s*[:：]?\s*$/;

/** 归入「文档更新」的标题。 */
const DOCS_HEADINGS = /** @type {string[]} */ (["文档更新", "文档同步", "文档变更", "文档"]);

/**
 * 从子任务的最后一条回复里切出「执行结果」与「文档更新」两个小节（设计文档 5.4 规定的回复格式）。
 * 只认到「文档更新」小节才算报告了文档；整篇都没有小节标题时全文算执行结果。
 * @param {string} text 子任务的最后一条回复
 * @returns {{result: string, docsNote: string, docsReported: boolean}}
 */
export function parseFinalReply(text) {
  /** @type {"result"|"docs"|null} */
  let section = null;
  /** @type {string[]} */
  const result = [];
  /** @type {string[]} */
  const docs = [];
  let docsReported = false;
  for (const line of text.split("\n")) {
    const heading = SECTION_HEADING.exec(line);
    if (heading !== null) {
      const isDocs = DOCS_HEADINGS.includes(heading[1]);
      docsReported = docsReported || isDocs;
      section = isDocs ? "docs" : "result";
      continue;
    }
    // 标题之前的内容也算执行结果：回复可能直接写正文、只在末尾给出「### 文档更新」。
    if (section === "docs") docs.push(line);
    else result.push(line);
  }
  return {
    result: result.join("\n").trim(),
    docsNote: docs.join("\n").trim(),
    docsReported,
  };
}
