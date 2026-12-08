# ZCode SaaS 版与开源版功能比对

> 比对时间：2026-12-08。SaaS 侧取本机安装的 ZCode 4.1.2（构建号 4.1.2.11125，macOS arm64）；开源侧取上游 `main`（`82a618d4`，v4.2.0，2026-12-07）。
> 本文只做事实比对，每条结论附证据位置并给出定性：**完整 / 部分 / 占位 / 缺失**。

## 一、结论速览

开源仓库基本等于官方客户端的完整源码：桌面端、Web、远端服务、Agent CLI 与运行时、17 个内置插件都在，且版本与 SaaS 包一致。**真正被替换或摘除的功能代码只有两项**：

| 被处理的能力                     | SaaS 4.1.2                                   | 开源 v4.2.0                                        | 定性   |
| -------------------------------- | -------------------------------------------- | -------------------------------------------------- | ------ |
| **Computer Use（原生桌面操控）** | 可用，随包带 125 MB 的签名 Helper            | 运行时被占位包替换，调用固定返回“本构建不可用”     | 占位   |
| **请求安全 / 人机验证**          | 可用，接入阿里云验证码                        | 5 个目录整体替换为空实现                           | 占位   |
| 遥测与监控上报                   | 默认开启（ARMS RUM、事件上报、Agent 链路追踪） | 未配置即全部关闭                                   | 缺失   |
| 自动更新                         | 正式版默认开启                               | 默认关闭，打包应用也不接受自定义更新源             | 缺失   |
| 代码签名与公证流水线             | Developer ID 签名（未公证）                   | 需自备证书；Windows 签名脚本未导出                 | 缺失   |

除此之外的差异来自两处，都不算“阉割”：

- **官方服务端不在仓库里**。账号、套餐支付、模型网关、插件市场、分享、闲时任务、手机远控 relay 等的客户端代码是全的，但服务端在内部仓库 `zcode/zcode-server`（`docs/off-peak-task/spec.md:20`），开源只能自部署“远端工作区服务”（`packages/server`、`packages/zcode-server-cli`）。
- **版本先后**。开源 v4.2.0 比 SaaS 4.1.2 晚约一周，是下一版的源码快照，反而多出若干尚未发布的新功能，见第六节。

## 二、比对对象与方法

- 官方更新日志（`https://zcode.z.ai/cn/changelog`）最新条目为 4.1.2，发布于 2026-12-01，其后没有 4.2.0 条目。因此“开源多出来的内容”多数是 4.2.0 的新功能，不是开源专属。
- SaaS 侧是压缩后的构建产物，只能判断“某个依赖、端点、文案、通道是否还存在”，不能逐行比对逻辑。
- 用了五条互相独立的证据线，结论一致：

| 证据线                         | SaaS         | 开源          | 仅 SaaS 有                  | 仅开源有 |
| ------------------------------ | ------------ | ------------- | --------------------------- | -------- |
| 桌面端依赖包（`app.asar`）     | 897 个       | 锁文件 2044 个 | 4 个（全是 sharp）          | —        |
| 应用自身产物中的网络主机       | 74 个        | 900 个        | 27 个（功能性 7 个）        | —        |
| 界面文案键                     | 8311 个      | 8028 个       | 340 个（功能性 6 条）       | 57 个    |
| `PlatformChannels` 通道        | 347 个可见   | 353 个        | 0 个                        | 6 个     |
| `zcode:` 前缀标识              | 194 个        | 232 个        | 0 个                        | 38 个    |
| kebab-case 标识（非渲染层）    | 1260 个       | 6693 个       | 55 个（功能性 16 个）       | —        |

“功能性”一列是逐条看过上下文后剩下的，其余是 Firefox 偏好名、主题色、第三方库的文档链接与词汇、埋点动作名等噪声。五条线里“仅 SaaS 有”的功能性内容全部落在 Computer Use、请求安全验证、遥测端点与测试环境端点上，没有出现第三类功能。

## 三、被替换或摘除的功能代码

### 3.1 Computer Use

**SaaS 侧形态**

