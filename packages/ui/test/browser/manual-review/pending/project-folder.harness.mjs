import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const entry = "/packages/ui/test/browser/manual-review/pending/project-folder.fixture.tsx";
export const projectKey = (id) => JSON.stringify(["local", id]);
export const TREE = "[data-testid='project-folder-tree']";
/** 目录夹具：id、名称、父目录；order 由调用方按需要给出。 */
export const folder = (id, name, parentId = null, extra = {}) => ({
  id,
  name,
  parentId,
  order: 0,
  collapsed: false,
  ...extra,
});

/** 启动验收页与浏览器。每个测试文件用各自的端口，便于并行运行。 */
export async function startFolderFixture(port) {
  const server = await createServer({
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
                `<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`,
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
      port,
      watch: { ignored: ["**/dist/**", "**/out/**", "**/.e2e*/**"] },
    },
  });
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  const browser = await chromium.launch({ channel: "chrome" });
  return {
    /** 打开验收页；saved 是预置的侧栏偏好，用来直接进入已有的目录结构。 */
    async open(saved) {
      const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
      await context.addInitScript((saved) => {
        if (!localStorage.getItem("zcode-project-sidebar-preferences") && saved)
          localStorage.setItem("zcode-project-sidebar-preferences", JSON.stringify(saved));
      }, saved);
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      await page.goto(`${origin}fixture`);
      await page.waitForSelector(TREE);
      return page;
    },
    async stop() {
      await browser.close();
      await server.close();
    },
  };
}

/** 读某个页面的侧栏偏好。 */
export const readPreferences = (page) =>
  page.evaluate(() =>
    JSON.parse(localStorage.getItem("zcode-project-sidebar-preferences") ?? "{}"),
  );

const folderNames = (page) =>
  page
    .locator("[data-testid='project-folder-name']")
    .evaluateAll((nodes) => nodes.map((node) => node.textContent));

/** 顶层目录的名字，按显示顺序；嵌套的子目录不在其中。 */
const topLevelFolderNames = (page) =>
  page
    .locator("[data-testid='project-folder-tree'] > [data-testid='project-folder-node']")
    .evaluateAll((nodes) =>
      nodes.map(
        (node) => node.querySelector("[data-testid='project-folder-name']")?.textContent ?? "",
      ),
    );

/** 按名称定位目录标题行；行内只有自己的名称，嵌套目录不会互相命中。 */
const folderRow = (page, name) =>
  page
    .locator("[data-testid='project-folder-row']")
    .filter({ has: page.locator(`[data-testid='project-folder-name']:text-is("${name}")`) });
/** 标题行的父元素就是目录节点，包含它的子目录与项目。 */
const folderNode = (page, name) => folderRow(page, name).locator("..");
const folderArrow = (page, name) =>
  folderRow(page, name).locator("[data-testid='project-folder-toggle'] svg");
/** 真实项目行：ProjectNode 的根元素带 data-project-id。 */
const projectRow = (page, id) => page.locator(`section[data-project-id='${id}']`);
/** 项目行的拖拽手柄与标题按钮。 */
const projectHandle = (page, id) =>
  projectRow(page, id).locator("[data-testid='virtual-project-toggle']");
const projectIcon = (page, id) => projectHandle(page, id).locator("svg").first();
const iconLeft = (locator) =>
  locator.evaluate((node) => Math.round(node.getBoundingClientRect().left));
/** 同一个容器里项目行的先后顺序。 */
const projectOrder = (locator) =>
  locator.evaluateAll((nodes) => nodes.map((node) => node.dataset.projectId));

/** 等待某个项目行的图标停到指定的横坐标上。 */
const waitProjectIconLeft = (page, id, left) =>
  page.waitForFunction(
    ([id, left]) =>
      Math.round(
        document
          .querySelector(
            `section[data-project-id='${id}'] [data-testid='virtual-project-toggle'] svg`,
          )
          ?.getBoundingClientRect().left,
      ) === left,
    [id, left],
  );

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

/** 在项目行右键，执行「移动到目录」子菜单里的一项。 */
async function moveTo(page, projectId, menuItem) {
  await projectRow(page, projectId).locator("[data-testid='virtual-project-row']").click({
    button: "right",
  });
  await page.getByTestId("project-folder-assign-trigger").hover();
  await page.getByRole("menuitem", { name: menuItem, exact: true }).click();
}

async function typeFolderName(page, name) {
  const input = page.getByTestId("project-folder-name-input");
  await input.waitFor();
  await input.fill(name);
}

/**
 * 抓起一个元素拖到另一个元素上，不松手。
 *
 * 先移动超过拖拽库 6px 的激活阈值，再移到目标中心附近；offsetY 为负靠近上沿，为正靠近下沿。
 * 返回放下与取消两个动作，便于在松手前检查拖动中的落点提示。
 */
async function pickUpTo(page, from, to, offsetY = 0) {
  const source = await from.boundingBox();
  const target = await to.boundingBox();
  const startX = source.x + source.width / 2;
  const startY = source.y + source.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 8, startY + 8, { steps: 3 });
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2 + offsetY, {
    steps: 12,
  });
  // 等碰撞检测与落点提示渲染完成。
  await page.waitForTimeout(200);
  return {
    async drop() {
      await page.mouse.up();
      await page.waitForTimeout(120);
    },
  };
}

/** 拖到目标上并松手。 */
async function drag(page, from, to, offsetY = 0) {
  await (await pickUpTo(page, from, to, offsetY)).drop();
  await page.waitForTimeout(80);
}

export const helpers = {
  folderNames,
  topLevelFolderNames,
  folderRow,
  folderNode,
  folderArrow,
  projectRow,
  projectHandle,
  projectIcon,
  iconLeft,
  projectOrder,
  waitProjectIconLeft,
  waitDraftKeepsFocus,
  moveTo,
  typeFolderName,
  pickUpTo,
  drag,
};
