import { registerSidePaneWidthCases } from "./side-pane-width-motion.cases.mjs";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const entry = "/packages/ui/test/browser/manual-review/pending/side-pane-plugin-menu.fixture.tsx";
const surfaces = ["hello", "canvas", "development"].map((id) => ({
  id,
  pluginId: `${id}@example`,
  pluginName: id,
  title: {
    en: id === "hello" ? "Hello panel" : "Canvas",
    "zh-CN": id === "hello" ? "Hello 面板" : "画布",
  },
  server: `plugin:${id}:server`,
  resourceUri: `ui://${id}/panel.html`,
}));
const catalog = (entries, installed = true, enabled = true) => ({
  plugins: installed
    ? entries.map((surface) => ({
        id: surface.pluginId,
        name: surface.pluginName,
        marketplace: surface.pluginId.split("@")[1],
        enabled,
        uiSurfaces: [surface],
      }))
    : [],
  availablePlugins: entries.map((surface) => ({
    id: surface.pluginId,
    name: surface.pluginName,
    marketplace: surface.pluginId.split("@")[1],
    installed,
  })),
  marketplaces: [],
  installedPlugins: [],
  restorableBuiltins: [],
  diagnostics: [],
});
const add = "[data-side-pane-add-tab-trigger]";
const activeLauncher = '[role="tabpanel"][data-state="active"]';
const newTabItems = `${activeLauncher} [data-side-pane-open-tab-item^="plugin-ui:"]`;
const launcherItems = '[data-side-pane-open-tab-item^="plugin-ui:"]';
// 安装态与排序都会改变展示位置，条目一律按插件与面板身份定位，不依赖列表索引。
const itemId = (surface) => `plugin-ui:${surface.pluginId}/${surface.id}`;
const itemSelector = (selector, surface) =>
  `${selector}[data-side-pane-open-tab-item="${itemId(surface)}"]`;
const readItemIds = (page, selector) =>
  page
    .locator(selector)
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-side-pane-open-tab-item")));
// 只关心"哪些条目出现"的断言做集合比较；顺序由专门的排序用例覆盖。
const readItemIdsSorted = async (page, selector) => (await readItemIds(page, selector)).sort();
let server, browser, origin;

before(async () => {
  server = await createServer({
    root,
    configFile: false,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "plugin-menu-fixture",
        configureServer(vite) {
          vite.middlewares.use(async (req, res, next) => {
            if (!req.url?.startsWith("/fixture?")) return next();
            res.setHeader("Content-Type", "text/html");
            res.end(
              await vite.transformIndexHtml(
                req.url,
                `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`,
              ),
            );
          });
        },
      },
    ],
    resolve: { alias: { "@": `${root}packages/ui/src` } },
    optimizeDeps: { entries: [entry.slice(1)] },
    server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
  });
  await server.listen();
  origin = server.resolvedUrls.local[0];
  browser = await chromium.launch(
    process.env.CHROME_EXECUTABLE_PATH
      ? { executablePath: process.env.CHROME_EXECUTABLE_PATH }
      : { channel: "chrome" },
  );
});
after(async () => {
  await Promise.all([
    browser?.close().then(() => console.info("Fixture browser closed")),
    server?.close().then(() => console.info("Fixture server closed")),
  ]);
});

registerSidePaneWidthCases(
  () => browser,
  () => origin,
);

