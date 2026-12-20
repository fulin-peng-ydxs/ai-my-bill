# 环境与配置加载

## 范围与加载模型

仅面向随包运行的 iPhone App 和本地验证工具。工具链由 `.nvmrc`、根/App package.json 与 Xcode 工程锁定；根 Shell 入口使用 scripts/toolchain.sh 解析已安装的 Node，不安装或检查 Java、PostgreSQL、Docker，不修改全局 xcode-select。本地夹具、资源和安全检查还使用 Python 3 标准库

[App 配置](../../app/capacitor.config.ts)只加载随包的 `dist` 资源，不配置远程 `server.url` 或热更新服务。根 `.env` 和旧 `.local/web` 不参与 App 配置加载，运行不需要业务服务器

### 账本与数据管理状态

| 存储位置 | 内容 |
| --- | --- |
| 原生 SQLite | 正式偏好、默认项和草稿按账本数据集隔离。`maintenance_state` 保存备份变更水位、清理进度和时钟保护状态，见[升级与配置保护](architecture-decisions.md#机制原生数据连接与迁移) |
| `Library/OfflineLedger/data-status.json` | 最近一次数据管理操作的结果或进行中状态 |
| `Library/OfflineLedger/Snapshots/warning.json` | 内部快照维护警告，与最近操作结果分开保存 |

后两项由[原生文件服务](../../app/ios/App/App/LedgerDataFiles.swift)写入 [App 私有目录](../../app/ios/App/App/LedgerFilesPlugin.swift)。读取优先级与中断处理见[最近数据管理结果](architecture-decisions.md#最近数据管理结果)

### 开发资料隔离

`.local/ios/` 供 iOS 使用；`.local/web/` 与 `server/.local/web/` 保存旧端私密资料，不加载或清理，不跨端共用。源码退役不删除这些资料、凭据、证书私钥、真实账本或外部实例

## 开发与工具链变量

| 输入 | 作用与加载边界 |
| --- | --- |
| [.nvmrc](../../.nvmrc)、[package.json](../../package.json) | Node/npm 精确版本与范围由配置锁定；命令解析已安装版本，不自动下载 |
| `DEVELOPER_DIR` | [本地构建](../../scripts/lib/ios-app-full.sh)与[签名出包](../../scripts/lib/ios-release-build.mjs)优先使用显式路径。未指定时沿用系统选择，仅在系统指向 Command Line Tools 且存在 `/Applications/Xcode.app` 时自动选用该 Xcode。其他位置可显式指定。只影响本轮命令，不修改全局选择 |
| `IOS_NATIVE_EVIDENCE`、`IOS_TOUCH_EVIDENCE` | 对应局部运行产生的 EVIDENCE 路径；完整验收核对该路径原件的来源、范围、时序及失败锁 |
| `config/ios-release.json` | 当前 App version/build、schema/备份格式配置；仅在发布版本准备或版本配置同步时执行 prepare，普通提交不要求；操作见[版本机制](release-architecture.md#机制版本准备与占号)，已交付定义见[兼容基线](architecture-decisions.md#机制原生数据连接与迁移) |
| `config/ios-simulator-performance.json` | 模拟器性能参考环境、分规模基线及回归上界；判据与失效规则见[容量复核](../testing/guide.md#ios-交互与容量复核) |
| `config/ios-artifacts.json` | 本地缓存、会话、日志、候选及归档的保留参数；只管理已登记归属，操作与保护规则见[本地产物保留](../testing/guide.md#本地产物保留与自动清理) |
| `.local/ios/` | App 缓存、合成测试数据与证据；不与旧 Web 私密资料共用 |

`VITEST_MAX_WORKERS` 由锁定的 Vitest 读取，仅控制本次 App 单测并行数；未设置时沿工具默认，常规覆盖率命令显式使用两 worker。本机资源受限的局部检查可显式设为 `2`，不加载到 App，也不改变测试/原生阶段时限

## CI 与本地回执配置

CI 规划消费 GITHUB_EVENT_PATH、GITHUB_EVENT_NAME、GITHUB_RUN_ID、GITHUB_RUN_ATTEMPT 和 GITHUB_OUTPUT；PR 提供 base/head，手动提供 verification/base_revision，schedule 固定依赖审计。IOS_CI_RESULTS、IOS_CI_GROUP、IOS_CI_ATTEMPT 分别绑定结果目录、平台组与 attempt；IOS_CI_PLAN_STATUS、IOS_CI_CHECKS_STATUS 绑定实际作业，PR 另通过 IOS_CI_IS_PR=true 和 IOS_CI_LOCAL_STATUS 核验回执作业，缺失/失败不能回退成功。普通本地命令使用 --results/--group，不需要 Actions 变量，不加载 `.local/web`

本地 hook 的仓库/目标分支/原 hook/公钥信息位于 Git 公共目录下的 `codex/local-gate.json`，其中 hooksPath/hooksState/hookActivation 保存转发目录、内容快照及未完成切换意图；core.hooksPath 指向完整发布的 `.git/codex/hooks-*`，版本化入口仍在 `.githooks`，完整发布与恢复机制见[可信本地入口](ci-verification.md#本地准备与签名回执)

私钥仅在 macOS 钥匙串的随机 com.mybill.local-evidence 服务项；本地尝试索引和报告位于 `.local/ios/tmp/ai-agent/`，不进入 App

仓库变量 IOS_LOCAL_EVIDENCE_SIGNERS 是 keyId 到 PEM 公钥的 JSON 映射，不含私钥；IOS_EVIDENCE_HEAD/BASE 用于 PR 只读核验，可信工作流通过 IOS_EVIDENCE_PR 和 IOS_EVIDENCE_PUBLISH=true 读取实际 PR 并发布状态。该可信任务独享 GH_TOKEN 的 contents/pull-requests 只读及 statuses 写权限，普通 PR 代码不得接触写令牌。回执通过 refs/notes/ios-local-evidence 发布，信任边界见[可信远端机制](ci-verification.md#可信远端核验)

安全工具固定缓存为 `.local/ios/tools`，下载沿用系统 curl 的 TLS 校验。macOS 远端常规组固定 DEVELOPER_DIR=/Applications/Xcode_27.app/Contents/Developer（Xcode 27.0），运行前核验 SDK，不修改全局选择，不启动模拟器。操作与受阻处置见[远端触发与对账](../testing/guide.md#远端触发与对账)

## 受管进程配置

`MYBILL_PROCESS_SCOPE` 由受管执行器生成并继承，绑定本轮私有目录、随机令牌和父登记 ID，不从开发配置加载，也不构成验收授权。目录 `.local/ios/tmp/ai-agent/ios-process-*` 权限为 700、文件为 600，仅保存进程归属，不承载账本、安装或缓存；登记、放行和清理机制见[进程生命周期](ci-verification.md#机制进程与设备生命周期)

`MYBILL_LAUNCH_OWNER` 仅由执行器向 Node 放行器传入真实父 PID，放行器消费后移除，不传给实际工具，也不从用户配置加载

## 离线 App 原生测试配置

原生测试清单 `test-context.json` 由[完整流程](../../scripts/lib/ios-app-full.sh)在 `.local/ios/tmp/ai-agent/native-*` 创建，或由[调度器](../../scripts/ios-app.mjs)在显式创建的 `ios-debug-*` 会话目录维护，文件权限为 600。共同字段为 simulatorId、随机 runId 与固定 appId；局部清单另有 kind/schema/state/name 及运行时可选 scenario，测试方法在设备校验后读取场景，缓存 xctestrun 仍引用该会话清单

| 配置项 | 来源、传递与消费 | 生效与拒绝边界 |
| --- | --- | --- |
| `MYBILL_TEST_CONTEXT_FILE` | 脚本传给 xcodebuild 的绝对路径构建设置，经两个 scheme 的 TestAction 环境进入测试进程 | [隔离守卫](../../app/ios/App/NativeTests/OwnedSimulatorTestContext.swift)限制清单路径、大小和结构，缺失、损坏、不匹配或非模拟器环境拒绝测试；手工 Xcode 测试不能借用其他会话或已关闭的清单 |
| `SIMULATOR_UDID` | 模拟器测试进程的系统环境，由守卫与清单 simulatorId 比较 | 不是用户指定测试设备的配置入口；设备须由受管命令创建或复用 |
| `MYBILL_FULL_ATTEMPT` | 调度器向内部 Shell 传递当前活动许可及阶段进度目录，common/ios-build 和完整原生入口均消费 | 子流程在生成资源前核对许可与工作区命令锁；外部提供同名变量不能替代有效许可 |
| `MYBILL_FULL_SESSION` | 完整 simulator/touch 显式选择 `--session` 后，调度器传递已校验会话路径，子脚本在重置前再次校验设备 | 未选择会话时调度器清空该内部变量，不接受外部环境注入；借用与新建设备的生命周期按验证规范执行 |
| `MYBILL_APP_ID` / `MYBILL_APP_NAME` | Xcode App 构建设置，默认 `com.mybill.offline` / `我的账单`；Capacity 构建显式传入独立 Bundle / 名称 | Capacity 两个测试 target 的构建前置和运行守卫只接受 `com.mybill.offline.capacity`，不放宽 NativeTests/DictionaryUITests 的模拟器守卫；显示名称用于区分验收 App |
| `MYBILL_CAPACITY_CONTEXT` | 每次容量运行生成 JSON，经临时 xctestrun 传入：runId、mode、deviceId、count、sourceHash、artifactHash，页面/冷启动另绑定 datasetId | 最大 4096 字节，规模仅 10000/100000；测试核对 Bundle、环境和模拟器 UDID。device 模式仅供连接目标手机的可信 Mac；报告继续核对 Release、签名及完整采样，不接受模拟器代跑 |

测试上下文配置不进入 Run/Archive 环境或正式 App 资源；App 身份/显示名构建设置除外，也不读取 `.local/web`。运行操作及会话清理见[局部调试规范](../testing/guide.md#原生局部调试与完整验收)，耗时分类与系统期限见[任务时限与耗时分类](../testing/guide.md#任务时限与耗时分类)；分层缓存、安装和沙盒迁移机制见[安装归属与分层缓存](ci-verification.md#机制测试隔离与分层准备)，证据消费及失败约束见[结果封存与失败屏障](ci-verification.md#机制结果登记封存与失败屏障)；清单缺失负例及实际数据未写入判据见[完整触摸隔离检查](../testing/guide.md#完整触摸隔离检查)

## 本地维护与签名材料

本地维护登记在 `.local/ios/maintenance/`（`artifacts.json` 管理开发产物，`signature-renewals.json` 保存续签及回收关联，`installed-apps.json` 保存设备/App 最近经项目流程确认的成功安装绑定）

[安装回执](../../scripts/lib/ios-manual-acceptance.mjs)按安装方式分开保存

| 操作 | 签名安装回执 | 用途 |
| --- | --- | --- |
| 开发安装 `dev-install` | `.local/ios/maintenance/dev-install-*/installation.json` | 记录开发包安装与启动，不进入人工验收索引 |
| 正式候选 `install` | `.local/ios/acceptance/install-*/installation.json` | 供 `accept` 核验，人工反馈记录也保存在 `.local/ios/acceptance/` |

验收候选在 `.local/ios/candidates/`，正式制品在 `.local/ios/releases/`，正式交付关联在 `.local/ios/deliveries/`。上述本地材料均不进入 Git 或 App

远端 `Local evidence result` 消费经签名的最小验收元数据，不上传反馈原文、设备 UDID 或安装包

安装登记的观测边界及未登记安装后的操作统一见[安装登记与设备核对](../testing/guide.md#安装登记与设备核对)
