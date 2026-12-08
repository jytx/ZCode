import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// 打包脚本的构建步骤计划必须保持"资源准备、桌面端构建各只跑一次"。
// desktop 的 build 脚本是 prepare:runtime-assets && build:no-runtime-assets，
// 在已单独准备资源后再调 build 会把 agent bundle（zcode-cli + 9 个官方插件 runtime，
// 单轮约 90 秒）重跑一遍，一次完整打包白白多花数分钟。
const { createDesktopBundleBuildPlan } = await import("../scripts/bundle.mjs");

// 本地 Preview 打包脚本是本地私有文件（未纳入仓库），干净 checkout 里不存在。
// 文件在时校验其编排，不在时跳过，避免工程门禁在其它机器上失败。
const previewPackagingScriptPath = resolve(
  import.meta.dirname,
  "../../../scripts/build-desktop-preview.sh",
);
const hasPreviewPackagingScript = existsSync(previewPackagingScriptPath);

describe("桌面打包前的构建步骤计划", () => {
  it("默认只准备一次 runtime 资产，且不再触发重复的准备", () => {
    const plan = createDesktopBundleBuildPlan({ skipPrepare: false, skipBuild: false });

    expect(plan.map((step) => step.args)).toEqual([
      ["prepare:runtime-assets"],
      ["build:no-runtime-assets"],
    ]);
    // desktop 的 build 会再次触发 prepare:runtime-assets，禁止出现在计划里
    expect(plan.some((step) => step.args[0] === "build")).toBe(false);
  });

  it("跳过资源准备时只构建桌面端", () => {
    const plan = createDesktopBundleBuildPlan({ skipPrepare: true, skipBuild: false });

    expect(plan.map((step) => step.args)).toEqual([["build:no-runtime-assets"]]);
  });

  it("跳过桌面端构建时只准备资源", () => {
    const plan = createDesktopBundleBuildPlan({ skipPrepare: false, skipBuild: true });

    expect(plan.map((step) => step.args)).toEqual([["prepare:runtime-assets"]]);
  });

  it("两者都跳过时不执行任何构建步骤", () => {
    expect(createDesktopBundleBuildPlan({ skipPrepare: true, skipBuild: true })).toEqual([]);
  });
});

describe.skipIf(!hasPreviewPackagingScript)("本地 Preview 打包脚本的步骤编排", () => {
  const script = readFileSync(previewPackagingScriptPath, "utf8");

  it("打包阶段复用 bootstrap 产物，跳过重复的资源准备与桌面端构建", () => {
    expect(script).toContain("pnpm bundle:desktop -- --skip-prepare --skip-build");
  });

  it("依赖安装只由 bootstrap 负责，不单独再跑一次 pnpm install", () => {
    expect(script).not.toMatch(/run_step\s+[^\n]*pnpm install/);
    expect(script).toContain("pnpm bootstrap");
  });

  it("目标平台在整个编排中只声明一次", () => {
    expect(script).toContain('export ZCODE_TARGET_OS="mac"');
    expect(script).toContain('export ZCODE_TARGET_ARCH="arm64"');
  });
});
