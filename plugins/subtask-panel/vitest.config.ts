import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// 插件自带测试：插件不参与宿主构建，测试用独立配置跑。
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: { include: ["test/**/*.test.ts"] },
});
