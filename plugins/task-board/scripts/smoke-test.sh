#!/usr/bin/env bash
# 任务看板插件的测试入口：构建页面 → 行数与文件数门禁 → 语法检查 → 类型检查 → 清单校验 → Lint → 插件测试 → 工程门禁。
#
# 用法：bash plugins/task-board/scripts/smoke-test.sh
#
# - Node 版本以仓库根 mise.toml 的 [tools] node 为准（当前 24.14.0）：依次找 mise 的安装目录、
  nvm 的同名目录，都没有时退回 nvm 的 24.18.0；PATH 里默认的 node 是 22，不用它；
# - 门禁遍历插件目录下除 node_modules、.git 之外的文件：.mjs/.ts/.html/.sh/.json 单文件不超过 300 行
#   （ui/board.html 与 ui/settings.html 是构建产物，不计行数），每层目录的文件不超过 8 个（子目录不计入文件数）；
# - 类型检查借用仓库的 TypeScript，对扩展入口、MCP 入口、core 与测试文件做类型检查（JSDoc 强类型），不落盘配置；
# - 各步依赖的文件尚不存在时打印「跳过:…」并继续，末尾汇总，文件齐全后同一步对它们真正生效。
#   构建、清单校验两个脚本内部同样打印并统计自己的跳过项。
#   依赖的工具（TypeScript、tsx、oxlint、vitest）缺失不算「尚未写出」：直接报错退出，也不替用户安装依赖；
# - 全程日志写入仓库 logs/task-board/smoke-test.log。
#
# 兼容 macOS 自带的 bash 3.2：不用 mapfile 与关联数组；空数组不直接展开（set -u 下会报未绑定变量）；
# 变量后面紧跟中文时要写成 ${变量}（3.2 会把中文字符的首字节当成变量名的一部分）。
# 文件清单按行分隔保存在变量里：项目文件名不含换行。
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# 脚本在 <仓库根>/plugins/task-board/scripts/ 下，向上三层才是仓库根（工具与日志都以它为基准）。
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
cd "$REPO_ROOT"

# 路径都写成相对仓库根的形式：命令在这里执行，日志与报错里也是相对路径。
PLUGIN_DIR="plugins/task-board"
LOG_DIR="logs/task-board"
LOG_FILE="$LOG_DIR/smoke-test.log"
TSC="node_modules/typescript/bin/tsc"
TSX="node_modules/.bin/tsx"
OXLINT="node_modules/.bin/oxlint"
VITEST="node_modules/.bin/vitest"
ENGINEERING_REGISTRY="scripts/engineering-test-files.json"

# 门禁上限（设计文档 13.2）。
MAX_LINES=300
MAX_FILES_PER_DIR=8

# 环境准备：Node 版本以仓库根 mise.toml 的 [tools] node 为准（仓库 AGENTS.md 的要求）。
# 本机没装那一版时退回 FALLBACK_NODE_VERSION，但必须明确告知「用的不是 mise.toml 那一版」：
# 静默换一个相近的版本，会让「在别的机器上跑出不同结果」这类问题极难查。
MISE_NODE_VERSION="$(sed -n 's/^node = "\(.*\)"/\1/p' "$REPO_ROOT/mise.toml" | head -1)"
if [ -z "$MISE_NODE_VERSION" ]; then
  echo "[错误] $REPO_ROOT/mise.toml 里读不到 node 版本" >&2
  exit 1
fi
# 兜底版本只在本机缺 mise.toml 那一版时用，且要能找到才用；找不到就报错，不静默继续。
FALLBACK_NODE_VERSION="24.18.0"
NODE_BIN=""
for candidate in \
  "$HOME/.local/share/mise/installs/node/$MISE_NODE_VERSION/bin" \
  "$HOME/.nvm/versions/node/v$MISE_NODE_VERSION/bin"; do
  if [ -x "$candidate/node" ]; then
    NODE_BIN="$candidate"
    break
  fi
