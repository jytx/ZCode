// 看板设置页的运行参数部分：读一次看板、把配置填进表单、读表单、保存，以及取值范围的一句话提示。
// 分类管理与主任务的 brief 在 settings-view.mjs，它经 window.__taskBoard 取用这里挂出的 load 与 renderRanges。
//
// 表单里的值只在两个时机由脚本写入——读到看板、保存成功之后；其余渲染不碰输入框，用户填到一半的内容不会被重绘冲掉。
// 读失败只在提示条里说明原因，已填的表单不动。配置值来自扩展进程，只写进表单控件的 value 与 textContent。

"use strict";

/** @typedef {import("../../core/config.mjs").BoardConfig} BoardConfig */
/** @typedef {import("./common/shared.mjs").BoardSnapshot} BoardSnapshot */
/** @typedef {import("./common/snapshot.mjs").SnapshotBase} SnapshotBase */

/** 取值范围来自 limits 的四个数值配置项。 @typedef {"scanIntervalMinutes" | "maxConcurrent" | "blockedAfterMinutes" | "resultClipChars"} NumberField */

/**
 * 本文件补挂到 window.__taskBoard 上的成员。
 * @typedef {object} SettingsFormApi
 * @property {() => Promise<boolean>} load 读一次看板；settings-view.mjs 的保存、删除与启动都经它
 * @property {(snapshot: BoardSnapshot | null) => void} renderRanges 写取值范围的一句话提示
 * @property {() => Promise<boolean>} saveRuntime 保存运行参数（表单提交时调）
 */

/** 前面几个文件与本文件一起提供的交接对象。 @typedef {SnapshotBase & SettingsFormApi} SettingsBase */

(() => {
  const base = /** @type {SnapshotBase} */ (
    /** @type {unknown} */ (Reflect.get(window, "__taskBoard"))
  );
  const {
    state,
    readChoice,
    describeError,
    CHOICES,
    t,
    showNotice,
    render,
    call,
    expectOk,
    runAction,
    input,
    select,
    fillSelect,
  } = base;

  /** 四个数值配置项。 */
  const NUMBER_FIELDS = /** @type {NumberField[]} */ ([
    "scanIntervalMinutes",
    "maxConcurrent",
    "blockedAfterMinutes",
    "resultClipChars",
  ]);
  /** 两个枚举配置项各自的文案键（取值与顺序见 CHOICES）。 */
  const CHOICE_TEXT =
    /** @type {{reportDetail: Record<BoardConfig["reportDetail"], string>, reportMode: Record<BoardConfig["reportMode"], string>}} */ ({
      reportDetail: { minimal: "detailMinimal", brief: "detailBrief", full: "detailFull" },
      reportMode: { all: "modeAll", attention_only: "modeAttentionOnly", silent: "modeSilent" },
    });

  /** 运行参数表单是否已用看板数据填过：填过之后渲染不再回填，用户没保存的修改不会被冲掉。 */
  let formFilled = false;
  /** 把一个枚举配置项的取值与文案键配成下拉选项。 @template {string} T @param {readonly T[]} values @param {Record<T, string>} textKeys @returns {[string, string][]} */
  const optionsOf = (values, textKeys) =>
    values.map((value) => /** @type {[string, string]} */ ([value, t(textKeys[value])]));

  // ---------------------------------------------------------------- 读看板与运行参数
  /**
   * 读一次看板。首次打开、保存成功之后、删除分类之前都用它；读失败只在提示条里说明原因，已填的表单不动。
   * 运行参数表单只在第一次读到时填：之后用户改了没保存的值，任何重绘都不能回填把它冲掉。
   * @returns {Promise<boolean>} 是否读到
   */
  async function load() {
    try {
      const snapshot = base.normalizeSnapshot(await base.callRaw("getBoard", {}));
      if (snapshot === null) throw new Error(t("badShape"));
      state.snapshot = snapshot;
      state.loadError = null;
      if (!formFilled) fillRuntimeForm(snapshot);
    } catch (error) {
      state.loadError = describeError(error);
    }
    render();
    return state.loadError === null;
  }

  /** 用看板数据填运行参数表单，并把取值范围写进输入框的 min / max（取值范围的提示写在下方）。 @param {BoardSnapshot} snapshot */
  function fillRuntimeForm(snapshot) {
    formFilled = true;
    for (const field of NUMBER_FIELDS) {
      input(`cfg-${field}`).value = String(snapshot.config[field]);
      const limit = snapshot.limits[field];
      if (limit === undefined) continue;
      if (limit.min !== null) input(`cfg-${field}`).min = String(limit.min);
      if (limit.max !== null) input(`cfg-${field}`).max = String(limit.max);
    }
    input("cfg-claimReceipt").checked = snapshot.config.claimReceipt;
    fillSelect(
      select("cfg-reportDetail"),
      optionsOf(CHOICES.reportDetail, CHOICE_TEXT.reportDetail),
      snapshot.config.reportDetail,
      snapshot.config.reportDetail,
    );
    fillSelect(
      select("cfg-reportMode"),
      optionsOf(CHOICES.reportMode, CHOICE_TEXT.reportMode),
      snapshot.config.reportMode,
      snapshot.config.reportMode,
    );
  }

  /** 把每个数值输入框下面的取值范围写成一句话；limits 里缺任何一个数就不写。 @param {BoardSnapshot | null} snapshot */
  function renderRanges(snapshot) {
    for (const node of document.querySelectorAll("[data-range]")) {
      const field = readChoice(node.getAttribute("data-range"), NUMBER_FIELDS);
      const limit = field === null || snapshot === null ? undefined : snapshot.limits[field];
      node.textContent =
        limit !== undefined && limit.min !== null && limit.max !== null && limit.default !== null
          ? t("rangeHint", {
              min: String(limit.min),
              max: String(limit.max),
              default: String(limit.default),
            })
          : "";
    }
  }

  /**
   * 读运行参数表单。数值框留空时给 null：扩展进程会按「不合法」拒绝，并在说明里指出是哪一项。
   * @returns {Record<string, unknown>} saveConfig 的 patch
   */
  function readRuntimeForm() {
    /** @type {Record<string, unknown>} */
    const patch = {};
    for (const field of NUMBER_FIELDS) {
      const raw = input(`cfg-${field}`).value.trim();
      patch[field] = raw === "" ? null : Number(raw);
    }
    return {
      ...patch,
      claimReceipt: input("cfg-claimReceipt").checked,
      reportDetail: select("cfg-reportDetail").value,
      reportMode: select("cfg-reportMode").value,
    };
  }

  /**
   * 保存运行参数。成功后重新读看板并回填表单：保存后的真实值以扩展进程为准（它可能把越界的值夹回范围）。
   * @returns {Promise<boolean>}
   */
  function saveRuntime() {
    return runAction("save-runtime", async () => {
      expectOk(await call("saveConfig", { patch: readRuntimeForm() }));
      // 只有保存运行参数才回填表单：保存的是表单里的值，回填让用户看到扩展进程存下的真实值。
      formFilled = false;
      if (await load()) showNotice({ level: "info", text: t("saved") });
    });
  }

  /** @type {SettingsFormApi} */
  const extra = { load, renderRanges, saveRuntime };
  Object.assign(base, extra);
})();
