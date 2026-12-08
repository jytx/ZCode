// 回归用例：评审指出的缺陷，每一条对应一个已修复的行为。
//
// 放在 test/regressions/ 而不是各流程的用例目录里：这些用例按「缺陷」组织，与流程目录按「模块」组织不同；
// 单独一个目录也让它们在工程门禁里一眼能找到（regressions.test.ts 是入口，已登记进 scripts/engineering-test-files.json）。
//
// 每条用例都写明：修复前是什么样（为什么会坏），修复后断言什么。

import "./ingestOrderCases.js";
import "./claimIdempotencyCases.js";
import "./sessionReadCases.js";
import "./reportIdempotencyCases.js";
import "./claimingCrashCases.js";
import "./claimReportCases.js";
import "./uiCases.js";
