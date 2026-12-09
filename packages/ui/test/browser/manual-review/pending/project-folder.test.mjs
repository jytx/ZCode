import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  TREE,
  folder,
  helpers,
  projectKey,
  readPreferences,
  startFolderFixture,
} from "./project-folder.harness.mjs";

const {
  folderNames,
  folderRow,
  folderArrow,
  projectIcon,
  iconLeft,
  waitProjectIconLeft,
  waitDraftKeepsFocus,
  moveTo,
  typeFolderName,
} = helpers;

let fx;
before(async () => {
  fx = await startFolderFixture(19382);
});
after(async () => {
  await fx?.stop();
});

const NAME_INPUT = "project-folder-name-input";

test("FOLDER: 没有目录时项目列表保持平铺，不出现「未归类」分组", async () => {
  const page = await fx.open();
  try {
    assert.equal(await page.getByTestId("project-folder-ungrouped").count(), 0);
    assert.equal(await page.getByTestId("project-folder-node").count(), 0);
    assert.equal(await page.locator("section[data-project-id]").count(), 4);
    // 平铺时项目行贴着侧栏左缘：8px 行外边距 + 1px 按钮边框 + 10px 内边距。
    assert.equal(await iconLeft(projectIcon(page, "other")), 19);
  } finally {
    await page.context().close();
  }
});

test("FOLDER: 新建目录与子目录、按层级缩进、移动项目、折叠与刷新保留", async () => {
  const page = await fx.open();
  try {
    await page.getByTestId("project-folder-add").click();
    await typeFolderName(page, "CRM");
    await page.getByTestId(NAME_INPUT).press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('CRM')");
    // 出现第一个目录后，「未归类」分组才有区分意义。
    assert.equal(await page.getByTestId("project-folder-ungrouped-toggle").count(), 1);

    // 顶层目录的折叠箭头与未缩进项目行的图标同列；目录内项目比目录缩进一级。
    assert.equal(await iconLeft(folderArrow(page, "CRM")), 19);
    assert.equal(await iconLeft(projectIcon(page, "other")), 35);
    // 计数只算直接归属的项目。
    assert.equal(
      await folderRow(page, "CRM").getByTestId("project-folder-count").textContent(),
      "0",
    );

    await folderRow(page, "CRM").click({ button: "right" });
    await page.getByTestId("project-folder-new-sub").click();
    await waitDraftKeepsFocus(page);
    await typeFolderName(page, "后端");
    await page.getByTestId(NAME_INPUT).press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('后端')");
    assert.deepEqual(await folderNames(page), ["CRM", "后端"]);
    // 子目录与父目录内的项目同列，都是父目录的下一级。
    assert.equal(await iconLeft(folderArrow(page, "后端")), 35);

    await moveTo(page, "crm-a", "CRM");
    await waitProjectIconLeft(page, "crm-a", 35);

    // 折叠后目录内容隐藏，标题与计数保留。
    await folderRow(page, "CRM").getByTestId("project-folder-toggle").click();
    assert.equal(
      await folderRow(page, "CRM").locator("..").getByTestId("project-folder-content").count(),
      0,
    );
    assert.deepEqual(await folderNames(page), ["CRM"]);

    await page.reload();
    await page.waitForSelector(TREE);
    assert.deepEqual(await folderNames(page), ["CRM"]);
    const saved = await readPreferences(page);
    assert.equal(saved.folders.length, 2);
    assert.equal(saved.folders[0].collapsed, true);
    assert.equal(saved.assignments[projectKey("crm-a")], saved.folders[0].id);

    // 重命名同样由菜单项触发行内输入：菜单卸载后输入框仍持有焦点，改名后才生效。
    await folderRow(page, "CRM").click({ button: "right" });
    await page.getByTestId("project-folder-rename").click();
    await waitDraftKeepsFocus(page);
    await page.getByTestId(NAME_INPUT).fill("CRM-新");
    await page.getByTestId(NAME_INPUT).press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('CRM-新')");
    assert.deepEqual(await folderNames(page), ["CRM-新"]);
  } finally {
    await page.context().close();
  }
});

test("FOLDER: 「新建目录并移入」建成即归类，取消后不残留待移动的项目", async () => {
  const page = await fx.open();
  try {
    await page.getByTestId("project-folder-add").click();
    await typeFolderName(page, "CRM");
    await page.getByTestId(NAME_INPUT).press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('CRM')");

    await moveTo(page, "crm-a", "新建目录并移入");
    await waitDraftKeepsFocus(page);
    await typeFolderName(page, "运维");
    await page.getByTestId(NAME_INPUT).press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('运维')");
    assert.deepEqual(await folderNames(page), ["CRM", "运维"]);
    assert.equal(await iconLeft(projectIcon(page, "crm-a")), 35);
    assert.equal(
      await page
        .locator("[data-testid='project-folder-ungrouped'] section[data-project-id]")
        .count(),
      3,
    );

    // 取消一次「新建目录并移入」，再普通新建目录：之前待移动的项目不能被带进去。
    await moveTo(page, "crm-b", "新建目录并移入");
    await waitDraftKeepsFocus(page);
    await page.getByTestId(NAME_INPUT).press("Escape");
    await page.getByTestId("project-folder-add").click();
    await typeFolderName(page, "临时");
    await page.getByTestId(NAME_INPUT).press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('临时')");
    const saved = await readPreferences(page);
    assert.deepEqual(Object.keys(saved.assignments), [projectKey("crm-a")]);
  } finally {
    await page.context().close();
  }
});

test("FOLDER: 目录计数含子目录里的项目，父目录显示这一支的总数", async () => {
  // A / B / C 三层，C 下两个项目：A 与 B 都应显示 2，C 显示 2。
  const page = await fx.open({
    view: "projects",
    order: [],
    folders: [folder("a", "A", null, {}), folder("b", "B", "a", {}), folder("c", "C", "b", {})],
    assignments: { [projectKey("crm-a")]: "c", [projectKey("crm-b")]: "c" },
  });
  try {
    assert.equal(await folderRow(page, "A").getByTestId("project-folder-count").textContent(), "2");
    assert.equal(await folderRow(page, "B").getByTestId("project-folder-count").textContent(), "2");
    assert.equal(await folderRow(page, "C").getByTestId("project-folder-count").textContent(), "2");
  } finally {
    await page.context().close();
  }
});

test("FOLDER: 嵌套超过三级后缩进封顶，目录行与项目行都不再右移", async () => {
  const levels = ["一", "二", "三", "四", "五"];
  const page = await fx.open({
    view: "projects",
    order: [],
    folders: levels.map((name, index) =>
      folder(`f${index}`, name, index === 0 ? null : `f${index - 1}`, {}),
    ),
    assignments: { [projectKey("crm-a")]: "f4" },
  });
  try {
    assert.deepEqual(await folderNames(page), levels);
    const arrows = await Promise.all(levels.map((name) => iconLeft(folderArrow(page, name))));
    assert.deepEqual(arrows, [19, 35, 51, 67, 67]);
    // 第五层目录里的项目与第四层封顶后的位置相同。
    assert.equal(await iconLeft(projectIcon(page, "crm-a")), 67);
  } finally {
    await page.context().close();
  }
});
