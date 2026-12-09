import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const entry = "/packages/ui/test/browser/manual-review/pending/project-folder.fixture.tsx";
const projectKey = (id) => JSON.stringify(["local", id]);
const tree = `[data-testid='project-folder-tree']`;
let server, browser, origin;
before(async () => {
  server = await createServer({
    root,
    configFile: false,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "project-folder-fixture",
        configureServer(vite) {
          vite.middlewares.use(async (request, response, next) => {
            if (request.url !== "/fixture") return next();
            response.setHeader("Content-Type", "text/html");
            response.end(
              await vite.transformIndexHtml(
                request.url,
                `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`,
              ),
            );
          });
        },
      },
    ],
    resolve: { alias: { "@": `${root}packages/ui/src` } },
    optimizeDeps: { entries: [entry.slice(1)] },
    server: {
      host: "127.0.0.1",
      port: 19382,
      watch: { ignored: ["**/dist/**", "**/out/**", "**/.e2e*/**"] },
    },
  });
  await server.listen();
  origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ channel: "chrome" });
});
after(async () => {
  await browser?.close();
  await server?.close();
});

/** 打开验收页；saved 是预置的侧栏偏好，用来直接进入已有的目录结构。 */
async function open(saved) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await context.addInitScript((saved) => {
    if (!localStorage.getItem("zcode-project-sidebar-preferences") && saved)
      localStorage.setItem("zcode-project-sidebar-preferences", JSON.stringify(saved));
  }, saved);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await page.goto(`${origin}fixture`);
  await page.waitForSelector(tree);
  return page;
}

const folderNames = (page) =>
  page
    .locator("[data-testid='project-folder-name']")
    .evaluateAll((nodes) => nodes.map((node) => node.textContent));

/** 分组标题行的折叠箭头与项目行的图标，都是 16px 的行首图标槽。 */
const iconLeft = (locator) =>
  locator.evaluate((node) => Math.round(node.getBoundingClientRect().left));
/** 按名称定位目录标题行；行内只有自己的名称，嵌套目录不会互相命中。 */
const folderRow = (page, name) =>
  page
    .locator("[data-testid='project-folder-row']")
    .filter({ has: page.locator(`[data-testid='project-folder-name']:text-is("${name}")`) });
const folderArrow = (page, name) =>
  folderRow(page, name).locator("[data-testid='project-folder-toggle'] svg");
const projectIcon = (page, id) =>
  page.locator(`[data-testid='mock-project'][data-project-id='${id}'] svg`);
/** 等待某个项目行的图标停到指定的横坐标上。 */
const waitProjectIconLeft = (page, id, left) =>
  page.waitForFunction(
    ([id, left]) =>
      Math.round(
        document
          .querySelector(`[data-testid='mock-project'][data-project-id='${id}'] svg`)
          ?.getBoundingClientRect().left,
      ) === left,
    [id, left],
  );

/** 在项目行右键，执行「移动到目录」子菜单里的一项。 */
async function moveTo(page, projectId, menuItem) {
  await page
    .locator(`[data-testid='mock-project'][data-project-id='${projectId}']`)
    .click({ button: "right" });
  await page.getByTestId("project-folder-assign-trigger").hover();
  await page.getByRole("menuitem", { name: menuItem, exact: true }).click();
}

/**
 * 从菜单发起的行内输入（新建子目录、新建目录并移入、重命名），在菜单卸载后焦点要停在输入框上。
 *
 * 菜单项被选中后菜单进入关闭动画，这期间 Radix 会多次转移焦点，紧接着挂载的输入框
 * 会在十毫秒内失焦并被当成提交了空名称。以「菜单已从文档中卸载」为准：此时关闭过程的
 * 焦点转移都已发生，焦点却还在输入框里。
 */
const waitDraftKeepsFocus = (page) =>
  page.waitForFunction(
    () =>
      document.activeElement?.getAttribute("data-testid") === "project-folder-name-input" &&
      !document.querySelector("[role='menu']"),
  );

async function typeFolderName(page, name) {
  const input = page.getByTestId("project-folder-name-input");
  await input.waitFor();
  await input.fill(name);
}

test("FOLDER: 没有目录时项目列表保持平铺，不出现「未归类」分组", async () => {
  const page = await open();
  try {
    assert.equal(await page.getByTestId("project-folder-ungrouped").count(), 0);
    assert.equal(await page.getByTestId("project-folder-node").count(), 0);
    // 平铺时项目行贴着侧栏左缘，只保留行自身的 8px 外边距。
    assert.equal(await iconLeft(projectIcon(page, "other")), 18);
  } finally {
    await page.context().close();
  }
});

