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

const { folderNames, rowExpanded, toggleAll, toggleAllLabel, waitToggleAllLabel, typeFolderName } =
  helpers;

let fx;
before(async () => {
  fx = await startFolderFixture(19384);
});
after(async () => {
  await fx?.stop();
});

const NAME_INPUT = "project-folder-name-input";
const ROWS = "section[data-project-id]";
const UNGROUPED = "[data-testid='project-folder-ungrouped']";
/** 带一个目录的预置数据：CRM 含 crm-a、crm-b，其余未归类。extra 叠在它上面。 */
const withFolder = (extra) => ({
  view: "projects",
  order: [projectKey("crm-a"), projectKey("crm-b"), projectKey("other")],
  folders: [folder("crm", "CRM", null, {})],
  assignments: { [projectKey("crm-a")]: "crm", [projectKey("crm-b")]: "crm" },
  ...extra,
});

test("EXPAND: 目录与未归类全部折叠、项目行仍展开时，按钮显示「展开全部项目」并能看见变化", async () => {
  // 按钮若只看项目行，这里就会显示「收起全部项目」：可项目行全在折叠的分组里，点了界面上什么都不会变。
  const rowsExpanded = Object.fromEntries(
    ["crm-a", "crm-b", "other", "long"].map((id) => [projectKey(id), true]),
  );
  const page = await fx.open(
    withFolder({
      folders: [folder("crm", "CRM", null, { collapsed: true })],
      ungroupedCollapsed: true,
      expanded: rowsExpanded,
    }),
  );
  try {
    assert.equal(await toggleAllLabel(page), "展开全部项目");
    assert.equal(await page.locator(ROWS).count(), 0);

    // 目录、未归类分组与项目行一起展开。
    await toggleAll(page).click();
    await waitToggleAllLabel(page, "收起全部项目");
    assert.deepEqual(await folderNames(page), ["CRM"]);
    assert.equal(await page.locator(ROWS).count(), 4);
    assert.equal(await rowExpanded(page, "crm-a"), "true");
    assert.equal(await rowExpanded(page, "other"), "true");

    // 再点一次一起收起，三样状态在同一次写回里。
    await toggleAll(page).click();
    await waitToggleAllLabel(page, "展开全部项目");
    assert.equal(await page.locator(ROWS).count(), 0);
    const saved = await readPreferences(page);
    assert.equal(saved.folders[0].collapsed, true);
    assert.equal(saved.ungroupedCollapsed, true);
    assert.ok(Object.values(saved.expanded).every((value) => value === false));

    // 「未归类」的折叠状态现在也保留：刷新后不会自己展开。
    await page.reload();
    await page.waitForSelector(TREE);
    assert.equal(await toggleAllLabel(page), "展开全部项目");
    assert.equal(await page.locator(ROWS).count(), 0);
  } finally {
    await page.context().close();
  }
});

test("EXPAND: 目录与未归类分组都展开时收起全部；未归类也可以单独折叠并保留", async () => {
  const page = await fx.open(withFolder());
  try {
    // 未归类分组可以单独折叠，刷新后保持。
    await page.getByTestId("project-folder-ungrouped-toggle").click();
    assert.equal(await page.locator(`${UNGROUPED} ${ROWS}`).count(), 0);
    await page.reload();
    await page.waitForSelector(TREE);
    assert.equal(await page.locator(`${UNGROUPED} ${ROWS}`).count(), 0);

    // 项目行都是收起的，但目录展开着：界面上仍有看得见的展开内容。
    assert.equal(await toggleAllLabel(page), "收起全部项目");
    await toggleAll(page).click();
    await waitToggleAllLabel(page, "展开全部项目");
    assert.equal(await page.locator(ROWS).count(), 0);
    const saved = await readPreferences(page);
    assert.equal(saved.folders[0].collapsed, true);
    assert.equal(saved.ungroupedCollapsed, true);
  } finally {
    await page.context().close();
  }
});

test("EXPAND: 没有任何目录时按钮只影响项目行，不留下未归类分组的折叠状态", async () => {
  const page = await fx.open();
  try {
    assert.equal(await toggleAllLabel(page), "展开全部项目");
    assert.equal(await rowExpanded(page, "crm-a"), "false");
    await toggleAll(page).click();
    await waitToggleAllLabel(page, "收起全部项目");
    assert.equal(await rowExpanded(page, "crm-a"), "true");
    await toggleAll(page).click();
    await waitToggleAllLabel(page, "展开全部项目");
    assert.equal(await rowExpanded(page, "crm-a"), "false");
    // 没有任何目录时不显示「未归类」标题：这次收起不能让它的折叠状态残留。
    assert.equal((await readPreferences(page)).ungroupedCollapsed, false);

    // 之后新建目录，未归类的项目照常显示，不会像是消失了。
    await page.getByTestId("project-folder-add").click();
    await typeFolderName(page, "CRM");
    await page.getByTestId(NAME_INPUT).press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('CRM')");
    assert.equal(await page.locator(ROWS).count(), 4);
  } finally {
    await page.context().close();
  }
});
