#!/usr/bin/env bash
# 交付物核对：设计文档 13.1 列的文件都在、六个测试文件已登记进工程门禁、登记表里原有的条目没丢。
#
# 为什么单独一个脚本：这些是「实现有没有交付全」的事实核对，与 smoke-test.sh 的「代码质量」是两件事。
# 放进 smoke-test.sh 会让它既管质量又管交付，而后者只在阶段性验收时才需要跑。
#
# 期望清单与 scripts/engineering-test-files.json 的基线快照都由本脚本自己带：期望清单跟着设计文档 13.1 走，
# 改动两边时要一起改（清单下方注释写明了对应章节）。
#
# 用法：bash plugins/task-board/scripts/check-files.sh
# 兼容 macOS 自带的 bash 3.2：不用 mapfile 与关联数组。
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_DIR="plugins/task-board"
REGISTRY="scripts/engineering-test-files.json"

cd "$SCRIPT_DIR/../../.."

# 设计文档 13.1 的文件清单（含子目录；构建产物 ui/board.html 与 ui/settings.html 也在内，它们入库）。
# 增删文件时同步改 discuss/task-board-plugin-design.md 第 13.1 节。
EXPECTED=(
  ".zcode-plugin/plugin.json"
  "package.json"
  "README.md"
  "vitest.config.ts"
  "core/types.mjs"
  "core/model.mjs"
  "core/reply.mjs"
  "core/normalize.mjs"
  "core/config.mjs"
  "core/inbox.mjs"
  "core/apply.mjs"
  "core/store.mjs"
  "core/config/types.mjs"
  "core/apply/records.mjs"
  "core/apply/validate.mjs"
  "server/index.mjs"
  "server/toolDefs.mjs"
  "server/tools.mjs"
  "server/toolArgs.mjs"
  "server/toolReads.mjs"
  "server/toolWrites.mjs"
  "extension/index.mjs"
  "extension/sessionApi.mjs"
  "extension/scheduler.mjs"
  "extension/tools.mjs"
  "extension/texts.mjs"
  "extension/shared.mjs"
  "extension/scheduler/scan.mjs"
  "extension/scheduler/types.mjs"
  "extension/scheduler/persist.mjs"
  "extension/host/shapes.mjs"
  "extension/host/codec.mjs"
  "extension/host/messages.mjs"
  "extension/tools/inputs.mjs"
  "extension/tools/readers.mjs"
  "extension/tools/edits.mjs"
  "extension/tools/runs.mjs"
  "extension/flows/templates.mjs"
  "extension/flows/ingest.mjs"
  "extension/flows/track.mjs"
  "extension/flows/claim.mjs"
  "extension/flows/notify.mjs"
  "extension/flows/report.mjs"
  "extension/flows/delivery.mjs"
  "extension/flows/refine.mjs"
  "ui/board.template.html"
  "ui/settings.template.html"
  "ui/board.html"
  "ui/settings.html"
  "ui/scripts/common/shared.mjs"
  "ui/scripts/common/normalize.mjs"
  "ui/scripts/common/host.mjs"
  "ui/scripts/common/render.mjs"
  "ui/scripts/common/snapshot.mjs"
  "ui/scripts/board-core.mjs"
  "ui/scripts/board-chrome.mjs"
  "ui/scripts/board-view.mjs"
  "ui/scripts/settings-view.mjs"
  "scripts/smoke-test.sh"
  "scripts/check-files.sh"
  "scripts/build-panels.mjs"
  "scripts/compact-css.mjs"
  "scripts/validate-manifest.mjs"
  "test/helpers.ts"
  "test/core.test.ts"
  "test/server.test.ts"
  "test/sessionApi.test.ts"
  "test/flows.test.ts"
  "test/tools.test.ts"
  "test/e2e-loop.test.ts"
  "test/regressions/regressions.test.ts"
)