- `ZCode.app/Contents/Resources/cua-helper/` 下带一个 125 MB 的 `ZCode Computer Use.app`（主程序约 107 MB，另有 libvips 与 `ax_native.node`），构建号为 `pipeline-356087-1452eca4`。
- 插件 `computer-use` 0.6.6 随包自带 `koffi`、`sharp` 等原生依赖；桌面依赖里多出的 4 个包全是 `sharp` 及其平台包。
- 工作方式（开源文档仍有描述）：不注册独立 MCP，模型通过 `node_repl` 的 `js` 工具使用 `agent.computerUse`，请求经本地桥路由到 Host，再交给签名的 Helper 进程，由它持有辅助功能与屏幕录制权限（`docs/cua-permission-broker/zcode-cua-permission-broker.md:7-18`）。正式版在支持的桌面平台默认启用，Helper 首次使用时从应用包内安装，不从网络下载（同文件 `:28-32`）。

**开源侧形态**

- `packages/zcode-cua` 是占位包：`index.js:1-14` 的 `createComputerUseRuntime` 固定返回 `Computer Use is not available in this build.`；`package.json:68` 声明 `zcodeCuaPlaceholder: true`；broker 各入口全部拒绝。
- 打包时检测到占位包就跳过 Helper 的随包与校验（`packages/desktop/electron-builder.config.js:82`）。
- CLI 单文件构建同样不内置 Computer Use（`apps/zcode-cli/packages/cli/scripts/sea-cua-runtime-assets.mjs:18`）。
- 官方说明：`NOTICE.md:24`、`apps/zcode-cli/docs/usage/README.md:29-31`、`docs/desktop/computer-use-producer-detection.md:5-23`、`docs/testing/opensource-export-validation.md:11-12`。
- 仓库里没有的东西：Helper 应用本体、`packages/desktop/bundled-cua-helper/`、以及构建 Helper 的脚本。
- 保留的外壳：插件目录 `apps/zcode-cli/packages/zcode-cua-plugin/`（清单、技能文档、`computer-use-client.mjs`）、对话里的调用展示组件 `packages/ui/src/ToolCallBlocks/renderers/cua.tsx`、桌面侧权限引导通道都在，`computer-use` 插件也仍可从官方市场安装（`apps/zcode-cli/packages/bootstrap/src/plugins.ts:449`），只是运行到一半返回不可用。

**定性：占位。** 外壳完整，运行时缺失，且无法从仓库构建补齐。Browser Use 是独立能力，不受影响。

### 3.2 请求安全 / 人机验证（`request-security-edition`）

**SaaS 侧形态**

- 渲染层动态加载阿里云验证码 SDK（`o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js`），场景配置由服务端下发。
- 用途有两类：模型请求的安全验证（原因枚举为 `model-request` 与 `captcha-retry`，存在错误码 `coding_plan_security_verification_required`），以及套餐手动领取。
- 相关文案：`manualClaimPlan.claim.failure.captcha`、`chat.captcha.verifyFailed`、`chat.error.action.retryCaptcha` 等。

**开源侧形态**

五个目录被整体替换为空实现，契约保留、行为清空（`docs/testing/opensource-export-validation.md:33`）：

| 位置                                                     | 空实现表现                                                                 |
| -------------------------------------------------------- | -------------------------------------------------------------------------- |
| `packages/shared/src/request-security-edition/policy.ts` | 敏感头列表为空，`isRequestSecurityFailure` 恒为 `false`（`:1-7`）           |
| `packages/shared/src/request-security-edition/verification-policy.ts` | `requiresRequestVerification` 恒为 `false`（`:34`）；交互开关为 `false`（`:54`） |
| `packages/ui/src/request-security-edition/errors.ts`    | 恢复动作为 `null`（`:16`）；验证码弹层选择器为空（`:21`）                   |
| `packages/ui/src/request-security-edition/claim.ts`     | 不做预热，领取前的验证直接返回空结果                                       |
| `apps/zcode-cli/packages/adapters/src/model/request-security-edition/recovery.ts` | 被拒后不重试（`extraAttempts` 为 0，`:6-8`）                       |

