import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// 任务看板插件的测试配置：插件不参与宿主构建，测试用独立配置跑（与仓库内其他本地插件一致）。
//
// 为什么要接宿主契约：后面的用例要把 mock 收到的 createSession / sendToSession 入参交给宿主真实的入参 schema
// 校验（discuss/task-board-plugin-design.md 13.8），防止入参形状写错。宿主契约在 session-control 包里，
// 包内与测试里都用子路径导入 "#session-control/contract/…"。子路径导入只认「离导入方最近的 package.json」
// 的 imports 字段，而测试文件离得最近的是本插件的 package.json（实测：不加任何设置时 vitest 报 Cannot find
// module）。同一个前缀要让两个工具各走一条路：
// - vitest（运行时）：用下面的 resolve.alias 把前缀指到契约源码目录，契约文件之间的相互引用也一起命中。
//   只有别名在起作用：别名只覆盖这一个前缀，前缀之外的 "#session-control/…" 会直接报错，不会解析到别处。
// - tsc（类型检查，scripts/smoke-test.sh 按命令行参数跑，没有 tsconfig，给不了 paths）：走 package.json 的
//   imports。映射只声明 "types" 条件，目标是包内的 test/host-contract/*.ts 类型桥接，由桥接整体转出契约
//   源码的真实类型，不是手写的第二份。运行时（Node）不认只有 types 条件的映射：业务代码误写这种导入时
//   tsc 放行、运行时立刻报 ERR_PACKAGE_IMPORT_NOT_DEFINED，不会被带到测试专用的桥接上。
// 契约目录新增文件时：别名不用改；桥接要在 test/host-contract/ 里加一个同名文件。

/** 插件根目录（本文件所在目录）。 */
const PLUGIN_ROOT = fileURLToPath(new URL(".", import.meta.url));
/** 宿主会话契约的源码目录，必须带尾斜杠：find 与 replacement 成对带斜杠，表示「这个目录 → 那个目录」。 */
const SESSION_CONTROL_CONTRACT_DIR = fileURLToPath(
  new URL("../../packages/session-control/src/contract/", import.meta.url),
);

export default defineConfig({
  root: PLUGIN_ROOT,
  resolve: {
    alias: {
      "#session-control/contract/": SESSION_CONTROL_CONTRACT_DIR,
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
