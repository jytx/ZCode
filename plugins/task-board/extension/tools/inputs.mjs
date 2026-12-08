// 视图工具的入参判形。
//
// 宿主的视图工具不替插件校验入参（extension-host.md §8：「宿主原样放进 tools/list，不替插件校验入参」），
// 所以每个工具自己读入参、自己给出中文错误说明。页面把工具抛出的说明原样显示给用户
// （ui/scripts/common/host.mjs 的 expectOk），所以说明要写清是哪个字段、收到了什么。
//
// 读法统一成几类：必填的非空字符串、可选的字符串（可以为空串，那是「清空」的意思）、
// 必填的非空字符串数组。判形用 core/normalize.mjs 的那几个小工具，与读盘时的判形是同一套规则。
//
// 业务规则（分类是否存在、任务处在什么状态能不能改）不在这里判：那些要看看板当前的状态，
// 由各工具在自己的流程里判断。

import { describeValue, isRecord } from "../../core/normalize.mjs";

/**
 * 读入参：不是对象时当成空对象（调用方随后会因缺字段给出说明）。
 * @param {unknown} raw 工具收到的入参原值
 * @returns {Record<string, unknown>}
 */
export function asRecord(raw) {
  return isRecord(raw) ? raw : {};
}

/**
 * 读一个必填的非空字符串入参。空串与缺字段都算不合法。
 * @param {Record<string, unknown>} input
 * @param {string} key 字段名
 * @param {string} label 字段的中文名，写进错误说明
 * @returns {string}
 * @throws {Error} 中文说明
 */
export function requireString(input, key, label) {
  const value = input[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label}（${key}）必须是非空字符串，收到的是 ${describeValue(value)}`);
  }
  return value.trim();
}

/**
 * 读一个可选的字符串入参：没给是 null；给了必须是字符串，空串合法（表示清空这个字段）。
 * @param {Record<string, unknown>} input
 * @param {string} key 字段名
 * @param {string} label 字段的中文名，写进错误说明
 * @returns {string | null}
 * @throws {Error} 中文说明
 */
export function optionalString(input, key, label) {
  const value = input[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new Error(`${label}（${key}）必须是字符串，收到的是 ${describeValue(value)}`);
  }
  return value;
}

/**
 * 读一个必填的文本入参：必须是字符串，但可以为空串（面板上把某个字段清空就是这种情况）。
 * 与 requireString 的区别只在「允许空串」。
 * @param {Record<string, unknown>} input
 * @param {string} key 字段名
 * @param {string} label 字段的中文名，写进错误说明
 * @returns {string}
 * @throws {Error} 中文说明
 */
export function requireText(input, key, label) {
  const value = input[key];
  if (typeof value !== "string") {
    throw new Error(`${label}（${key}）必须是字符串，收到的是 ${describeValue(value)}`);
  }
  return value.trim();
}

/**
 * 读一个必填的非空字符串数组：数组本身不能空，每一项都要是非空字符串。
 * @param {Record<string, unknown>} input
 * @param {string} key 字段名
 * @param {string} label 字段的中文名，写进错误说明
 * @returns {string[]}
 * @throws {Error} 中文说明
 */
export function requireStringArray(input, key, label) {
  const value = input[key];
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${label}（${key}）必须是非空数组，收到的是 ${describeValue(value)}`);
  }
  /** @type {string[]} */
  const items = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim() === "") {
      throw new Error(
        `${label}（${key}）里每一项都必须是非空字符串，收到的是 ${describeValue(item)}`,
      );
    }
    items.push(item.trim());
  }
  return items;
}