开源源码（非测试）中检索不到 `captcha`、`captcha-retry`、`security_verification_required` 任何一处。

**定性：占位。**

**影响（待验证）**：用开源构建登录官方 Coding Plan 账号时，如果网关要求安全验证，客户端无法完成验证，请求可能被拒；开源保留了被拒提示文案（`packages/ui/src/request-security-edition/messages.ts`）。具体在哪些账号或风控场景下触发由服务端决定，本次未能验证。

## 四、未随开源导出的构建期与流水线内容

这些不是功能代码，但决定了“自己构建出来的版本开箱是什么样”。

| 内容                 | SaaS 的做法                                             | 开源的做法                                                                 | 证据                                                    |
| -------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------- |
| ARMS RUM、事件上报数仓 | 端点在构建时固化为字面量，默认上报                      | 未配置即关闭：RUM 以 `enable: false` 初始化，事件在发送前直接返回          | `docs/desktop/build-time-optional-capabilities.md:5-11` |
| Agent 链路追踪       | 打包时注入阿里云 OTLP 端点，服务名 `zcode-cli-agent`    | 未注入                                                                 | 同上 `:36`                                              |
| 自动更新             | 正式版默认开启                                          | `enabled` 需要 `ZCODE_PRODUCT_FLAVOR === "production" && ZCODE_AUTO_UPDATE_ENABLED`，后者默认为 false | `packages/desktop/src/main/index.ts:2816`、`NOTICE.md:52` |
| 私有默认配置         | `config/private/build-defaults.json` 提供上述端点       | 该文件只在内部仓库，开源导出不包含                                         | `build-time-optional-capabilities.md:19`                |
| macOS 签名与公证     | Developer ID 签名，`notarize: false`，实测未公证        | 需自备证书并设 `ZCODE_ENABLE_MAC_SIGN=1`（`electron-builder.config.js:78`） | 本机 `spctl` 评估结果                                   |
| Windows 签名脚本     | `scripts/sign-windows.ps1`                               | 打包配置仍引用它（`electron-builder.config.js:607`），但文件未导出         | 仓库文件存在性检查                                      |
| 内部依赖镜像         | 默认主机写为 `studio.zcode-ai.com`                      | `DEFAULT_INTRANET_MACHINE_HOST = ""`（`scripts/intranetDefaults.mjs:3`）；运行时代码不引用这些常量 | 仓库检索                                                |
| 测试环境端点         | 内置 `ZCODE_ENV=test` 的 `zcode.chatglm.site` 等域名    | 只保留生产端点 `https://zcode.z.ai`（`packages/shared/src/zcodeEndpoint.ts:3`） | 包内常量与仓库检索                                      |

说明两点：

- 上一行“测试环境端点”曾被我误判为“国内专线”，看选择逻辑后确认它只在 `ZCODE_ENV=test` 时启用，生产环境两边都连 `zcode.z.ai`。
- 自己构建的开源版本“不上报、不自动更新”，对注重隐私或内网使用的场景是优点；代价是没有更新通道，需要手工升级。

## 五、依赖官方服务端的能力

开源仓库只含客户端。以下能力的客户端入口在开源里都在（SaaS 的 347 个 IPC 通道、194 个 `zcode:` 标识在开源源码里全部存在），但服务端是闭源的，开源构建仍会照常访问官方服务（`NOTICE.md:34-55` 的业务用途表）：

账号登录与 OAuth、套餐 / 订单 / 支付 / 额度、Coding Plan 模型网关转发、提供商目录与业务配置下发、插件市场、会话分享、反馈工单、闲时任务、手机远控 relay、Bots（Telegram / 飞书）、营销触达与奖励中心、更新清单、遥测接收端。

需要注意的原文：

- “服务方法存在不代表各发行形态均有可用购买界面”（`NOTICE.md:38`）。
- “不承诺提供官方产品的全部功能及活动政策”（`NOTICE.md:72`）。