done
if [ -z "$NODE_BIN" ]; then
  for candidate in \
    "$HOME/.local/share/mise/installs/node/$FALLBACK_NODE_VERSION/bin" \
    "$HOME/.nvm/versions/node/v$FALLBACK_NODE_VERSION/bin"; do
    if [ -x "$candidate/node" ]; then
      NODE_BIN="$candidate"
      echo "[告警] 本机没有 mise.toml 要求的 Node ${MISE_NODE_VERSION}，改用 ${FALLBACK_NODE_VERSION}（${NODE_BIN}）。版本不同可能让检查结果与 CI 不一致。" >&2
      break
    fi
  done
fi
if [ -z "$NODE_BIN" ]; then
  echo "[错误] 未找到 Node ${MISE_NODE_VERSION}，兜底的 ${FALLBACK_NODE_VERSION} 也没有。试过：mise 安装目录、nvm 的 v${MISE_NODE_VERSION} 与 v${FALLBACK_NODE_VERSION}。请先安装其中任意一个。" >&2
  exit 1
fi
export PATH="$NODE_BIN:$PATH"

mkdir -p "$LOG_DIR"
for tool in "$TSC" "$TSX" "$OXLINT" "$VITEST"; do
  if [ ! -e "$tool" ]; then
    echo "[错误] 未找到仓库的 ${tool}，请先在仓库根目录安装依赖" >&2
    exit 1
  fi
done

# 运行期状态：当前步骤名（失败时标进日志）、门禁违规数、全部跳过项。
STEP=""
VIOLATIONS=0
SKIPPED=()

# 打印步骤标题，并记下当前步骤名：某一步失败时，ERR 陷阱据此在日志里标出是哪一步。
step() {
  STEP="$1"
  echo "--- $1"
}

# 记一条跳过（依赖的文件尚不存在）：当场打印，并留到末尾汇总，避免检查被静默跳过。
skip() {
  echo "跳过:$1"
  SKIPPED+=("$1")
}

# 在插件目录里 find，但不进入 node_modules 与 .git（vitest 缓存、版本库都不参与门禁与检查）。
# 用法：find_in_plugin <find 的其余条件>，结果为路径列表。
find_in_plugin() {
  find "$PLUGIN_DIR" \( -name node_modules -o -name .git \) -prune -o "$@" -print
}

# 门禁一：源文件单文件不超过 MAX_LINES 行。构建产物 ui/board.html、ui/settings.html 不计（模板加内联脚本的结果）。
gate_line_counts() {
  local file rel lines
  while IFS= read -r file; do
    rel="${file#"$PLUGIN_DIR"/}"
    case "$rel" in
      ui/board.html | ui/settings.html) echo "  （构建产物，不计行数）$rel" ;;
      *.mjs | *.ts | *.html | *.sh | *.json)
        lines="$(wc -l < "$file" | tr -d ' ')"
        echo "  ${lines} 行  $rel"
        if [ "$lines" -gt "$MAX_LINES" ]; then
          echo "[失败] $rel 有 $lines 行，超过 $MAX_LINES 行上限"
          VIOLATIONS=$((VIOLATIONS + 1))
        fi
        ;;
    esac
  done <<< "$FILE_LIST"
}

# 门禁二：每层目录的文件不超过 MAX_FILES_PER_DIR 个，子目录不计入文件数。
# .DS_Store 是 macOS 的目录元数据，已被 .gitignore 忽略，不算插件文件。
gate_dir_file_counts() {
  local dir suffix count
  while IFS= read -r dir; do
    suffix="${dir#"$PLUGIN_DIR"}"
    count="$(find "$dir" -maxdepth 1 -type f -not -name .DS_Store | wc -l | tr -d ' ')"
    echo "  ${count} 个文件  ${PLUGIN_DIR}${suffix}/"
    if [ "$count" -gt "$MAX_FILES_PER_DIR" ]; then
      echo "[失败] ${PLUGIN_DIR}${suffix}/ 下有 $count 个文件，超过 $MAX_FILES_PER_DIR 个（子目录不计）"
      VIOLATIONS=$((VIOLATIONS + 1))
    fi
  done <<< "$DIR_LIST"
}

