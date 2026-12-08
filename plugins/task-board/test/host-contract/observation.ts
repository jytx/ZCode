// 类型桥接：类型检查时，把测试里的 "#session-control/contract/observation" 指到宿主契约的真实导出。
// 运行时不会执行到这里（见 vitest.config.ts 头部「tsc 一侧」）；改路径时与其余四个桥接文件一起改。
export * from "../../../../packages/session-control/src/contract/observation.js";