开源可以自部署的是 `packages/server`（`@zcode/server`）与 `packages/zcode-server-cli`，即“远端工作区 / Web 访问”服务，不是 SaaS 的业务后端。

**定性：客户端完整，服务端缺失。**

## 六、开源比 SaaS 多出来的内容

- 源码树里多一个 `superpowers-plugin` 5.1.0（SaaS 包里没有），但 4.2.0 打包时不随包携带（`packages/desktop/scripts/prepare-agent-node-bundle.mjs:322` 注明已改为按需安装），自建包里同样没有。
- v4.2.0 尚未发布的新功能（SaaS 4.1.2 里没有对应文案、通道或标识）：
  - Git 分支对比（`git.branchComparison.*` 共 17 条文案）
  - Coding Plan 点数购买与额度提醒（`codingPlan.credits.*`、`chat.quota.*`）
  - Bots 存储恢复（`bots.storageRecovery.*`）
  - Google 模型接口格式选项（`settings.modelProvider.apiFormat.title.google*`）
  - 白板、代码评论、网页元素、PPTX 元素引用加入对话（`zcode:*-add-to-chat` 系列）
  - 数据目录迁移（`zcode:update-data-base-dir` 等 3 个通道），另有关闭套餐、读取系统语言标签、打开附件路径各 1 个通道
- 内置服务商配置 `config/provider/zcode-builtin.json`：开源 `revision = 53`，SaaS 为 `47`，开源更新。

## 七、核实后确认一致的项目

| 项目                   | 结果                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------- |
| 内置插件版本           | 17 个完全一致：android-emulator 0.1.3、browser-use 0.5.3、design 0.8.0、documents 0.2.10、image-search 0.1.1、ios-simulator 0.1.0、node-repl-host 0.7.2、pdf 0.2.11、plugin-creator 0.1.1、presentations 0.2.10、restore-legacy-sessions 0.1.0、skill-creator 0.1.0、spreadsheets 0.2.10、visualize 0.1.2、computer-use 0.6.6、zcode-guide 0.3.0、zcode-site 0.5.1 |
| 插件文件差异           | 绝大多数是“构建产物 `dist/` 对源码 `src/`、`test/`”；同路径内容不同的只有 3 个文件：`zcode-cua-plugin/package.json`（开源去掉了技能同步与版本一致性脚本，属 Computer Use 差异），以及 `zcode-guide` 的一份技能文档和 `visualize` 的 lucide 资源（版本快照差异） |
| 依赖来源               | `.npmrc` 只指向公共 npm 源；`workspace:*` 依赖全部能在仓库内解析；`office-runtime` 等构建所需包都在      |
| Agent 工具             | 核对的 55 个工具名（本会话可见的 46 个，加另外 9 个开源契约里的工具）在开源里都有同名定义；Computer Use 不以工具形式存在，两边一样走 `node_repl` |
| 原生模块               | `@napi-rs/keyring`、`node-pty`、`ssh2` 都在开源锁文件中                                                   |
| Chrome / Edge 接管扩展 | `packages/desktop/resources/chrome-extension/` 在                                                        |
| macOS 窗口边界工具     | 预编译二进制不在仓库，但 Swift 源码与构建脚本在（`packages/desktop/native/macos-window-bounds/main.swift`） |
| 远程部署下载源         | 走公共 CDN，由 `ZCODE_REMOTE_ASSET_CDN_BASE_URL` 配置（`packages/desktop/src/main/desktopRuntimeEnv.ts:260`） |
| 4.1.2 的界面语言       | 开源已有 10 个语言文件，包含 4.1.2 新增的西班牙语、巴西葡语等                                            |
| 其他占位包             | `swift-bridge` 在两边都是占位且无人依赖，不构成差异                                                      |

## 八、对我们的实际意义

1. 我们的四个扩展（recent-tasks、subtask-panel、task-board、zcode-server-deploy）都不依赖 Computer Use 与请求校验，基于开源代码维护不受影响。
2. 如果用开源构建配合官方账号使用：没有自动更新；遇到网关要求人机验证时无法完成；购买界面是否可用取决于发行形态。
3. 要分发自己构建的安装包，需要自行准备 macOS / Windows 签名证书，否则用户端会有系统拦截。
4. 需要 Computer Use 时只能继续用 SaaS 版，或自行实现一个兼容 `@zcode/zcode-cua` 接口的运行时。