# 期望存在的目录：用例按主题拆在里面的子目录。这里只核对目录，不列具体用例文件——
# 拆用例是常态，逐个登记会让本脚本每次都要跟着改（设计文档 13.1 说明同一件事）。
EXPECTED_DIRS=(
  "core/apply"
  "core/config"
  "extension/flows"
  "extension/host"
  "extension/scheduler"
  "extension/tools"
  "test/core"
  "test/flows/claim"
  "test/flows/notify"
  "test/flows/track"
  "test/helpers"
  "test/host-contract"
  "test/regressions"
  "test/server"
  "test/sessionApi"
  "test/tools"
  "ui/scripts/common"
)

# 登记表的基线：改动前 task-board 之外的条目数。核对时不能少于此数，否则说明登记表被改坏了。
# 取法是「当前条目减去 task-board 的条目」与 178 取较大值——178 是本次开发开始前的条数。
MIN_OUTSIDE_ENTRIES=178

FAILED=0

echo "=== 期望的文件都在吗"
MISSING=()
for file in "${EXPECTED[@]}"; do
  if [ ! -e "$PLUGIN_DIR/$file" ]; then
    MISSING+=("$PLUGIN_DIR/$file")
  fi
done
if [ ${#MISSING[@]} -eq 0 ]; then
  echo "通过  期望 ${#EXPECTED[@]} 个文件，全部存在"
else
  FAILED=$((FAILED + 1))
  echo "失败  缺 ${#MISSING[@]} 个："
  for file in "${MISSING[@]}"; do echo "      $file"; done
fi

echo "=== 用例子文件所在的目录都在吗"
# 用例按主题拆成子目录（claim/、notify/、track/…），一个个列进 EXPECTED 的话，每拆一次用例就要改本脚本。
# 所以这里只核对目录存在：目录在，里面的用例文件就由插件的行数门禁与 vitest 负责。
MISSING_DIR=()
for dir in "${EXPECTED_DIRS[@]}"; do
  if [ ! -d "$PLUGIN_DIR/$dir" ]; then
    MISSING_DIR+=("$PLUGIN_DIR/$dir")
  fi
done
if [ ${#MISSING_DIR[@]} -eq 0 ]; then
  echo "通过  期望 ${#EXPECTED_DIRS[@]} 个目录，全部存在"
else
  FAILED=$((FAILED + 1))
  echo "失败  缺 ${#MISSING_DIR[@]} 个："
  for dir in "${MISSING_DIR[@]}"; do echo "      $dir"; done
fi

echo "=== 新测试登记进工程门禁了吗"
UNREGISTERED=()
for name in core server sessionApi flows tools e2e-loop; do
  entry="$PLUGIN_DIR/test/$name.test.ts"
  if ! grep -q "\"$entry\"" "$REGISTRY"; then
    UNREGISTERED+=("$entry")
  fi
done
if [ ${#UNREGISTERED[@]} -eq 0 ]; then
  echo "通过  六个测试文件都已登记"
else
  FAILED=$((FAILED + 1))
  echo "失败  未登记："
  for entry in "${UNREGISTERED[@]}"; do echo "      $entry"; done
fi

echo "=== 登记表里 task-board 之外的条目没少吧"
TOTAL=$(grep -c '"' "$REGISTRY" || true)
INSIDE=$(grep -c "\"$PLUGIN_DIR/" "$REGISTRY" || true)
OUTSIDE=$((TOTAL - INSIDE))
if [ "$OUTSIDE" -ge "$MIN_OUTSIDE_ENTRIES" ]; then
  echo "通过  task-board 之外还有 ${OUTSIDE} 条（不少于 ${MIN_OUTSIDE_ENTRIES}）"
else
  FAILED=$((FAILED + 1))
  echo "失败  task-board 之外只剩 ${OUTSIDE} 条，少于基线 ${MIN_OUTSIDE_ENTRIES}：登记表可能被改坏"
fi

echo
if [ "$FAILED" -eq 0 ]; then
  echo "交付物核对全部通过"
else
  echo "交付物核对有 $FAILED 项未通过"
  exit 1
fi
