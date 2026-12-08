// 两个面板页面共用的基础部分：页面用的类型与枚举、DOM 构造、共用状态、文案、提示条与渲染注册。
//
// 构建时（scripts/build-panels.mjs）第一个内联进看板页与设置页，后面的脚本经 window.__taskBoard 取用。
// 为什么不用 import / export：宿主沙箱只服务一个 HTML 文件，页面的几段脚本都内联在同一文档里，没有模块系统；
// 各段按构建顺序执行，靠这个挂载点显式交接。类型从 core 的类型定义引用——JSDoc 的 import 类型只在类型检查时
// 解析，运行时是注释——同一种数据只有一处定义。
// 文案不在页面里：扩展进程经 getTexts 下发（extension/texts.mjs），这里只留一份兜底，保证取不到时页面不崩。
//
// 类型声明写在最外层（IIFE 之外）：别的页面脚本要用 import("./shared.mjs").X 引用它们，函数作用域里的 typedef
// 引用不到。为此 SharedApi 的函数签名在这里写全，再由 @type 标注与 IIFE 里的实现互相核对。

"use strict";

/** @typedef {import("../../../core/types.mjs").Task} Task */
/** @typedef {import("../../../core/types.mjs").TaskStatus} TaskStatus */
/** @typedef {import("../../../core/types.mjs").Priority} Priority */
/** @typedef {import("../../../core/types.mjs").Brief} Brief */
/** @typedef {import("../../../core/types.mjs").ParentInfo} ParentInfo */
/** @typedef {import("../../../core/config.mjs").BoardConfig} BoardConfig */
/** @typedef {import("../../../core/config.mjs").ConfigLimits} ConfigLimits */

/** 页面语言：以 zh 开头的 locale 归为 zh，其余为 en。 @typedef {"zh" | "en"} Locale */

/** 两个视图的 id（清单里声明的 view id）。 @typedef {"board" | "settings"} ViewId */

/**
 * 调度器状态在页面上用到的部分（对应设计文档 13.4 的 SchedulerState）。页面对它判形后使用，
 * 所以不直接引用 scheduler.mjs 的类型：页面按扩展进程实际返回的字段工作，两边各自独立地做类型检查。
 * 时刻都是毫秒时间戳。
 * @typedef {object} SchedulerView
 * @property {number | null} lastScanAt
 * @property {number | null} nextScanAt
 * @property {boolean} running
 * @property {string} lastError
 * @property {number} scanCount
 */

/**
 * 当前焦点会话，添加任务时主任务的默认值。13.5 只写了字段名没有写形状，页面按 { sessionId, title } 判形。
 * @typedef {{sessionId: string, title: string}} FocusSession
 */

/**
 * 一个数值配置项的范围（来自 core/config.mjs 的 CONFIG_LIMITS）。三个数都可能缺失，缺失为 null。
 * @typedef {{min: number | null, max: number | null, default: number | null}} LimitView
 */

/**
 * 页面用到的任务字段（Task 的子集）。页面只投影这些；其余字段（回执与汇报时刻、阻塞标记等）不进页面。
 * 用 Pick 而不是另写一份：字段的类型仍然只有 core/types.mjs 里的一处定义。
 * @typedef {Pick<Task, "id" | "type" | "title" | "details" | "acceptance" | "priority" | "parentSessionId" |
 *   "status" | "assigneeSessionId" | "resultSummary" | "docsNote" | "docsReported" | "lastError" | "refine" |
 *   "createdAt" | "updatedAt">} TaskView
 */

/**
 * 页面用到的主任务信息（ParentInfo 的子集）。打开会话只要 sessionId，页面不需要会话引用。
 * @typedef {Pick<ParentInfo, "title" | "missing" | "unreachable">} ParentView
 */

/** 页面用到的 brief 内容。 @typedef {Pick<Brief, "premise" | "conclusions">} BriefView */

/**
 * getBoard 的返回经判形后的看板快照：两个页面唯一的数据来源。
 * @typedef {object} BoardSnapshot
 * @property {string} locale
 * @property {BoardConfig} config
 * @property {TaskView[]} tasks
 * @property {Record<string, BriefView>} briefs
 * @property {Record<string, ParentView>} parents
 * @property {SchedulerView} scheduler
 * @property {FocusSession | null} focusSession
 * @property {Record<string, string>} typeLabels
 * @property {Partial<Record<keyof ConfigLimits, LimitView>>} limits
 */

