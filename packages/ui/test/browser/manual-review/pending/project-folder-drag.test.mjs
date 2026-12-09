import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  folder,
  helpers,
  projectKey,
  readPreferences,
  startFolderFixture,
} from "./project-folder.harness.mjs";

const {
  folderNames,
  folderRow,
  folderNode,
  projectRow,
  projectHandle,
  projectOrder,
  pickUpTo,
  drag,
} = helpers;

let fx;
before(async () => {
  fx = await startFolderFixture(19383);
});
after(async () => {
  await fx?.stop();
});

const UNGROUPED = "[data-testid='project-folder-ungrouped']";
const PROJECTS = "section[data-project-id]";
/** 带一个目录的预置数据：CRM 依次含 p1、p2，p3 未归类。 */
const withFolder = () => ({
  view: "projects",
  order: [projectKey("crm-a"), projectKey("crm-b"), projectKey("other")],
  folders: [folder("crm", "CRM")],
  assignments: { [projectKey("crm-a")]: "crm", [projectKey("crm-b")]: "crm" },
});

test("DRAG: 拖项目到目录标题上，移入并排在最后，刷新后保留", async () => {
  const page = await fx.open(withFolder());
  try {
    const held = await pickUpTo(page, projectHandle(page, "other"), folderRow(page, "CRM"));
    // 跨目录时被拖的行自己不会跟着指针走；跟随指针的是浮层，原位置变成半透明占位。
    // 只看数据结果的用例发现不了「拖的东西看不见」，所以在这里盯住拖动中的界面。
    const overlay = page.getByTestId("project-folder-drag-overlay");
    await overlay.filter({ hasText: "OTHER" }).waitFor();
    assert.equal(await overlay.count(), 1);
    assert.equal(await projectRow(page, "other").evaluate((node) => node.style.opacity), "0.4");
    assert.equal(await folderRow(page, "CRM").getAttribute("data-drop-into"), "true");
    await held.drop();
    assert.equal(await overlay.count(), 0);
    assert.deepEqual(await projectOrder(folderNode(page, "CRM").locator(PROJECTS)), [
      "crm-a",
      "crm-b",
      "other",
    ]);
    assert.equal(await page.locator(`${UNGROUPED} section[data-project-id='other']`).count(), 0);
    const saved = await readPreferences(page);
    assert.equal(saved.assignments[projectKey("other")], "crm");
    // 排到目录最后一名之后。
    assert.equal(saved.order.at(-1), projectKey("other"));
    await page.reload();
    await page.waitForSelector(`${UNGROUPED} ${PROJECTS}`, { state: "detached" }).catch(() => {});
    assert.deepEqual(await projectOrder(folderNode(page, "CRM").locator(PROJECTS)), [
      "crm-a",
      "crm-b",
      "other",
    ]);
  } finally {
    await page.context().close();
  }
});

test("DRAG: 拖项目到另一目录的项目旁，按上沿或下沿决定前后", async () => {
  for (const [label, target, offsetY, expected] of [
    ["上沿", "crm-b", -10, ["crm-a", "other", "crm-b"]],
    ["下沿", "crm-a", 10, ["crm-a", "other", "crm-b"]],
  ]) {
    const page = await fx.open(withFolder());
    try {
      await drag(page, projectHandle(page, "other"), projectRow(page, target), offsetY);
      assert.deepEqual(
        await projectOrder(folderNode(page, "CRM").locator(PROJECTS)),
        expected,
        `${label}：other 应排进 CRM 的中间`,
      );
      const saved = await readPreferences(page);
      assert.equal(saved.assignments[projectKey("other")], "crm", label);
      // 归属与全局顺序在同一次写回里一起改。
      assert.equal(
        saved.order.indexOf(projectKey("other")) < saved.order.indexOf(projectKey("crm-b")),
        true,
        label,
      );
    } finally {
      await page.context().close();
    }
  }
});

test("DRAG: 拖项目到「未归类」标题上，移回未归类", async () => {
  const page = await fx.open(withFolder());
  try {
    await drag(
      page,
      projectHandle(page, "crm-a"),
      page.getByTestId("project-folder-ungrouped-row"),
    );
    // 未归类原本有 OTHER 和名称最长的项目，crm-a 移回后是三个。
    assert.equal(await page.locator(`${UNGROUPED} ${PROJECTS}`).count(), 3);
    const saved = await readPreferences(page);
    assert.equal(saved.assignments[projectKey("crm-a")], undefined);
  } finally {
    await page.context().close();
  }
});

