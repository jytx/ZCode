// config.mjs 的用例：范围与默认值的唯一出处、读盘归一化、面板增量的校验。
//
// 期望值都手写（照设计文档 13.3），不从被测代码的常量拼出来——否则常量错了测试也跟着错。
import { describe, expect, it } from "vitest";
import {
  CONFIG_CHOICES,
  CONFIG_LIMITS,
  DEFAULT_TASK_TYPES,
  defaultConfig,
  normalizeConfig,
  validateConfigPatch,
} from "../../core/config.mjs";
import type { BoardConfig } from "../../core/config.mjs";

/** 设计文档 13.3 写明的默认配置。 */
const DEFAULTS: BoardConfig = {
  scanIntervalMinutes: 2,
  maxConcurrent: 3,
  blockedAfterMinutes: 10,
  claimReceipt: true,
  reportDetail: "brief",
  reportMode: "all",
  resultClipChars: 120,
  taskTypes: [
    { key: "feature", label: "需求" },
    { key: "bug", label: "缺陷" },
    { key: "discussion", label: "讨论" },
    { key: "optimization", label: "优化" },
    { key: "docs", label: "文档" },
    { key: "research", label: "调研" },
  ],
};

/** 四个数值字段。 */
const NUMBER_KEYS = [
  "scanIntervalMinutes",
  "maxConcurrent",
  "blockedAfterMinutes",
  "resultClipChars",
] as const;

/** 校验一个增量，返回它的错误说明；通过了就用例失败。 */
function errorOf(patch: unknown): string {
  const result = validateConfigPatch(patch, defaultConfig());
  if (result.ok) throw new Error(`预期校验失败，实际通过：${JSON.stringify(patch)}`);
  return result.error;
}

/** 校验一个增量，返回合并后的新配置；被拒了就用例失败。 */
function configOf(patch: unknown, current: BoardConfig): BoardConfig {
  const result = validateConfigPatch(patch, current);
  if (!result.ok) throw new Error(`预期校验通过，实际被拒：${result.error}`);
  return result.config;
}

describe("config · 默认值与范围", () => {
  it("defaultConfig 与设计文档 13.3 一致，且每次返回新对象", () => {
    expect(defaultConfig()).toEqual(DEFAULTS);
    expect(defaultConfig()).not.toBe(defaultConfig());
    expect(defaultConfig().taskTypes[0]).not.toBe(DEFAULT_TASK_TYPES[0]);
  });

  it("CONFIG_LIMITS 与 CONFIG_CHOICES 与设计文档 13.3 一致", () => {
    expect(CONFIG_LIMITS).toEqual({
      scanIntervalMinutes: { min: 1, max: 60, default: 2 },
      maxConcurrent: { min: 1, max: 8, default: 3 },
      blockedAfterMinutes: { min: 1, max: 120, default: 10 },
      resultClipChars: { min: 40, max: 600, default: 120 },
      taskTypeCount: { min: 1, max: 30 },
    });
    expect(CONFIG_CHOICES).toEqual({
      reportDetail: { choices: ["minimal", "brief", "full"], default: "brief" },
      reportMode: { choices: ["all", "attention_only", "silent"], default: "all" },
    });
  });

  it("数值字段的边界就是 CONFIG_LIMITS：校验拒绝范围外，归一化夹到端点、非数字回默认", () => {
    for (const key of NUMBER_KEYS) {
      const { min, max, default: fallback } = CONFIG_LIMITS[key];
      const patchOf = (value: unknown) => ({ [key]: value });
      expect(validateConfigPatch(patchOf(min), DEFAULTS).ok, key).toBe(true);
      expect(validateConfigPatch(patchOf(max), DEFAULTS).ok, key).toBe(true);
      expect(validateConfigPatch(patchOf(min - 1), DEFAULTS).ok, key).toBe(false);
      expect(validateConfigPatch(patchOf(max + 1), DEFAULTS).ok, key).toBe(false);
      expect(normalizeConfig(patchOf(min - 1))[key], key).toBe(min);
      expect(normalizeConfig(patchOf(max + 1))[key], key).toBe(max);
      expect(normalizeConfig(patchOf("不是数字"))[key], key).toBe(fallback);
    }
  });
});

describe("config · normalizeConfig（读盘）", () => {
  it("不是对象、字段缺失或非法：回默认", () => {
    const bad: readonly unknown[] = [null, "config", 42, [], {}];
    for (const raw of bad) expect(normalizeConfig(raw), JSON.stringify(raw)).toEqual(DEFAULTS);
    expect(
      normalizeConfig({
        claimReceipt: "yes",
        reportDetail: "huge",
        reportMode: "never",
        scanIntervalMinutes: Number.NaN,
        maxConcurrent: Number.POSITIVE_INFINITY,
        blockedAfterMinutes: "10",
        resultClipChars: null,
      }),
    ).toEqual(DEFAULTS);
  });

  it("合法值保留；小数截断；越界的夹到端点而不是回默认", () => {
    expect(
      normalizeConfig({
        scanIntervalMinutes: 7.9,
        maxConcurrent: 99,
        blockedAfterMinutes: 0.5,
        resultClipChars: 300.2,
        claimReceipt: false,
        reportDetail: "full",
        reportMode: "silent",
      }),
    ).toEqual({
      ...DEFAULTS,
      scanIntervalMinutes: 7,
      maxConcurrent: 8,
      blockedAfterMinutes: 1,
      resultClipChars: 300,
      claimReceipt: false,
      reportDetail: "full",
      reportMode: "silent",
    });
  });

  it("分类表：不是数组或一项不剩回默认；坏项丢弃；重复的 key 留第一个；超过 30 项截断", () => {
    expect(normalizeConfig({ taskTypes: "x" }).taskTypes).toEqual(DEFAULTS.taskTypes);
    expect(normalizeConfig({ taskTypes: [{ key: "", label: "空" }, null] }).taskTypes).toEqual(
      DEFAULTS.taskTypes,
    );
    expect(
      normalizeConfig({
        taskTypes: [
          { key: " bug ", label: " 缺陷 " },
          { key: "bug", label: "又一个" },
          { key: "a" },
        ],
      }).taskTypes,
    ).toEqual([{ key: "bug", label: "缺陷" }]);
    const many = Array.from({ length: 40 }, (_, index) => ({
      key: `t${index}`,
      label: `分类 ${index}`,
    }));
    expect(normalizeConfig({ taskTypes: many }).taskTypes).toHaveLength(30);
  });
});