/**
 * 主任务候选：添加任务与编辑 brief 时的下拉选项。
 * @typedef {object} ParentOption
 * @property {string} sessionId
 * @property {string} title 主任务标题；读不到时为空串，由页面用文案兜底
 * @property {boolean} focused 是不是当前焦点会话
 */

/**
 * 顶部的提示条。
 * @typedef {object} Notice
 * @property {"error" | "info"} level error 留到用户关闭或下一次操作；info 几秒后自动消失
 * @property {string} text
 */

/**
 * 两个页面共用的状态。任务列表的筛选、表单输入这类页面自己的状态不在这里。
 * @typedef {object} SharedState
 * @property {BoardSnapshot | null} snapshot 最近一次读到的看板快照；还没读到时为 null
 * @property {Locale} locale 界面语言
 * @property {Record<string, string>} texts 已装入的文案（键 → 文字）
 * @property {Notice | null} notice
 * @property {string | null} loadError 最近一次读看板失败的原因；读到之后清空。读取失败时两个页面都在提示条里说明并给「重试」
 * @property {Set<string>} pending 进行中的动作键：同一个键在途时不再发起第二次
 */

/**
 * 本文件挂到 window.__taskBoard 上的对象。后面的脚本按这个类型读取；少写、多写、写错类型都编译不过。
 * @typedef {object} SharedApi
 * @property {SharedState} state
 * @property {readonly TaskStatus[]} TASK_STATUSES 任务状态的全集，顺序见 core/types.mjs
 * @property {readonly Priority[]} PRIORITIES 优先级全集，从高到低
 * @property {{reportDetail: readonly BoardConfig["reportDetail"][], reportMode: readonly BoardConfig["reportMode"][]}} CHOICES 两个枚举配置项的可选取值，顺序即下拉里的顺序
 * @property {(locale: string) => Locale} normalizeLocale
 * @property {(id: string) => HTMLElement} $
 * @property {(tag: string, className: string, text: string | null) => HTMLElement} el
 * @property {(key: string, values?: Record<string, string>) => string} t
 * @property {(root: ParentNode) => void} applyStaticTexts
 * @property {(fn: () => void) => void} setRender
 * @property {() => void} render
 * @property {(notice: Notice | null) => void} showNotice
 */