for (const [width, locale, theme] of [
  [1200, "en-US", "light"],
  [390, "zh-CN", "dark"],
]) {
  test(`SPT-E2E-007 ${width}/${locale}/${theme}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(120000);
    const errors = [];
    const scopes = [];
    let configRequests = 0;
    page.on("pageerror", (error) => errors.push(error.message));
    const query = `locale=${locale}&theme=${theme}${width < 500 ? "&mobile=1" : ""}`;
    await page.route("**/surfaces", (route) => {
      scopes.push(route.request().postDataJSON());
      return route.fulfill({ json: surfaces });
    });
    await page.route("**/client-config", (route) => {
      // 启动页不再读取推荐名单；命中即说明仍有多余读取。
      configRequests++;
      return route.fulfill({ json: { code: 0, data: { configs: {} } } });
    });
    const catalogGate = Promise.withResolvers();
    const catalogStarted = Promise.withResolvers();
    await page.route("**/catalog", async (route) => {
      catalogStarted.resolve();
      await catalogGate.promise;
      return route.fulfill({ json: catalog(surfaces) });
    });
    const read = (id) => page.getByTestId(id).textContent().then(JSON.parse);
    try {
      await page.goto(`${origin}fixture?${query}`, { waitUntil: "domcontentloaded" });
      await catalogStarted.promise;
      await page.getByTestId("side-pane-ui-loading").waitFor();
      assert.equal(await page.getByTestId("side-pane-ui-empty").count(), 0);
      const loadingArtifacts = join(tmpdir(), "zcode-side-pane-plugin-menu");
      await mkdir(loadingArtifacts, { recursive: true });
      await page.screenshot({ path: join(loadingArtifacts, `loading-${width}-${theme}.png`) });
      catalogGate.resolve();
      // 只列已安装且带面板的插件；列表不依赖推荐名单，development 同样出现。
      await page.locator(launcherItems).first().waitFor();
      assert.deepEqual(await readItemIdsSorted(page, launcherItems), surfaces.map(itemId).sort());
      assert.equal(await page.getByTestId("side-pane-plugin-market").count(), 1);
      const artifacts = join(tmpdir(), "zcode-side-pane-plugin-menu");
      await mkdir(artifacts, { recursive: true });
      // 空态启动页与原型对照：横向行、短分割线、UI 插件区。
      await page.screenshot({ path: join(artifacts, `launcher-${width}-${locale}-${theme}.png`) });
      await page.locator(itemSelector(launcherItems, surfaces[0])).click();
      await page.waitForFunction(
        () => JSON.parse(document.querySelector('[data-testid="request"]').textContent) !== null,
      );
      const expected = {
        parentSessionId: "session-fixture",
        surfaceId: "hello",
        serverName: "plugin:hello:server",
        pluginId: "hello@example",
        resourceUri: "ui://hello/panel.html",
        title: locale === "zh-CN" ? "Hello 面板" : "Hello panel",
        workspacePath: "/workspace/example",
        workspaceIdentity: "fixture-workspace",
        remoteSessionId: null,
      };
      assert.deepEqual(await read("request"), expected);
      await page.getByTestId("show-tabs").click();
      await page.locator(add).click();
      await page.locator(newTabItems).first().waitFor();
      assert.deepEqual(await readItemIdsSorted(page, newTabItems), surfaces.map(itemId).sort());
      // 启动页高度随已安装插件数增长，内容多时纵向滚动；这里只断言面板横向完整落在窗口内、不被裁切。
      // 抽屉滑入动画期间横向边界会越出窗口，等它稳定后再量。
      await page.waitForFunction((selector) => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return Boolean(box && box.x >= 0 && box.right <= innerWidth);
      }, activeLauncher);
      const box = await page.locator(activeLauncher).boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
      await page.screenshot({ path: join(artifacts, `${width}-${locale}-${theme}.png`) });
      await page.locator(itemSelector(newTabItems, surfaces[0])).click();
      await page.locator(activeLauncher).waitFor();
      assert.deepEqual(await read("request"), expected);
      assert.equal((await read("opened")).tabs.length, 1);
      // 原菜单方向键合同已移除；新标签页启动行使用原生按钮的 Tab/Enter。
      await page.locator(add).focus();
      await page.keyboard.press("Enter");
      await page.locator(newTabItems).nth(1).waitFor();
      // 条目按名称排序为 canvas、development、hello；从中间一项反向 Tab 应落在首项。
      await page.locator(newTabItems).nth(1).focus();
      await page.keyboard.press("Shift+Tab");
      assert.equal(
        await page
          .locator(newTabItems)
          .first()
          .evaluate((element) => element === document.activeElement),
        true,
      );
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () =>
          JSON.parse(document.querySelector('[data-testid="request"]').textContent)?.surfaceId ===
          "canvas",
      );
      assert.equal((await read("request")).surfaceId, "canvas");
      assert.equal((await read("opened")).tabs.length, 2);
      assert.ok(scopes.every((scope) => scope.workspaceIdentity === "fixture-workspace"));
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      // 启动页没有安装入口；已安装未启用的条目点「启用」，成功后必须另点打开。
      let enabled = false;
      const mutations = [];
      await page.unroute("**/catalog");
      await page.route("**/catalog", (route) =>
        route.fulfill({ json: catalog(surfaces, true, enabled) }),
      );
      await page.route("**/enable", (route) => {
        mutations.push(route.request().postDataJSON());
        enabled = true;
        return route.fulfill({ json: { enabled: true, diagnostics: [] } });
      });
      await page.goto(`${origin}fixture?${query}`);
      const enable = locale === "zh-CN" ? "启用" : "Enable";
      const open = locale === "zh-CN" ? "打开" : "Open";
      const idle = page.locator(itemSelector(launcherItems, surfaces[0]));
      await idle.getByText(enable, { exact: true }).waitFor();
      assert.equal(await page.locator(launcherItems).count(), surfaces.length);
      await page.screenshot({
        path: join(artifacts, `disabled-${width}-${locale}-${theme}.png`),
      });
      await idle.click();
      await idle.getByText(open, { exact: true }).waitFor();
      assert.equal(await read("request"), null);
      assert.equal(mutations.length, 1);
      assert.equal(mutations[0].pluginId, surfaces[0].pluginId);
      assert.equal(mutations[0].enabled, true);
      assert.equal(mutations[0].scope, "workspace");
      await idle.click();
      await page.waitForFunction(
        () => JSON.parse(document.querySelector('[data-testid="request"]').textContent) !== null,
      );
      assert.equal((await read("request")).pluginId, surfaces[0].pluginId);
      // 未安装的目录条目不再出现；没有已安装应用插件时显示空态并保留市场入口。
      await page.unroute("**/catalog");
      await page.route("**/catalog", (route) => route.fulfill({ json: catalog(surfaces, false) }));
      await page.goto(`${origin}fixture?${query}`);
      await page.getByTestId("side-pane-ui-empty").waitFor();
      assert.equal(await page.locator(launcherItems).count(), 0);
      assert.equal(await page.getByTestId("side-pane-plugin-market").count(), 1);
      assert.match(
        await page.getByTestId("side-pane-ui-empty").innerText(),
        locale === "zh-CN" ? /已安装/ : /installed/i,
      );
      // 「部署」面板在启动页已有内置入口，应用插件区不重复列出。
      const sites = {
        id: "deploy",
        pluginId: "zcode-site@zcode-plugins-official",
        pluginName: "zcode-site",
        title: { en: "Sites", "zh-CN": "部署" },
        server: "plugin:zcode-site:server",
        resourceUri: "ui://zcode-site/panel.html",
      };
      await page.unroute("**/catalog");
      await page.route("**/catalog", (route) =>
        route.fulfill({ json: catalog([sites, ...surfaces]) }),
      );
      await page.goto(`${origin}fixture?${query}`);
      await page.locator(launcherItems).first().waitFor();
      assert.deepEqual(await readItemIdsSorted(page, launcherItems), surfaces.map(itemId).sort());
      // 手机覆盖层没有正式会话入口，桌面宽度下内置「部署」入口仍在。
      assert.equal(
        await page.locator('[data-side-pane-open-tab-item="sites"]').count(),
        width < 500 ? 0 : 1,
      );
      for (const mode of ["draft", "noHost", "noBridge"]) {
        let calls = 0;
        await page.unroute("**/surfaces");
        await page.route("**/surfaces", (route) => {
          calls++;
          return route.fulfill({ json: [] });
        });
        await page.goto(`${origin}fixture?${query}&existing=1&${mode}=1`);
        await page.locator(add).click();
        await page.locator(activeLauncher).waitFor();
        assert.equal(await page.locator(newTabItems).count(), 0, mode);
        if (mode === "draft") {
          assert.equal(
            await page.locator('[data-testid="side-pane-ui-recommendations"]').count(),
            0,
          );
          assert.equal(await page.locator('[data-testid="side-pane-plugin-market"]').count(), 0);
        }
        assert.equal(calls, 0, mode);
      }
      // 整个流程都没有读取推荐名单。
      assert.equal(configRequests, 0);
      assert.deepEqual(errors, []);
    } catch (error) {
      const launcherBox = await page
        .locator(activeLauncher)
        .boundingBox()
        .catch(() => null);
      const diagnostic = `${String(error)}; pageErrors=${JSON.stringify(errors)}; viewport=${width}x800; launcherBox=${JSON.stringify(launcherBox)}; body=${(await page.locator("body").innerText()).slice(0, 1500)}`;
      console.error(diagnostic);
      throw new Error(diagnostic, { cause: error });
    } finally {
      await page.close();
    }
  });
}

test("cold new-tab launcher shows skeleton until catalog settles", async () => {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const gate = Promise.withResolvers();
  try {
    await page.route("**/catalog", async (route) => {
      await gate.promise;
      return route.fulfill({ json: catalog(surfaces) });
    });
    await page.goto(`${origin}fixture?existing=1`);
    await page.locator(add).click();
    await page.getByTestId("side-pane-ui-loading").waitFor();
    assert.equal(await page.getByTestId("side-pane-ui-empty").count(), 0);
    gate.resolve();
    await page.getByTestId("side-pane-ui-loading").waitFor({ state: "hidden" });
    assert.deepEqual(await readItemIdsSorted(page, newTabItems), surfaces.map(itemId).sort());
  } finally {
    gate.resolve();
    await page.close();
  }
});

test("SPT-E2E-007 same-plugin surfaces share progress and respect reduced motion", async () => {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const gate = Promise.withResolvers();
  const details = { ...surfaces[0], id: "details" };
  let enabled = false;
  let enableCalls = 0;
  try {
    await page.route("**/catalog", (route) => {
      // hello 的两个面板都未启用；canvas 已启用，用来证明进度只归属被操作的插件。
      const result = catalog([surfaces[1]]);
      const disabled = catalog([surfaces[0]], true, enabled);
      disabled.plugins[0].uiSurfaces = [surfaces[0], details];
      result.plugins.push(...disabled.plugins);
      result.availablePlugins.push(...disabled.availablePlugins);
      return route.fulfill({ json: result });
    });
    await page.route("**/enable", async (route) => {
      enableCalls++;
      await gate.promise;
      enabled = true;
      return route.fulfill({ json: { enabled: true, diagnostics: [] } });
    });
    await page.goto(`${origin}fixture?locale=en-US&theme=light`);
    const items = page.locator(launcherItems);
    await page.locator(itemSelector(launcherItems, surfaces[0])).getByText("Enable").waitFor();
    await page.locator(itemSelector(launcherItems, surfaces[0])).click();
    const spinners = items.getByTestId("side-pane-plugin-progress");
    await spinners.nth(1).waitFor();
    assert.equal(await spinners.count(), 2);
    const canvas = page.locator(itemSelector(launcherItems, surfaces[1]));
    assert.equal(await canvas.getByText("Open", { exact: true }).count(), 1);
    assert.equal(await canvas.getByTestId("side-pane-plugin-progress").count(), 0);
    assert.deepEqual(
      await items.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("aria-busy")),
      ),
      [null, "true", "true"],
    );
    assert.equal(enableCalls, 1);
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await spinners.first().isVisible(), true);
    assert.equal(
      await spinners.first().evaluate((element) => getComputedStyle(element).animationName),
      "none",
    );
    gate.resolve();
    await page.locator(itemSelector(launcherItems, surfaces[0])).getByText("Open").waitFor();
    await page.locator(itemSelector(launcherItems, details)).getByText("Open").waitFor();
    assert.equal(await spinners.count(), 0);
    assert.equal(await page.getByTestId("request").textContent(), "null");
  } finally {
    gate.resolve();
    await page.close();
  }
});

for (const [width, locale, theme] of [
  [1200, "en-US", "light"],
  [390, "zh-CN", "dark"],
]) {
  for (const existing of [false, true]) {
    test(`SPT-E2E-007 progress enable/${existing ? "new-tab" : "empty"}/${width}`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(15000);
      const gates = [Promise.withResolvers(), Promise.withResolvers()];
      const attempts = [];
      const errors = [];
      // 三个插件都已安装；development 已启用，hello 与 canvas 等待启用。
      const enabled = surfaces.map((_, index) => index === 2);
      const action = locale === "zh-CN" ? "启用" : "Enable";
      const loading = locale === "zh-CN" ? "加载中..." : "Loading...";
      const open = locale === "zh-CN" ? "打开" : "Open";
      const readCatalog = () => ({
        ...catalog([], false, false),
        plugins: surfaces.flatMap(
          (surface, index) => catalog([surface], true, enabled[index]).plugins,
        ),
        availablePlugins: surfaces.flatMap(
          (surface, index) => catalog([surface], true, enabled[index]).availablePlugins,
        ),
      });
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/surfaces", (route) => route.fulfill({ json: surfaces }));
      await page.route("**/catalog", (route) => route.fulfill({ json: readCatalog() }));
      await page.route("**/enable", async (route) => {
        const attempt = attempts.length;
        attempts.push(route.request().postDataJSON());
        await gates[attempt].promise;
        if (attempt === 0) return route.fulfill({ status: 503 });
        enabled[1] = true;
        return route.fulfill({ json: { diagnostics: [] } });
      });
      const selector = existing ? newTabItems : launcherItems;
      const items = page.locator(selector);
      const item = (index) => page.locator(itemSelector(selector, surfaces[index]));
      const waitIdle = () =>
        page.waitForFunction(
          (selector) =>
            [...document.querySelectorAll(selector)].every((element) => !element.disabled),
          selector,
        );
      const assertProgress = async (index) => {
        await item(index).getByText(loading, { exact: true }).waitFor();
        assert.equal(await items.getByText(loading, { exact: true }).count(), 1);
        const spinner = item(index).getByTestId("side-pane-plugin-progress");
        assert.equal(await spinner.count(), 1, "操作中的插件应有加载图标");
        assert.equal(await spinner.isVisible(), true);
        assert.notEqual(
          await spinner.evaluate((element) => getComputedStyle(element).animationName),
          "none",
        );
        assert.equal(await items.getByTestId("side-pane-plugin-progress").count(), 1);
        assert.equal(await item(index).getAttribute("aria-busy"), "true");
        assert.equal(await page.locator(`${selector}[aria-busy="true"]`).count(), 1);
        assert.equal(
          await item(1 - index)
            .getByText(action, { exact: true })
            .count(),
          1,
        );
        assert.equal(await item(2).getByText(open, { exact: true }).count(), 1);
        assert.deepEqual(
          await Promise.all([0, 1, 2].map((index) => item(index).isDisabled())),
          [0, 1, 2].map((candidate) => candidate === index),
        );
      };
      try {
        const query = `locale=${locale}&theme=${theme}${width < 500 ? "&mobile=1" : ""}${existing ? "&existing=1" : ""}`;
        await page.goto(`${origin}fixture?${query}`, { waitUntil: "domcontentloaded" });
        if (existing) await page.locator(add).click();
        await item(0).getByText(action, { exact: true }).waitFor();
        await item(0).click();
        await assertProgress(0);
        assert.equal(attempts.length, 1);
        assert.equal(attempts[0].scope, "workspace");
        gates[0].resolve();
        await waitIdle();
        await item(0).getByText(action, { exact: true }).waitFor();
        assert.equal(await items.getByTestId("side-pane-plugin-progress").count(), 0);
        assert.equal(await page.locator(`${selector}[aria-busy="true"]`).count(), 0);

        // 失败后换另一个插件重试，防止进度归属残留在第一次点击的插件上。
        await item(1).click();
        await assertProgress(1);
        assert.equal(attempts.length, 2);
        const artifacts = join(tmpdir(), "zcode-side-pane-plugin-menu");
        await mkdir(artifacts, { recursive: true });
        await page.screenshot({
          path: join(artifacts, `progress-enable-${existing}-${width}-${theme}.png`),
        });
        gates[1].resolve();
        await waitIdle();
        await item(1).getByText(open, { exact: true }).waitFor();
        assert.equal(await items.getByText(loading, { exact: true }).count(), 0);
        assert.equal(await items.getByTestId("side-pane-plugin-progress").count(), 0);
        assert.equal(await page.locator(`${selector}[aria-busy="true"]`).count(), 0);
        assert.equal(await item(0).getByText(action, { exact: true }).count(), 1);
        assert.equal(await page.getByTestId("request").textContent(), "null");
        assert.deepEqual(errors, []);
      } finally {
        gates.forEach((gate) => gate.resolve());
        await page.close();
      }
    });
  }
}

for (const [width, locale, theme] of [
  [1200, "en-US", "light"],
  [390, "zh-CN", "dark"],
]) {
  test(`SPT-E2E-007 installed only, install order and community tag ${width}/${locale}/${theme}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(120000);
    const entries = ["alpha", "new", "community", "official", "personal"].map((name) => ({
      ...surfaces[0],
      id: name,
      pluginName: name,
      pluginId: `${name}@${name === "personal" ? "example" : "zcode-plugins-official"}`,
      title: { en: name, "zh-CN": name },
    }));
    const [alpha, fresh, community, official, personal] = entries;
    const sourceByPluginId = new Map([
      [alpha.pluginId, "cache"],
      [community.pluginId, "cache"],
      [official.pluginId, "official"],
      [personal.pluginId, "inline"],
    ]);
    const snapshot = catalog(entries);
    snapshot.plugins = snapshot.plugins
      .filter((item) => item.id !== fresh.pluginId)
      .map((item) => ({
        ...item,
        source: sourceByPluginId.get(item.id),
        // 暂停（当前项目未启用）仍算已安装，照常列出。
        enabled: item.id !== community.pluginId,
      }));
    snapshot.installedPlugins = [
      { id: alpha.pluginId, installedAt: "2026-12-01T00:00:00.000Z" },
      { id: community.pluginId, installedAt: "2026-11-01T00:00:00.000Z" },
    ];
    snapshot.availablePlugins = snapshot.availablePlugins.map((item) => ({
      ...item,
      installed: item.id !== fresh.pluginId,
      listing: {
        publisherType: [community.pluginId, personal.pluginId].includes(item.id)
          ? "community"
          : "official",
        displayName: `${item.name} description`,
      },
    }));
    await page.route("**/catalog", (route) => route.fulfill({ json: snapshot }));
    try {
      await page.goto(
        `${origin}fixture?locale=${locale}&theme=${theme}${width < 500 ? "&mobile=1" : ""}`,
      );
      const rows = page.locator(launcherItems);
      await rows.first().waitFor();
      // 用户安装的在前且最近安装的在前；本地声明、缺安装时间的沉到本组末尾；内置随后按名称。
      assert.deepEqual(
        await readItemIds(page, launcherItems),
        [alpha, community, personal, official].map(itemId),
      );
      const action = locale === "zh-CN" ? "启用" : "Enable";
      const communityRow = page.locator(itemSelector(launcherItems, community));
      assert.equal(await communityRow.getByText(action, { exact: true }).count(), 1);
      const tag = locale === "zh-CN" ? "社区" : "Community";
      assert.equal(await rows.getByText(tag, { exact: true }).count(), 1);
      const badge = communityRow.getByText(tag, { exact: true });
      assert.equal(await badge.isVisible(), true);
      const description = communityRow.getByText("community description", { exact: true });
      const badgeBox = await badge.boundingBox();
      const descriptionBox = await description.boundingBox();
      assert.ok(badgeBox.x + badgeBox.width <= descriptionBox.x);
      const artifacts = join(tmpdir(), "zcode-side-pane-plugin-menu");
      await mkdir(artifacts, { recursive: true });
      await page.screenshot({ path: join(artifacts, `community-${width}-${locale}-${theme}.png`) });
    } finally {
      await page.close();
    }
  });
}