## 九、局限与未验证项

- 版本不同步：SaaS 4.1.2 对开源 v4.2.0，个别“仅开源有”的条目可能只是 4.2.0 的改名或新增，未逐条追到提交。
- 只比对了 macOS arm64 桌面包；Windows、Linux 包与 CLI 单文件构建未比对。
- 已在 2026-12-08 实际构建并做过隔离冒烟，结果见第十节；对话主流程仍未验证。
- 请求安全验证的触发条件在服务端，未能验证。
- 16 个“功能性”kebab-case 标识里，Computer Use 的 4 个与请求校验的 1 个已由上下文确认；辅助功能树裁剪相关的 6 个归入 Computer Use 是基于命名的推断；另有 4 个日志原因码（`cold-start`、`stopped-during-start`、`stopped-during-launch-guard-cleanup`、`zcode-owner`）未定性，它们不对应任何界面文案、依赖或端点，不像是独立功能。

## 十、构建与运行验证（2026-12-08）

用 `scripts/build-desktop-preview.sh`（`ZCODE_ENV=production ZCODE_PREVIEW_IDENTITY=1`，macOS arm64）构建，安装依赖、仓库引导、打包三步共约 9 分钟。

| 项         | 结果                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| 产物       | `ZCode Preview-4.2.0-mac-arm64.dmg`（232.6 MiB）、同名 `.zip`（224.0 MiB），DMG 校验和有效                          |
| 应用体积   | 761 MB，其中 `app.asar` 371 MB、Agent 与内置插件 86 MB                                                               |
| 身份       | 包标识 `dev.zcode.app.preview`、应用名 `ZCode Preview`、版本 4.2.0；未签名（仅 ad-hoc 签名）                         |
| 打包自检   | 依赖闭包校验、原生资源检查、体积审计（上限 500 MiB）全部通过                                                         |
| 包内代码   | 与第三节一致：Computer Use 为占位实现；事件上报地址、阿里云监控域名、验证码 SDK、内部镜像主机、测试环境端点均为 0 处 |
| 随包 Agent | 17 个内置插件初始化成功，版本与第七节一致；插件市场未登录即可拉取官方清单                                           |
| 应用启动   | 隔离环境下界面正常渲染，官方后端接口可达                                                                              |
| 对话主流程 | 未验证（隔离环境没有模型配置）                                                                                        |

与正式版共用数据的评估（自建版 4.2.0 对正式版 4.1.2）：

| 项         | 结论                                                                                                                                            |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 数据库结构 | 任务库与 Agent 库的迁移清单完全一致（`0005`–`0011`、`0001`–`0027`），共用不会升级表结构                                                        |
| 设置文件   | 校验非严格（`validationAppSettings.ts` 的 `appSettingsObjectSchema`），新增字段不影响旧版本                                                   |
| 插件缓存   | 缓存按内容摘要与构建标识判定是否重写（`bundled-plugins.ts` 的 `isSeedCurrent`），两个版本启动时会互相覆盖；不建议同时运行                |
| 凭据       | 加密密钥在系统钥匙串中，由正式版创建；自建版是另一个签名身份，首次读取会弹窗，若被拒绝会触发自动重置并清空 `credentials.json`（会留备份） |

## 附：复核方式

分析脚本在 `/tmp/zcode-audit-scripts/`，中间结果在 `/tmp/zcode-asar-audit.ok83kc/`，均为临时文件。核心做法：

- 读 `app.asar` 的头部索引，直接在包内文件中做字符串检索，不解包。
- 开源侧用 `git archive main` 导出到临时目录后用脚本抽取字符串，不用 `git grep -o`（逐行配对引号会错配，结果偏少）。
- 文案键对比只对 `en-US.ts` 做，所以其他语言的残留词条会误报为“仅 SaaS 有”，需要按语言对象再核一遍。