(() => {
  // ---------------------------------------------------------------- 枚举常量
  /**
   * 下面三个枚举是协议层面的固定取值，页面内置一份用于判形与下拉：它们与 core 的定义相同
   * （core/types.mjs 的 TASK_STATUSES、core/config.mjs 的 CONFIG_CHOICES），页面引不到 core，只能各留一份。
   */
  /** @type {TaskStatus[]} */
  const TASK_STATUSES = ["todo", "claiming", "running", "blocked", "done", "failed", "canceled"];
  /** @type {Priority[]} */
  const PRIORITIES = ["high", "medium", "low"];
  /** @type {SharedApi["CHOICES"]} */
  const CHOICES = {
    reportDetail: ["minimal", "brief", "full"],
    reportMode: ["all", "attention_only", "silent"],
  };

  // ---------------------------------------------------------------- DOM
  /** 取页面里带 id 的元素。 @param {string} id @returns {HTMLElement} */
  const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

  /**
   * 造一个元素。内容只经 textContent 写入：任务标题、详细说明、汇报文本都来自模型输出，
   * 页面里任何地方都不把它们拼进 innerHTML，所以不需要转义。
   * @param {string} tag 标签名
   * @param {string} className 类名
   * @param {string | null} text 文字；不需要时传 null
   * @returns {HTMLElement}
   */
  function el(tag, className, text) {
    return Object.assign(document.createElement(tag), { className, textContent: text });
  }

  // ---------------------------------------------------------------- 状态与文案
  /** @type {SharedState} */
  const state = {
    snapshot: null,
    locale: "zh",
    texts: {},
    notice: null,
    loadError: null,
    pending: new Set(),
  };

  /**
   * 兜底文案：getTexts 取不到时（例如扩展进程还是旧版本、没有这个工具）界面仍显示中文而不是一串键名。
   * 只覆盖骨架；其余键取不到时显示键名，功能照常可用。
   * @type {Record<string, string>}
   */
  const FALLBACK_TEXTS = {
    loading: "加载中…",
    retry: "重试",
    close: "关闭",
    cancel: "取消",
    // 文案包还没到时的兜底：设置页首帧就会渲染分类列表，取不到文案时不能把键名显示给用户。
    noTypes: "还没有分类：请先添加一个分类",
    loadFailed: "看板数据读取失败：{detail}",
    badShape: "看板数据的格式不对，无法显示",
    bridgeMissing: "面板没有连上宿主，请关闭后重新打开本面板",
    bridgeFailed: "面板没有连上宿主：{detail}",
    actionFailed: "操作没有完成：{detail}",
    actionNotOk: "操作没有完成",
  };

  /**
   * 语言归一：以 zh 开头用中文，其余用英文（与扩展进程 getTexts 的取法一致）。
   * @param {string} locale
   * @returns {Locale}
   */
  function normalizeLocale(locale) {
    return locale.toLowerCase().startsWith("zh") ? "zh" : "en";
  }

  /**
   * 取一条文案的模板：已装入的文案优先，其次兜底文案，都没有时为 null。
   * 用 hasOwn 判断：文案表是普通对象，直接用键取会把原型上的成员（如 constructor）也取出来。
   * @param {string} key
   * @returns {string | null}
   */
  function lookupText(key) {
    if (Object.hasOwn(state.texts, key)) return state.texts[key];
    if (Object.hasOwn(FALLBACK_TEXTS, key)) return FALLBACK_TEXTS[key];
    return null;
  }

  /**
   * 文案模板：{name} 换成 values 里同名的值。取不到的键原样显示键名——页面不崩，也看得出缺了哪条。
   * @param {string} key
   * @param {Record<string, string>} [values]
   * @returns {string}
   */
  function t(key, values) {
    const template = lookupText(key) ?? key;
    if (values === undefined) return template;
    return template.replace(/\{(\w+)\}/g, (_match, name) => values[name] ?? "");
  }

  /**
   * 把静态文案写进界面。模板里用 data-text（文字）、data-placeholder（输入框提示）、data-aria（无障碍名称）
   * 标出元素与文案键，这里统一按当前文案填写；取不到文案的元素不动，保留模板里预置的中文。
   * 每次渲染都调用：语言切换后文案会变，所以不记录「写过没有」。
   * @param {ParentNode} root 在哪个范围内找；通常是 document
   */
  function applyStaticTexts(root) {
    /** 读元素上标记的文案键；没有标记或没有这条文案时为 null。 @param {Element} node @param {string} marker */
    const textKey = (node, marker) => {
      const key = node.getAttribute(marker);
      return key !== null && lookupText(key) !== null ? key : null;
    };
    for (const node of root.querySelectorAll("[data-text]")) {
      const key = textKey(node, "data-text");
      if (key !== null) node.textContent = t(key);
    }
    for (const [marker, attribute] of [
      ["data-placeholder", "placeholder"],
      ["data-aria", "aria-label"],
    ]) {
      for (const node of root.querySelectorAll(marker)) {
        const key = textKey(node, marker);
        if (key !== null) node.setAttribute(attribute, t(key));
      }
    }
  }

  // ---------------------------------------------------------------- 渲染注册与提示条
  /** 渲染函数由各页面的视图脚本注册：这里触发重绘，不关心怎么画。 @type {() => void} */
  let renderFn = () => {};

  /**
   * 注册页面的渲染函数。
   * @param {() => void} fn
   */
  function setRender(fn) {
    renderFn = fn;
  }

  /** info 提示自动消失的延迟（毫秒）。 */
  const NOTICE_MS = 4000;
  /** info 提示的自动清除定时器；新的提示出现时清掉。 @type {ReturnType<typeof setTimeout> | null} */
  let noticeTimer = null;

  /**
   * 显示提示条（传 null 表示关闭）。error 留到用户关闭或下一次操作；info 过几秒自动消失。
   * @param {Notice | null} notice
   */
  function showNotice(notice) {
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = null;
    state.notice = notice;
    if (notice !== null && notice.level === "info") {
      noticeTimer = setTimeout(() => {
        noticeTimer = null;
        // 期间换成了一条 error 提示时不能把它清掉。
        if (state.notice?.level === "info") showNotice(null);
      }, NOTICE_MS);
    }
    renderFn();
  }

  /** @type {SharedApi} */
  const api = {
    state,
    TASK_STATUSES,
    PRIORITIES,
    CHOICES,
    normalizeLocale,
    $,
    el,
    t,
    applyStaticTexts,
    setRender,
    render: () => renderFn(),
    showNotice,
  };
  Reflect.set(window, "__taskBoard", api);
})();