# 从工程门禁登记表里取以插件测试目录开头的条目，一行一个。
read_engineering_files() {
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const list = JSON.parse(readFileSync(process.argv[1], "utf8"));
    if (!Array.isArray(list)) {
      console.error("工程门禁登记表必须是 JSON 数组");
      process.exit(2);
    }
    for (const item of list) {
      if (typeof item === "string" && item.startsWith(`${process.argv[2]}/`)) console.log(item);
    }
  ' -- "$ENGINEERING_REGISTRY" "$PLUGIN_DIR/test"
}

{
  trap 'echo "[失败] 在「${STEP}」一步中断（退出码 $?）"' ERR
  echo "[$(date '+%F %T')] task-board 测试开始（Node $(node --version)）"

  step "构建页面（scripts/build-panels.mjs）"
  if [ -f "$PLUGIN_DIR/scripts/build-panels.mjs" ]; then
    # 先把模板里被 oxfmt 展开的 CSS 压回紧凑风格：oxfmt 会把每条声明拆成一行，
    # 两个模板会因此从 123 / 149 行涨到 400 行以上，越过行数门禁。模板不能拆文件
    # （沙箱只服务一个 HTML），所以构建前先压回去。脚本内部会校验「压缩前后去空白一致」。
    if [ -f "$PLUGIN_DIR/scripts/compact-css.mjs" ]; then
      node "$PLUGIN_DIR/scripts/compact-css.mjs" "$PLUGIN_DIR/ui/board.template.html" "$PLUGIN_DIR/ui/settings.template.html"
    fi
    node "$PLUGIN_DIR/scripts/build-panels.mjs"
  else
    skip "scripts/build-panels.mjs 尚不存在，页面未构建"
  fi

  step "行数与文件数门禁（源文件 ≤$MAX_LINES 行、每层目录 ≤$MAX_FILES_PER_DIR 个文件，产物不计行数）"
  # 先取好清单再检查：find 自身出错时命令替换失败，脚本在这里退出，不会因为清单为空而通过。
  FILE_LIST="$(find_in_plugin -type f | sort)"
  DIR_LIST="$(find_in_plugin -type d | sort)"
  gate_line_counts
  gate_dir_file_counts
  # 两类违规都列全之后才判定，不在第一项违规处停下。
  if [ "$VIOLATIONS" -gt 0 ]; then
    echo "[失败] 门禁共 $VIOLATIONS 项违规（逐项见上）"
    exit 1
  fi

  step "语法检查（所有 .mjs）"
  SYNTAX_LIST="$(find_in_plugin -type f -name '*.mjs' | sort)"
  if [ -z "$SYNTAX_LIST" ]; then
    skip "没有 .mjs 文件"
  else
    while IFS= read -r file; do
      echo "  node --check $file"
      node --check "$file"
    done <<< "$SYNTAX_LIST"
  fi

  step "类型检查（类型按 JSDoc 严格表达 + strict）"
  tsc_files=()
  for rel in extension/index.mjs server/index.mjs; do
    if [ -f "$PLUGIN_DIR/$rel" ]; then
      tsc_files+=("$PLUGIN_DIR/$rel")
    else
      skip "类型检查未覆盖 ${rel}（尚不存在）"
    fi
  done
  # 通配符没有命中时 bash 保留字面量，下面的 -f 判断为假，于是记为跳过。
  # 覆盖面：core 的纯逻辑、扩展与 MCP 的入口、测试（含 test/ 下的子目录）、页面脚本（设计文档 13.1 的清单）。
  for file in "$PLUGIN_DIR"/core/*.mjs "$PLUGIN_DIR"/test/*.ts "$PLUGIN_DIR"/test/*/*.ts \
    "$PLUGIN_DIR"/ui/scripts/*.mjs "$PLUGIN_DIR"/ui/scripts/common/*.mjs; do
    if [ -f "$file" ]; then
      tsc_files+=("$file")
    else
      skip "类型检查未覆盖 ${file#"$PLUGIN_DIR"/}（尚不存在）"
    fi
  done
  if [ "${#tsc_files[@]}" -eq 0 ]; then
    skip "类型检查：没有已存在的文件"
  else
    echo "  检查 ${#tsc_files[@]} 个文件"
    node "$TSC" --noEmit --allowJs --checkJs --strict \
      --target es2022 --module nodenext --moduleResolution nodenext --skipLibCheck --types node \
      "${tsc_files[@]}"
  fi

  # scripts/ 下的两个脚本单独查：validate-manifest.mjs 以 .ts 扩展名导入仓库源码，
  # 只有 --allowImportingTsExtensions 才放行（它与 noEmit 一起用是允许的）。
  script_files=()
  for file in "$PLUGIN_DIR"/scripts/*.mjs; do
    if [ -f "$file" ]; then
      script_files+=("$file")
    else
      skip "类型检查未覆盖 ${file#"$PLUGIN_DIR"/}（尚不存在）"
    fi
  done
  if [ "${#script_files[@]}" -gt 0 ]; then
    echo "  检查 ${#script_files[@]} 个脚本"
    node "$TSC" --noEmit --allowJs --checkJs --strict --allowImportingTsExtensions \
      --target es2022 --module nodenext --moduleResolution nodenext --skipLibCheck --types node \
      "${script_files[@]}"
  fi

  step "清单校验（宿主的清单校验代码）"
  if [ -f "$PLUGIN_DIR/scripts/validate-manifest.mjs" ]; then
    "$TSX" "$PLUGIN_DIR/scripts/validate-manifest.mjs"
  else
    skip "scripts/validate-manifest.mjs 尚不存在，清单未校验"
  fi

  step "Lint（oxlint，零告警零错误）"
  # oxlint 默认只有 error 才返回非零；--deny-warnings 让 warning 同样导致失败。
  "$OXLINT" --deny-warnings "$PLUGIN_DIR"

  step "插件测试（vitest）"
  # test/ 目录都还没有时按「没有测试文件」处理；目录在而 find 出错照常让脚本失败，不当成「还没写」。
  test_files=""
  if [ -d "$PLUGIN_DIR/test" ]; then
    test_files="$(find "$PLUGIN_DIR/test" -name '*.test.ts' -print)"
  fi
  if [ ! -f "$PLUGIN_DIR/vitest.config.ts" ]; then
    skip "vitest.config.ts 尚不存在，插件测试未运行"
  elif [ -z "$test_files" ]; then
    skip "test/ 下还没有 *.test.ts，插件测试未运行"
  else
    node "$VITEST" run --config "$PLUGIN_DIR/vitest.config.ts"
  fi

  step "工程门禁（pnpm test:engineering）"
  if [ ! -f "$ENGINEERING_REGISTRY" ]; then
    echo "[失败] 找不到 $ENGINEERING_REGISTRY"
    exit 1
  fi
  # 先赋值再逐行读：读登记表失败时命令替换返回非零，脚本在这里退出，不会落到「测试尚未登记」。
  registered="$(read_engineering_files)"
  engineering_files=()
  while IFS= read -r line; do
    if [ -n "$line" ]; then engineering_files+=("$line"); fi
  done <<< "$registered"
  if [ "${#engineering_files[@]}" -eq 0 ]; then
    skip "测试尚未登记"
  else
    if ! command -v pnpm >/dev/null; then
      echo "[失败] 未找到 pnpm，无法运行 pnpm test:engineering"
      exit 1
    fi
    pnpm test:engineering "${engineering_files[@]}"
  fi

  echo "[$(date '+%F %T')] 全部通过"
  if [ "${#SKIPPED[@]}" -eq 0 ]; then
    echo "没有跳过项：每一步都真正检查过"
  else
    echo "跳过 ${#SKIPPED[@]} 处（依赖的文件尚不存在，未检查；文件齐全后同一步自动生效）："
    for item in ${SKIPPED[@]+"${SKIPPED[@]}"}; do echo "  - $item"; done
  fi
} 2>&1 | tee "$LOG_FILE"