test("FOLDER: 新建目录与子目录、按层级缩进、移动项目、折叠与刷新保留", async () => {
  const page = await open();
  try {
    await page.getByTestId("project-folder-new").click();
    await typeFolderName(page, "CRM");
    await page.getByTestId("project-folder-name-input").press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('CRM')");
    // 出现第一个目录后，「未归类」分组才有区分意义。
    assert.equal(await page.getByTestId("project-folder-ungrouped-toggle").count(), 1);

    // 顶层目录的折叠箭头与未缩进项目行的图标同列；目录内项目比目录缩进一级。
    assert.equal(await iconLeft(folderArrow(page, "CRM")), 18);
    assert.equal(await iconLeft(projectIcon(page, "other")), 34);
    // 计数只算直接归属的项目。
    assert.equal(
      await folderRow(page, "CRM").getByTestId("project-folder-count").textContent(),
      "0",
    );

    await page.getByTestId("project-folder-row").first().click({ button: "right" });
    await page.getByTestId("project-folder-new-sub").click();
    await waitDraftKeepsFocus(page);
    await typeFolderName(page, "后端");
    await page.getByTestId("project-folder-name-input").press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('后端')");
    assert.deepEqual(await folderNames(page), ["CRM", "后端"]);
    // 子目录与父目录内的项目同列，都是父目录的下一级。
    assert.equal(await iconLeft(folderArrow(page, "后端")), 34);

    await moveTo(page, "crm-a", "CRM");
    await waitProjectIconLeft(page, "crm-a", 34);

    // 折叠后目录内容隐藏，标题与计数保留。
    await folderRow(page, "CRM").getByTestId("project-folder-toggle").click();
    assert.equal(
      await folderRow(page, "CRM").locator("..").getByTestId("project-folder-content").count(),
      0,
    );
    assert.deepEqual(await folderNames(page), ["CRM"]);

    await page.reload();
    await page.waitForSelector(tree);
    assert.deepEqual(await folderNames(page), ["CRM"]);
    const saved = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("zcode-project-sidebar-preferences") ?? "{}"),
    );
    assert.equal(saved.folders.length, 2);
    assert.equal(saved.folders[0].collapsed, true);
    assert.equal(saved.assignments[projectKey("crm-a")], saved.folders[0].id);

    // 重命名同样由菜单项触发行内输入：菜单卸载后输入框仍持有焦点，改名后才生效。
    await folderRow(page, "CRM").click({ button: "right" });
    await page.getByTestId("project-folder-rename").click();
    await waitDraftKeepsFocus(page);
    await page.getByTestId("project-folder-name-input").fill("CRM-新");
    await page.getByTestId("project-folder-name-input").press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('CRM-新')");
    assert.deepEqual(await folderNames(page), ["CRM-新"]);
  } finally {
    await page.context().close();
  }
});

test("FOLDER: 「新建目录并移入」建成即归类，取消后不残留待移动的项目", async () => {
  const page = await open();
  try {
    await page.getByTestId("project-folder-new").click();
    await typeFolderName(page, "CRM");
    await page.getByTestId("project-folder-name-input").press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('CRM')");

    await moveTo(page, "crm-a", "新建目录并移入");
    await waitDraftKeepsFocus(page);
    await typeFolderName(page, "运维");
    await page.getByTestId("project-folder-name-input").press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('运维')");
    assert.deepEqual(await folderNames(page), ["CRM", "运维"]);
    assert.equal(await iconLeft(projectIcon(page, "crm-a")), 34);
    assert.equal(
      await page
        .locator("[data-testid='project-folder-ungrouped']")
        .locator("[data-testid='mock-project']")
        .count(),
      3,
    );

    // 取消一次「新建目录并移入」，再普通新建目录：之前待移动的项目不能被带进去。
    await moveTo(page, "crm-b", "新建目录并移入");
    await waitDraftKeepsFocus(page);
    await page.getByTestId("project-folder-name-input").press("Escape");
    await page.getByTestId("project-folder-new").click();
    await typeFolderName(page, "临时");
    await page.getByTestId("project-folder-name-input").press("Enter");
    await page.waitForSelector("[data-testid='project-folder-name']:text-is('临时')");
    const saved = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("zcode-project-sidebar-preferences") ?? "{}"),
    );
    assert.deepEqual(Object.keys(saved.assignments), [projectKey("crm-a")]);
  } finally {
    await page.context().close();
  }
});

test("FOLDER: 嵌套超过三级后缩进封顶，目录行与项目行都不再右移", async () => {
  const levels = ["一", "二", "三", "四", "五"];
  const folders = levels.map((name, index) => ({
    id: `f${index}`,
    name,
    parentId: index === 0 ? null : `f${index - 1}`,
    order: 0,
    collapsed: false,
  }));
  const page = await open({
    view: "projects",
    order: [],
    folders,
    assignments: { [projectKey("crm-a")]: "f4" },
  });
  try {
    assert.deepEqual(await folderNames(page), levels);
    const arrows = await Promise.all(levels.map((name) => iconLeft(folderArrow(page, name))));
    assert.deepEqual(arrows, [18, 34, 50, 66, 66]);
    // 第五层目录里的项目与第四层封顶后的位置相同。
    assert.equal(await iconLeft(projectIcon(page, "crm-a")), 66);
  } finally {
    await page.context().close();
  }
});