test("DRAG: 拖目录到同级目录的上沿，顺序变化并保留，层级不变", async () => {
  const page = await fx.open({
    view: "projects",
    order: [],
    folders: [folder("a", "A", null, { order: 0 }), folder("b", "B", null, { order: 1 })],
  });
  try {
    assert.deepEqual(await folderNames(page), ["A", "B"]);
    await drag(page, folderRow(page, "B"), folderRow(page, "A"), -10);
    assert.deepEqual(await folderNames(page), ["B", "A"]);
    const saved = await readPreferences(page);
    assert.ok(
      saved.folders.find((f) => f.id === "b").order < saved.folders.find((f) => f.id === "a").order,
    );
    assert.ok(saved.folders.every((f) => f.parentId === null));
    await page.reload();
    await page.waitForSelector("[data-testid='project-folder-tree']");
    assert.deepEqual(await folderNames(page), ["B", "A"]);
  } finally {
    await page.context().close();
  }
});

test("DRAG: 拖目录时项目行不是落点，目录不会进入别的目录", async () => {
  const page = await fx.open({
    view: "projects",
    order: [projectKey("crm-a")],
    folders: [folder("a", "A", null, { order: 0 }), folder("b", "B", null, { order: 1 })],
    assignments: { [projectKey("crm-a")]: "b" },
  });
  try {
    const held = await pickUpTo(page, folderRow(page, "A"), projectRow(page, "crm-a"));
    // 拖动中：项目行上没有插入线，B 的标题按位置给出排序提示。
    assert.equal(await projectRow(page, "crm-a").getByTestId("project-drop-indicator").count(), 0);
    assert.equal(await folderRow(page, "B").getAttribute("data-drop-position"), "after");
    // 被拖的目录以浮层跟随指针，标题行在浮层里；原位置的整个子树变成占位。
    const overlay = page.getByTestId("project-folder-drag-overlay");
    await overlay.filter({ hasText: "A" }).waitFor();
    assert.equal(
      await page.locator("[data-folder-id='a']").evaluate((n) => n.style.opacity),
      "0.4",
    );
    await held.drop();
    assert.deepEqual(await folderNames(page), ["B", "A"]);
    const saved = await readPreferences(page);
    assert.ok(saved.folders.every((f) => f.parentId === null));
    assert.deepEqual(saved.assignments, { [projectKey("crm-a")]: "b" });
  } finally {
    await page.context().close();
  }
});

test("DRAG: 同一目录内的项目排序不回归，插入线照常提示", async () => {
  const page = await fx.open(withFolder());
  try {
    const held = await pickUpTo(page, projectHandle(page, "crm-a"), projectRow(page, "crm-b"), 10);
    assert.equal(
      await projectRow(page, "crm-b")
        .getByTestId("project-drop-indicator")
        .getAttribute("data-drop-position"),
      "after",
    );
    await held.drop();
    assert.deepEqual(await projectOrder(folderNode(page, "CRM").locator(PROJECTS)), [
      "crm-b",
      "crm-a",
    ]);
  } finally {
    await page.context().close();
  }
});

test("DRAG: 拖项目到已展开的高目录标题上，落点是标题而不是目录里的项目", async () => {
  const page = await fx.open({
    view: "projects",
    order: [projectKey("crm-a"), projectKey("crm-b"), projectKey("other")],
    folders: [folder("tall", "高目录"), folder("small", "小目录", null, { order: 1 })],
    assignments: { [projectKey("crm-a")]: "tall", [projectKey("crm-b")]: "tall" },
  });
  try {
    const held = await pickUpTo(page, projectHandle(page, "other"), folderRow(page, "小目录"));
    assert.equal(await folderRow(page, "小目录").getAttribute("data-drop-into"), "true");
    await held.drop();
    const saved = await readPreferences(page);
    assert.equal(saved.assignments[projectKey("other")], "small");
    // 目标目录是空的：只改归属，不动全局顺序。
    // 目录树会把偏好里没有记录顺序的项目（名称最长的那个）补到最前面，这是既有规则，与本次拖拽无关。
    assert.deepEqual(saved.order, [
      projectKey("long"),
      projectKey("crm-a"),
      projectKey("crm-b"),
      projectKey("other"),
    ]);
  } finally {
    await page.context().close();
  }
});

test("DRAG: 没有任何目录时，平铺列表的排序照常可用", async () => {
  const page = await fx.open();
  try {
    await drag(page, projectHandle(page, "crm-a"), projectRow(page, "crm-b"), 10);
    assert.deepEqual(
      await projectOrder(
        page.locator("[data-testid='project-folder-tree'] section[data-project-id]"),
      ),
      ["crm-b", "crm-a", "other", "long"],
    );
  } finally {
    await page.context().close();
  }
});
