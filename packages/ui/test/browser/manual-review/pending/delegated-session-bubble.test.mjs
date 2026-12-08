import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";

// 浏览器验收（会话工具设计 0.16）：子会话气泡的图标即状态。
// 真实链路由桌面 E2E（app-control-delegated-session）覆盖；这里只回答形态问题：
// 四种状态的图标、第二行文字与配色，以及解析不到会话时是否仍然可读。
const root = fileURLToPath(new URL("../../../../../../", import.meta.url));
const entry =
  "/packages/ui/test/browser/manual-review/pending/delegated-session-bubble.fixture.tsx";
// 产物落在桌面端的 E2E 产物目录，与其它浏览器验收一致，重启后仍能翻查截图。
const artifacts = join(root, "packages/desktop/.e2e-artifacts/delegated-session-bubble");
let server;
let browser;
let origin;

before(async () => {
  server = await createServer({
    root,
    configFile: false,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "delegated-session-bubble-fixture",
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
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  origin = server.resolvedUrls.local[0];
  browser = await chromium.launch(
    process.env.CHROME_EXECUTABLE_PATH
      ? { executablePath: process.env.CHROME_EXECUTABLE_PATH }
      : {},
  );
});

after(async () => {
  await browser?.close();
  await server?.close();
});

for (const [width, locale, theme] of [
  [390, "zh-CN", "light"],
  [1200, "en-US", "dark"],
]) {
  test(`delegated session bubble states ${width}/${locale}/${theme}`, async () => {
    await mkdir(artifacts, { recursive: true });
    const page = await browser.newPage({ viewport: { width, height: 1100 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    try {
      await page.goto(`${origin}fixture?${new URLSearchParams({ locale, theme })}`);
      const bubbles = page.getByTestId("delegated-session-bubble");
      await bubbles.first().waitFor();
      assert.equal(await bubbles.count(), 6, "每个状态各一张气泡");

      // 图标即状态：运行中转圈，等审批与等回答是警示色感叹号，已结束是静态气泡，失败是叉。
      const states = await bubbles.evaluateAll((nodes) =>
        nodes.map((node) => ({
          state: node.getAttribute("data-delegated-session-state"),
          clickable: node.tagName.toLowerCase() === "button",
          spinning: Boolean(node.querySelector(".animate-spin")),
          iconColor: node.querySelector("svg")
            ? getComputedStyle(node.querySelector("svg")).color
            : null,
          detail: node.querySelectorAll("span > span")[1]?.textContent ?? "",
        })),
      );
      const byState = new Map(states.map((entry) => [entry.state, entry]));
      assert.equal(byState.get("running")?.spinning, true, "运行中转圈");
      assert.equal(byState.get("idle")?.spinning, false, "已结束不转圈");
      assert.equal(byState.get("permission")?.spinning, false);
      assert.equal(byState.get("userInput")?.spinning, false);
      assert.equal(byState.get("failed")?.spinning, false);
      // 目录树解析不到会话时保持可读但不可点。
      assert.equal(byState.get("unresolved")?.clickable, false, "解析不到时不可点击");
      assert.equal(byState.get("running")?.clickable, true, "解析得到时可点击");
      // 状态词与预览：等处理与失败给状态词，运行中与已结束给预览。
      assert.equal(
        byState.get("permission")?.detail,
        locale === "zh-CN" ? "等待审批" : "Waiting for approval",
      );
      assert.equal(
        byState.get("userInput")?.detail,
        locale === "zh-CN" ? "等待回答" : "Waiting for your answer",
      );
      assert.match(byState.get("idle")?.detail ?? "", /海风急单/);
      // 等处理与失败用警示色与错误色，不用品牌色装饰。
      assert.notEqual(byState.get("permission")?.iconColor, byState.get("idle")?.iconColor);
      assert.deepEqual(errors, []);
      await page.screenshot({ path: join(artifacts, `delegated-session-${width}-${theme}.png`) });
      await writeFile(
        join(artifacts, `delegated-session-${width}-${theme}.json`),
        JSON.stringify(states, null, 2),
      );
    } finally {
      await page.close();
    }
  });
}