describe("config · validateConfigPatch（面板改配置）", () => {
  it("合法增量合并出完整的新配置；当前配置与增量都不被改", () => {
    const current = defaultConfig();
    const before = JSON.stringify(current);
    const patch = {
      scanIntervalMinutes: 5,
      claimReceipt: false,
      taskTypes: [{ key: "bug", label: "缺陷" }],
    };
    const config = configOf(patch, current);
    expect(config).toEqual({
      ...DEFAULTS,
      scanIntervalMinutes: 5,
      claimReceipt: false,
      taskTypes: patch.taskTypes,
    });
    expect(JSON.stringify(current)).toBe(before);
    expect(patch.taskTypes).toEqual([{ key: "bug", label: "缺陷" }]);
    // 新配置里的分类表是拷贝，之后改动增量不会影响它。
    expect(config.taskTypes).not.toBe(patch.taskTypes);
    expect(config.taskTypes[0]).not.toBe(patch.taskTypes[0]);
  });

  it("空增量：原样通过", () => {
    expect(configOf({}, defaultConfig())).toEqual(DEFAULTS);
  });

  it("数值不合法：说明里有字段、合法范围与实际收到的值", () => {
    expect(errorOf({ scanIntervalMinutes: 0 })).toBe(
      "扫描间隔（分钟）[scanIntervalMinutes] 必须是 1 到 60 之间的整数，收到的是 0",
    );
    expect(errorOf({ maxConcurrent: 9 })).toBe(
      "最大并发数[maxConcurrent] 必须是 1 到 8 之间的整数，收到的是 9",
    );
    expect(errorOf({ blockedAfterMinutes: 2.5 })).toBe(
      "阻塞判定阈值（分钟）[blockedAfterMinutes] 必须是 1 到 120 之间的整数，收到的是 2.5",
    );
    expect(errorOf({ resultClipChars: "120" })).toBe(
      '结果截断字数[resultClipChars] 必须是 40 到 600 之间的整数，收到的是 "120"',
    );
  });

  it("枚举、布尔、分类表与未知字段不合法时的说明", () => {
    expect(errorOf({ reportDetail: "huge" })).toBe(
      '汇报详细程度[reportDetail] 必须是 minimal、brief、full 之一，收到的是 "huge"',
    );
    expect(errorOf({ reportMode: 3 })).toBe(
      "汇报触发方式[reportMode] 必须是 all、attention_only、silent 之一，收到的是 3",
    );
    expect(errorOf({ childMode: "guarded" })).toBe('不认识的配置项："childMode"');
    expect(errorOf({ claimReceipt: "yes" })).toBe(
      '认领回执[claimReceipt] 必须是开或关，收到的是 "yes"',
    );
    expect(errorOf({ taskTypes: "bug" })).toBe('分类表[taskTypes] 必须是数组，收到的是 "bug"');
    expect(errorOf({ taskTypes: [] })).toBe(
      "分类表[taskTypes] 必须有 1 到 30 项，收到的是 数组（0 项）",
    );
    const thirtyOne = Array.from({ length: 31 }, (_, index) => ({
      key: `t${index}`,
      label: "分类",
    }));
    expect(errorOf({ taskTypes: thirtyOne })).toBe(
      "分类表[taskTypes] 必须有 1 到 30 项，收到的是 数组（31 项）",
    );
    expect(errorOf({ taskTypes: [{ key: "bug" }] })).toBe(
      "分类表第 1 项的 key 与 label 都必须是非空字符串，收到的是 对象",
    );
    expect(
      errorOf({
        taskTypes: [
          { key: "bug", label: "缺陷" },
          { key: " bug ", label: "重复" },
        ],
      }),
    ).toBe("分类表里 key「bug」重复（第 2 项）");
    expect(errorOf({ unknow: 1 })).toBe('不认识的配置项："unknow"');
    expect(errorOf("config")).toBe('配置必须是对象，收到的是 "config"');
  });

  it("分类表里的 key 与 label 去掉首尾空白后保存；没出现的字段保持原值", () => {
    const current = configOf({ scanIntervalMinutes: 9 }, defaultConfig());
    const config = configOf({ taskTypes: [{ key: " bug ", label: " 缺陷 " }] }, current);
    expect(config).toEqual({
      ...DEFAULTS,
      scanIntervalMinutes: 9,
      taskTypes: [{ key: "bug", label: "缺陷" }],
    });
  });
});
