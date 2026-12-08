// 面板页面的搜索与列表规模用例：从 page-smoke.mjs 拆出来，单独成文件以守住 300 行上限。
//
// 覆盖：搜索匹配标题与目录名、归档过滤、渲染条数上限。
// 零依赖：node:assert/strict。桩在 page-fake-host.mjs，由 scripts/smoke-test.sh 调用。
import assert from "node:assert/strict";
import { element, model, mount, row, runCases, titles } from "./page-fake-host.mjs";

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
];

await runCases(cases);
