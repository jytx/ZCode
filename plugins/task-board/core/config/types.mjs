// 看板配置的类型定义：只有 JSDoc 类型，没有别的运行时代码（与 core/types.mjs 同一分工）。
//
// 为什么单独放在子目录：core/ 根目录的文件数已到上限 8 个（工程门禁，设计文档 13.2），不能再往里加文件；
// 而配置的类型定义不产生运行时代码，拆到子目录后 config.mjs 只留运行时代码，两个门禁都能满足。
// config.mjs 里用 @typedef 别名再导出这里的类型，别处 import("./config.mjs").BoardConfig 的写法不用改。
//
// 设计依据见 discuss/task-board-plugin-design.md 第 5 节（已确认决策）、第 6 节（汇报档位）、13.3（取值范围）。

/**
 * 一个任务分类。分类不硬编码，放在配置里由面板增删。
 * @typedef {object} TaskType
 * @property {string} key 任务的 type 字段存它；发布与修改任务时按它校验分类是否存在
 * @property {string} label 面板上显示的名字
 */

/**
 * 看板配置。
 * @typedef {object} BoardConfig
 * @property {number} scanIntervalMinutes 扫描间隔（分钟）
 * @property {number} maxConcurrent 同时在执行的子任务上限
 * @property {number} blockedAfterMinutes 子会话等待处理超过这个分钟数就算阻塞
 * @property {boolean} claimReceipt 认领时是否给主任务发轻量回执
 * @property {"minimal"|"brief"|"full"} reportDetail 汇报详细程度
 * @property {"all"|"attention_only"|"silent"} reportMode 汇报触发方式
 * @property {number} resultClipChars 汇报里每个任务的结果一句话最多保留的字符数
 * @property {TaskType[]} taskTypes 分类表
 */

/**
 * 一个数值字段的取值范围（含两端）与默认值。
 * @typedef {object} NumberLimit
 * @property {number} min
 * @property {number} max
 * @property {number} default
 */

/**
 * 各数值字段的范围与默认值：校验（validateConfigPatch）与归一化（normalizeConfig）共用，别处不写魔数。
 * @typedef {object} ConfigLimits
 * @property {NumberLimit} scanIntervalMinutes
 * @property {NumberLimit} maxConcurrent
 * @property {NumberLimit} blockedAfterMinutes
 * @property {NumberLimit} resultClipChars
 * @property {{min: number, max: number}} taskTypeCount 分类表的项数范围；默认分类见 DEFAULT_TASK_TYPES
 */

/**
 * 两个枚举字段的可选取值与默认值。
 * @typedef {object} ConfigChoices
 * @property {{choices: BoardConfig["reportDetail"][], default: BoardConfig["reportDetail"]}} reportDetail
 * @property {{choices: BoardConfig["reportMode"][], default: BoardConfig["reportMode"]}} reportMode
 */

/** @typedef {keyof ConfigLimits & keyof BoardConfig} NumberFieldKey */
/** @typedef {keyof ConfigChoices} ChoiceFieldKey */

// 本文件只有类型声明、没有可导出的运行时代码；export {} 让它成为 ES 模块，
// 别处才能用 import("./config/types.mjs").X 的方式取类型（与 extension/scheduler/types.mjs 同一做法）。
export {};
