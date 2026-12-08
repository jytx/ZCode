// 面板页面的列表展示用例：从 page-smoke.mjs 拆出来，单独成文件以守住 300 行上限。
//
// 覆盖：搜索匹配标题与目录名、归档过滤、渲染条数上限、按时间分组显示。
// 零依赖：node:assert/strict。桩在 page-fake-host.mjs，由 scripts/smoke-test.sh 调用。
import assert from "node:assert/strict";
import { element, model, mount, row, runCases, settle, titles, toolCalls } from "./page-fake-host.mjs";

/** @typedef {[string, () => Promise<void>]} Case */
/** @type {Case[]} */
const cases = [
  ["渲染条数有上限，超出的部分只在计数里提示", async () => {
    // 回归：宿主投影有几百行，全量渲染会造出几千个 DOM 节点，把主界面的渲染线程占满，
    // 表现成点哪儿都没反应。上限只管「一次铺多少」，搜索发生在截断之前，不受影响。
    const flat = Array.from({ length: 150 }, (_, index) => row(`s${index}`, `任务 ${index}`, "idle"));
    const { doc } = await mount({ model: model({ flat }), tools: {} });
    assert.equal(titles(doc).length, 100, "一次最多渲染 100 行");
    assert.equal(element(doc, "count").textContent, "150 个任务 · 还有 50 条");
    element(doc, "search").value = "任务 149";
    element(doc, "search").dispatch("input");
    assert.deepEqual(titles(doc), ["任务 149"], "上限不影响搜索");
  }],

  ["搜索也匹配目录名", async () => {
    const flat = [
      row("a", "修登录 bug", "idle", { workspaceLabel: "shop-api" }),
      row("b", "写周报", "idle", { workspaceLabel: "web-console" }),
    ];
    const { doc } = await mount({ model: model({ flat }), tools: {} });
    element(doc, "search").value = "console";
    element(doc, "search").dispatch("input");
    assert.deepEqual(titles(doc), ["写周报"], "按目录名也要能搜到");
    element(doc, "search").value = "修登录";
    element(doc, "search").dispatch("input");
    assert.deepEqual(titles(doc), ["修登录 bug"], "按标题搜仍然有效");
    element(doc, "search").value = "shop";
    element(doc, "search").dispatch("input");
    assert.deepEqual(titles(doc), ["修登录 bug"]);
  }],

  ["搜索过滤标题，隐藏已归档任务", async () => {
    const flat = [row("a", "修登录 bug", "idle"), { ...row("b", "旧任务", "idle"), archived: true }];
    const { doc } = await mount({ model: model({ flat }), tools: {} });
    assert.deepEqual(titles(doc), ["修登录 bug"]);
    element(doc, "search").value = "旧任务";
    element(doc, "search").dispatch("input");
    assert.deepEqual(titles(doc), [], "默认隐藏已归档任务");
    element(doc, "archived").checked = true;
    element(doc, "archived").dispatch("change");
    assert.deepEqual(titles(doc), ["旧任务"]);
    element(doc, "search").value = "";
    element(doc, "search").dispatch("input");
    assert.deepEqual(titles(doc), ["修登录 bug", "旧任务"]);
  }],

  ["勾上分组显示：按今天/3天内/更早分桶", async () => {
    const flat = [
      row("a", "今天的事", "idle", { bucket: "today" }),
      row("b", "三天内的事", "idle", { bucket: "recent" }),
      row("c", "更早的事", "idle", { bucket: "older" }),
      row("d", "另一件今天的事", "idle", { bucket: "today" }),
    ];
    const { page, doc } = await mount({
      model: model({ flat }),
      tools: { setGrouped: () => ({ ok: true, grouped: true }) },
    });
    // 默认平铺：列表里就是任务行。
    assert.equal(element(doc, "list").children[0].children.length, 4, "默认平铺，不分组");
    assert.equal(element(doc, "grouped-label").textContent, "分组显示");
    assert.equal(element(doc, "grouped").checked, false);
    // 勾上后按桶分组，桶的顺序固定，空桶不显示。
    element(doc, "grouped").checked = true;
    element(doc, "grouped").dispatch("change");
    await settle();
    const groups = element(doc, "list").children[0].children;
    assert.equal(groups.length, 3, "三个非空桶");
    assert.equal(groups[0].children[0].children[0].textContent, "今天");
    assert.equal(groups[0].children[0].children[1].textContent, "2");
    assert.equal(groups[0].children[1].children.length, 2, "今天桶里两行");
    assert.equal(groups[1].children[0].children[0].textContent, "3天内");
    assert.equal(groups[2].children[0].children[0].textContent, "更早");
    // 勾选要落到宿主设置里（关掉面板、重启都靠它保留）。
    assert.deepEqual(toolCalls(page, "setGrouped"), [["callTool", "setGrouped", { grouped: true }]]);
    // 取消勾选回到平铺。
    element(doc, "grouped").checked = false;
    element(doc, "grouped").dispatch("change");
    await settle();
    assert.equal(element(doc, "list").children[0].children.length, 4, "取消后回到平铺");
  }],

  ["模型里的分组开关为真时，勾选框是勾上的", async () => {
    // 回归：设置里的值必须回到界面，否则关掉面板再打开又要重新勾。
    const { doc } = await mount({ model: model({ grouped: true }), tools: {} });
    assert.equal(element(doc, "grouped").checked, true, "勾选框跟着设置走");
  }],

  ["扩展进程是旧版本：没有时间桶时按更新时间兜底分桶", async () => {
    // 回归：扩展入口改动要重启才生效，旧扩展进程的视图模型里没有时间桶字段。
    // 页面这时用行里的更新时间自己算一次，否则勾上分组会全部落进「更早」。
    const startOfToday = new Date().setHours(0, 0, 0, 0);
    const flat = [
      { ...row("a", "今天的事", "idle"), bucket: undefined, updatedAt: new Date(startOfToday + 3600000).toISOString() },
      { ...row("b", "三天内的事", "idle"), bucket: undefined, updatedAt: new Date(startOfToday - 2 * 86400000).toISOString() },
      { ...row("c", "更早的事", "idle"), bucket: undefined, updatedAt: new Date(startOfToday - 20 * 86400000).toISOString() },
    ];
    const { doc } = await mount({ model: model({ flat }), tools: {} });
    element(doc, "grouped").checked = true;
    element(doc, "grouped").dispatch("change");
    const groups = element(doc, "list").children[0].children;
    assert.equal(groups.length, 3);
    assert.equal(groups[0].children[0].children[0].textContent, "今天");
    assert.equal(groups[1].children[0].children[0].textContent, "3天内");
    assert.equal(groups[2].children[0].children[0].textContent, "更早");
  }],
];

await runCases(cases);
