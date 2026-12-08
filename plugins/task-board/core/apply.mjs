// apply.mjs：inbox 记录 → 看板的入口（设计文档 13.3）。别的模块只从这里导入，不要直接导入 apply/ 下的文件。
//
// 契约里的函数按职责分在两个文件里实现（core/ 根目录的文件数已到上限 8 个，而合入规则与输入校验
// 放在一起会超过单文件 300 行）：
// - apply/validate.mjs：发布与修改输入的校验。会抛错，供 MCP server 在写入 inbox 之前调用；
// - apply/records.mjs：把一条记录合入看板。纯函数、不抛错，供扩展进程合入 inbox 时调用。
// 两处的规则是同一份：合入时也用 validate.mjs 再校验一遍，因为 inbox 文件本身不可信。

export { validateBriefInput, validateTaskInput, validateTaskPatch } from "./apply/validate.mjs";
export { applyInboxRecord } from "./apply/records.mjs";
