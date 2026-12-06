# 我的账单

仅供 iPhone 安装的离线账单 App，使用 Vue 3 + Capacitor + 原生 SQLite。收支录入、字典、模板、草稿、调整、明细、报表及备份恢复均在本机运行，不需要账号、网站或业务服务器。保留原页面布局和交互。已归档交付版为 0.2.0/build4；0.2.1/build5 免费签名 Release 候选已覆盖安装至 iPhone 14 Pro Max / iOS 27.2.1，并由用户确认人工业务验收通过，尚未正式归档。

已交付版本的有数据覆盖升级及独立新装已在隔离的 iPhone 14 Pro Max / iOS 27.0 模拟器验证，包括数据保留、升级后继续写入、新装默认配置及收支持久化回读。本轮报表与容量实现的 1 万条完整容量验收通过，10 万条完整扩展观测完成；其中恢复耗时超出模拟器对照上界，保留为扩展性能观察项，不等同于新候选的 final 集中验收。付费签名仍未验证。范围与完成条件见[安装兼容与容量验收](agent-works/testing/guide.md#安装兼容与容量验收)；模拟器结果不补记为历史真机量化或严格 device 汇总通过。历史交付与延期专项从[文档索引](agent-works/README.md#历史归档)追溯。

## 离线 iOS App 开发入口

在仓库根目录使用 `.nvmrc` 的 Node 24.11.1 / npm 11.6.2；本地夹具与安全检查使用 Python 3 标准库；原生检查还需要完整 Xcode 27、iOS 27 SDK 及 iOS 27.0 simulator runtime。无需启动旧 Web、Spring Boot 或 PostgreSQL。

首次在仓库根目录安装锁定依赖（也可运行 `npm run bootstrap`）：

```bash
npm --prefix app ci --ignore-scripts
```

日常先用 `npm run debug:ios-app -- list` 选择局部检查。纯逻辑可从单文件开始：

```bash
npm run debug:ios-app -- check --check app-tests --file src/domain/money.spec.ts
```

原生数据库、键盘或页面问题按[局部调试流程](agent-works/testing/guide.md#原生局部调试与完整验收)创建并复用本轮独立模拟器，选择单用例或场景；暂停用 `suspend`，本轮结束用 `close`。局部通过后仅补影响范围必要的检查：

| 入口 | 结果与使用条件 |
| --- | --- |
| `npm run check:app` | 全部 App 单测及同次覆盖率、工具回归、类型、随包构建与资源/设计门禁；不启动设备 |
| `npm run build:ios-app` | 未签名 iPhone Release 编译；不证明可以安装 |
| `npm run check:ios-app:simulator -- --from "$IOS_NATIVE_EVIDENCE"` | 完整原生 SQLite 集成；须提供相关局部成功命令输出的 `EVIDENCE=` 路径 |
| `npm run check:ios-app:touch -- --from "$IOS_TOUCH_EVIDENCE"` | 完整原页面触摸与回读；单页修复优先使用对应局部场景 |

后三个入口已包含公共工程检查，同一轮无需再单独运行 `check:app`。完整入口的来源、失败锁与重复执行限制见[局部调试流程](agent-works/testing/guide.md#原生局部调试与完整验收)。交互、外观和容量复核的场景与预算见[专项选择](agent-works/testing/guide.md#ios-交互与容量复核)，不因一般修改自动执行完整验收。

在功能分支首次运行以下命令安装本仓库 hook；`verify:local` 显式补齐缺失或失效的本地专项，`status:local` 只查看当前有效深核缓存，未知时先运行 `verify:local`；`push:local` 在 Git 推送连接前复用有效深核或核对实际缺口并发布签名回执；`pre-push` 仅快速核对准备材料，缺失或失效时拒绝直接推送并提示该入口。普通提交与推送不会自行启动模拟器。

```bash
npm run setup:local -- --base codex/offline-ios-app
npm run status:local
npm run verify:local
npm run push:local
```

PR 自动执行固定基础及按变更命中的常规检查，以 `CI common result` 和 `Local evidence result` 为合并双门禁；远端不启动模拟器，定时仅审计锁定依赖。App 生产改动还须先安装当前候选，由用户完成人工业务验收。完整的[套件与触发规则](agent-works/testing/guide.md#统一套件按需-ci-与最终验收)、[设备选择](agent-works/testing/guide.md#离线-app-设备选择)及失败处理由测试规范维护。

缓存、日志和结果按端保存在 `.local/ios/`；位置与加载规则见[环境配置](agent-works/architecture/environment-configuration.md)，回收见[产物保留规则](agent-works/testing/guide.md#本地产物保留与自动清理)。脚本只为本次命令选择完整 Xcode，非默认安装位置可设置 `DEVELOPER_DIR`，不修改全局 `xcode-select`。

### 本机导出与备份

“明细”的导出图标保存当前筛选 CSV，“我的 → 数据与安全 → 导出全部数据”保存全部 CSV；CSV 用于查看，不用于恢复完整账本。创建完整备份时输入至少 8 个字符的密码，再在系统“文件”选择保存位置。取消保存可重新保存，不改变账本；请另行保管密码，忘记后无法恢复该文件。

从文件恢复时选择 `.mybill` 并输入密码，校验后查看账目、调整和草稿范围，再确认整库替换。备份后的新增/修改不会合并；错误密码或文件校验失败时保留当前账本。清空本机数据需要危险确认，会删除账目、个人配置、草稿、回收站及内部快照，使用当前默认配置创建新账本；已主动保存到“文件”的副本保留。可在“最近数据管理结果 → 恢复内部快照”选择恢复点，先校验并预览，再确认替换；启动显示“账本暂不可用”时，使用“恢复账本”进入相同面板，也可选择外部密码备份。故障文件保全不属于健康快照；清除保全副本不会清除当前账本。

账本与内部快照排除系统备份，换机需依靠已导出的副本。选择“我的 iPhone → 我的账单”仅把导出副本放在本 App 的 Documents，App 内清空保留它，卸载仍会随沙盒删除；需要长期保留时请在“文件”复制到其他位置。格式、文件保护和原子切换机制见[数据管理架构](agent-works/architecture/architecture-decisions.md#机制备份快照与数据集切换)。

## 签名安装与首次使用

在 Mac 上安装匹配的 Xcode 和 iOS SDK 后，运行 `npm run ios:open`，也可直接打开 `app/ios/App/App.xcodeproj`。在 App → Signing & Capabilities 中选择自己的 Team，连接并解锁 iPhone、完成系统要求的信任与开发者模式，然后由 Xcode 构建安装。账号、密码和系统授权只在 Apple/Xcode 界面操作。本次交付采用免费签名，付费日常签名转后续事项；`build:ios-app` 生成未签名产物，不能直接安装。直接通过 Xcode、Device Hub 等安装不会自动更新项目安装登记；后续清理前按[安装登记与设备核对](agent-works/testing/guide.md#安装登记与设备核对)处理。

待验候选位于 `.local/ios/candidates/`，已交付制品及校验清单位于 `.local/ios/releases/`，与 Git 源码和原始备份分开保存，不上传凭据或设备描述文件。开发签名包只适用于描述文件覆盖的设备及有效期；重新构建后核对 Bundle ID 与 Team，优先覆盖安装保留容器。到期无法打开时，在 Mac/Xcode 完成有效签名后覆盖安装，不通过卸载解决；签名身份改变时先使用外部完整备份走迁移恢复。免费账号的有效期以实际 profile 为准，不能假定每次构建都会自动延长。已归档的 0.2.0/build4 原包描述文件有效至 2026-11-30 10:39:12（北京时间）；续签制品的位置及有效期读取本机 `.local/ios/maintenance/signature-renewals.json`，不以原包日期推断手机当前签名。

从图标进入后先等待本地账本初始化，成功后显示“记一笔、报表、明细、我的”。新账本可从“选项管理”维护字典，再录入一笔收支并在明细中核对。打开失败保留原账本，沿页面提示重试；不删除数据库解决版本不兼容。

真机安装、查看和排障等操作结束后，按[真机操作收尾](agent-works/testing/guide.md#真机操作收尾)关闭本轮目标设备的 Device Hub 预览，再交给用户在手机上完成业务验收。

## 版本与候选出包

当前版本的唯一配置为 [ios-release.json](config/ios-release.json)，当前已归档交付版为 0.2.0/build4；首个已交付版本的冻结基线与不可改写的迁移文件摘要见 [ios-release-baseline.json](config/ios-release-baseline.json)。版本和构建号规则见[版本准备机制](agent-works/architecture/release-architecture.md#机制版本准备与占号)，数据库与备份兼容见[已交付数据兼容](agent-works/architecture/architecture-decisions.md#机制原生数据连接与迁移)。发布者按实际交付变化选择修复 `patch` 或功能更新 `minor`，不从提交标题或文件差异自动猜测。需要跨主版本时先明确发布决定，按上述机制处理。

在仓库根目录准备新一轮发布，然后提交配置与自动同步的 package/lock/Xcode 版本：

```bash
# 首次使用递增入口，基于当前已分配版本；例如 0.2.0/build4 → 0.2.1/build5：
npm run release:ios -- prepare --type patch
# 功能更新改选 --type minor：中间位 +1，末位归零；build 同样 +1。
# 同一发布轮重试不带 --from，复用本轮号码。
# 开启下一轮须指定当前 VERSION/BUILD；例如当前为 0.2.1/build5：
npm run release:ios -- prepare --type minor --from 0.2.1/5
```

同轮重试沿用原准备命令；确认开启下一轮时，以上一轮实际已分配的 VERSION/BUILD 传入 `--from`。仅需同步已有版本时使用无参数 `prepare`；普通测试及重复构建不会递增。完整计算、preparation、占号和同步规则见[版本准备机制](agent-works/architecture/release-architecture.md#机制版本准备与占号)。

占号冲突时停止出包，核对并同步正确的最新已分配版本，再明确准备下一轮；保留旧候选和正式制品，不删目录腾号。同步中断先确认旧进程退出，按提示核对命令锁/版本锁后重试原命令，再运行 `check` 确认一致；不手改号码或准备记录绕过检查。

App 生产内容变化时，在推送前准备并安装验收候选；用户反馈通过后登记结果，再推送 PR。参数取自 Xcode Team、目标设备和本轮私有文件，不保存凭据：

```bash
npm run release:ios -- check
npm run release:ios -- candidate --team "$APPLE_TEAM" --device "$IPHONE_UDID" --signing personal
npm run release:ios -- install "$REVIEW_DIRECTORY"
npm run release:ios -- accept "$REVIEW_DIRECTORY" "$HUMAN_FEEDBACK_JSON" "$INSTALLATION_JSON"
# 本地必需检查及人工验收通过后，沿正常功能分支/PR 流程推送。
# 对应 PR 双门禁成功后归档已经验收的同一包：
npm run release:ios -- promote "$REVIEW_DIRECTORY" "$RELEASE_PR" --final "$FINAL_DIRECTORY"
npm run release:ios -- verify "$RELEASE_DIRECTORY"
```

`candidate` 输出 `.local/ios/candidates/<源码SHA>/<版本>-<build>-<签名方式>/<唯一制品ID>/`，在干净提交上核验版本、资源及真实签名，不等待 PR、不自动安装或启动模拟器。普通构建不设程序整轮时限；Agent 任务时限与业务耗时告警遵循[验证规范](agent-works/testing/guide.md#原生局部调试与完整验收)。取消清理仍有最多 10 秒宽限，失败保留 pending 诊断。`personal` 保存签名 App/xcarchive；付费路径由 Xcode 实际导出 IPA 并核验，付费账号真实出包仍待实测。

`install` 只向签名覆盖的目标设备覆盖安装并启动，不卸载 App；输出本轮签名 `installation.json` 路径。AI 确认可以打开后，先完成[真机操作收尾](agent-works/testing/guide.md#真机操作收尾)，再交由用户业务验收。收到用户实际反馈后写入本轮私有 JSON：`result` 为 `passed|failed|pending|cancelled`，`opened` 为实际确认布尔值，`statement` 为用户反馈原文，`scope` 为本次验收业务范围字符串数组，`model`/`os` 为实际机型和系统。`accept` 验证安装记录和候选后登记该结果；没有反馈不得代填通过。反馈原文不上传 Git。

`FINAL_DIRECTORY` 为本地 `final` 计划执行并汇总通过的结果目录，操作见[最终验收范围](agent-works/testing/guide.md#统一套件按需-ci-与最终验收)。缺失或过时结果须补齐实际缺项，不修改旧报告。

`promote`（别名 `archive`，参数同为候选目录、PR 编号及 `--final` 目录）核验当前生产内容、人工结果、完整 final 原件与真实双门禁，直接归档同一制品，不重新编译或重签。旧的 `archive --pr ... --team ...` 构建方式已由 candidate→install→accept→promote 取代。正式制品保存在 `.local/ios/releases/<源码SHA>/<版本>-<build>-<签名方式>/<唯一制品ID>/`；原始候选清单和字节不改写，另在 `.local/ios/deliveries/` 保存门禁及人工验收关联。重签产生新制品，不覆盖已交付包；不自动上传公开 Release。

已交付内容只续签时，按[续签收尾输入与操作](agent-works/testing/guide.md#续签收尾输入与操作)准备本轮材料，再执行 `npm run release:ios -- retain-renewal "$MAINTENANCE_DIRECTORY"`。当前收尾命令消费已有的实际签名、安装及就绪材料，签名和采集由续签执行者完成。成功后输出独立的签名维护制品路径、释放临时保护并执行受管回收；沿用原版本/build 和原业务范围，不登记新的业务验收。旧续签包回收条件见[产物保留规则](agent-works/testing/guide.md#本地产物保留与自动清理)。

纯测试、文档和开发工具改动不触发手机业务验收；生产内容未变时复用有效结论。准确分流与失败处理见[设备选择](agent-works/testing/guide.md#离线-app-设备选择)。产物保留参数在 [ios-artifacts.json](config/ios-artifacts.json)，可先用 `npm run artifacts:ios -- plan` 查看，只在明确执行 `gc` 或后续开发命令的受管维护中回收符合策略的对象；历史未登记数据保持保护，详见[保留与清理规则](agent-works/testing/guide.md#本地产物保留与自动清理)。

## 代码入口与文档导航

| 入口 | 职责 |
| --- | --- |
| `app/src/views`、`components`、`composables` | 原页面、共享交互与请求状态 |
| `app/src/api`、`domain`、`data` | 本地应用调用、账本类型/精度规则及 SQLite 事务/迁移/查询 |
| `app/src/platform`、`app/ios/App/App` | 原生桥接、生命周期、文件与外观能力 |
| `app/test-support`、`native-tests`、`app/ios/App/NativeTests`、`UITests` | 隔离合成场景、原生 SQLite 与 XCUITest；不进入生产包 |
| `scripts`、`config/ios-ci.json`、`.github/workflows` | 本地工具、套件登记与远端常规/可信回执门禁 |
| [系统架构](agent-works/architecture/architecture-decisions.md) | App 模块、运行链路与数据机制 |
| [CI 与验证工具架构](agent-works/architecture/ci-verification.md) | 选测、缓存、可信结果与失败隔离 |
| [版本与发布架构](agent-works/architecture/release-architecture.md) | 版本、构建签名与交付归档机制 |
| [环境配置](agent-works/architecture/environment-configuration.md) | 工具链、测试配置、缓存和证据位置 |
| [开发验证规范](agent-works/testing/guide.md) | 最低充分选测、失败处理及模拟器/真机边界 |
| [DESIGN](DESIGN.md)、[AGENTS](AGENTS.md)、[文档索引](agent-works/README.md) | 设计契约、协作要求及历史来源导航 |

`.local/ios/` 保存本地工具缓存与证据；旧 `.local/web/` 和 `server/.local/web/` 私密资料仅保留，不被 App 加载。不要提交真实账本、证书、凭据或备份。原生日志与关闭规则见上述验证规范，失败先缩小到对应阶段，不反复完整运行。

本仓库未声明项目开源许可证；第三方依赖的许可证按锁定依赖及其自带 LICENSE 保留和遵守，不因旧工程退役删除 App 所需许可材料。
