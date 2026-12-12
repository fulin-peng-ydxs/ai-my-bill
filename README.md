# 我的账单

仅供 iPhone 安装的离线账单 App，使用 Vue 3 + Capacitor + 原生 SQLite，保留原页面布局和交互。收支、字典、模板、草稿、调整、明细、报表及备份恢复均在本机运行，无需账号或业务服务器。

[当前交付与验证边界](#当前交付与验证边界)区分已归档版本、历史验收范围和未验证能力。

## 按任务查阅

| 当前任务 | 入口 |
| --- | --- |
| 开发与调试 | [开发入口](#离线-ios-app-开发入口)、[验证选择](agent-works/testing/guide.md#验证选择与完成条件)、[任务时限与耗时分类](agent-works/testing/guide.md#任务时限与耗时分类) |
| 安装与使用 | [签名安装与首次使用](#签名安装与首次使用)、[导出与备份](#本机导出与备份) |
| 发布与续签 | [版本与候选出包](#版本与候选出包)、[续签收尾](#续签收尾输入与操作) |
| 定位代码与文档 | [代码入口与文档导航](#代码入口与文档导航) |
| 追溯业务依据 | [业务依据与历史追溯](#业务依据与历史追溯) |

## 离线 iOS App 开发入口

在仓库根目录使用 [.nvmrc](.nvmrc) 和 [package.json](package.json) 锁定的 Node 24 / npm；本地夹具与安全检查使用 Python 3 标准库；原生检查需要完整 Xcode 27、iOS 27 SDK 及 iOS 27.0 simulator runtime。无需启动旧 Web、Spring Boot 或 PostgreSQL。

首次在仓库根目录安装锁定依赖（也可运行 `npm run bootstrap`）。安装失败先检查 Node、npm 版本及锁文件，成功后再构建或调试。

```bash
npm --prefix app ci --ignore-scripts
```

日常先用 `npm run debug:ios-app -- list` 选择局部检查。纯逻辑可从单文件开始：

```bash
npm run debug:ios-app -- check --check app-tests --file src/domain/money.spec.ts
```

原生数据库、键盘或页面问题按[局部调试流程](agent-works/testing/guide.md#原生局部调试与完整验收)创建本轮独立模拟器，暂停用 `suspend`，结束用 `close`。局部通过后按影响选择[工程检查和完整入口](agent-works/testing/guide.md#工程检查)或[交互与容量复核](agent-works/testing/guide.md#ios-交互与容量复核)。

缓存、日志和结果按端保存在 `.local/ios/`；位置与加载规则见[环境配置](agent-works/architecture/environment-configuration.md)，回收见[产物保留规则](agent-works/testing/guide.md#本地产物保留与自动清理)。非默认 Xcode 安装位置按[工具链变量](agent-works/architecture/environment-configuration.md#开发与工具链变量)设置 `DEVELOPER_DIR`。

### 提交与推送

按[本地提交、推送和合并](agent-works/testing/guide.md#本地提交推送和合并)选择命令。首次 `setup:local` 安装本仓库 hook 并向 GitHub 仓库登记公钥。日常用 `status:local` 查看本地验证和人工验收状态，`verify:local` 可补验并向远端发布签名回执、刷新已有 PR 核验。**`push:local` 会实际推送有更新的功能分支**。执行前确认相应远端操作已获授权。

生产内容变化时先按[候选出包流程](#版本与候选出包)取得用户真机业务通过。PR 合并须取得 `CI common result` 和 `Local evidence result` 双门禁成功。远端不运行模拟器，定时任务仅审计锁定依赖。

## 签名安装与首次使用

**从源码手动安装**时，先按[开发入口](#离线-ios-app-开发入口)准备 Mac 工具链和锁定依赖。只需体验当前改动时可直接走[日常真机安装](#日常真机安装)，该入口自行构建。

1. 干净检出或随包内容变化后，在仓库根目录运行 `npm run debug:ios-app -- check --check app-build`，确认前端构建和原生同步通过并输出 `EVIDENCE=`。若失败，按[随包装配机制](agent-works/architecture/release-architecture.md#机制随包构建与签名候选)检查资源复制与 CapApp-SPM 生成，不沿用旧资源安装。
2. 运行 `npm run ios:open` 或直接打开 `app/ios/App/App.xcodeproj`。打开工程不会同步资源。在 App → Signing & Capabilities 中选择自己的 Team，连接并解锁 iPhone，完成信任及开发者模式设置，由 Xcode 构建安装。账号、密码和系统授权只在 Apple/Xcode 界面操作。
3. 启动后按[首次打开](#首次打开)核对页面并完成真机收尾。Xcode、Device Hub 等外部安装不会自动更新项目登记，后续清理或运行可能触发维护的命令前，按[安装登记与设备核对](agent-works/testing/guide.md#安装登记与设备核对)处理。

`build:ios-app` 生成未签名产物，不能直接安装。当前签名验证范围见[交付状态](#当前交付与验证边界)。

### 日常真机安装

仅要求“安装到手机”或体验当前修改时，默认使用开发安装。保留未提交的工作区内容，不自动提交、不递增版本、不占用发布编号。开发包与发布包共用 App 标识，会覆盖手机上的程序并使用原账本。涉及数据迁移时先导出完整备份。

两条命令都使用本机 Xcode 签名，参数取自 Xcode Team 与目标 iPhone。在仓库根目录按需任选一条。

- `dev-build` 只构建签名包，无需项目回执密钥。
- `dev-install` 独立完成构建、覆盖安装和启动。它在构建后才读取项目回执密钥，首次使用前请先按[首次配置与 hook 核对](agent-works/testing/guide.md#首次配置与-hook-核对)准备本机签名身份。配置会向 GitHub 仓库登记公钥并安装本地 hook。

```bash
npm run release:ios -- dev-build --team "$APPLE_TEAM" --device "$IPHONE_UDID" --signing personal
npm run release:ios -- dev-install --team "$APPLE_TEAM" --device "$IPHONE_UDID" --signing personal
```

开发安装输出包目录和独立的安装回执路径，启动后核对页面并关闭预览。若只输出目录，检查命令错误和本机安装日志，不能据此判定手机已打开。开发包不参与人工发布验收或归档。明确要求发布验收时走[版本与候选出包](#版本与候选出包)。

### 签名与制品保留

待验候选位于 `.local/ios/candidates/`，已交付制品及校验清单位于 `.local/ios/releases/`，与 Git 源码和原始备份分开保存，不上传凭据或设备描述文件。开发签名包只适用于描述文件覆盖的设备及有效期；重新构建后核对 Bundle ID 与 Team，优先覆盖安装保留容器。到期无法打开时，在 Mac/Xcode 完成有效签名后覆盖安装，不通过卸载解决；签名身份改变时先使用外部完整备份走迁移恢复。免费账号的有效期以实际 profile 为准，不能假定每次构建都会自动延长。归档原包的有效期读取对应 `release.json` 的 `profileExpiresAt`；续签制品的位置及有效期读取本机 `.local/ios/maintenance/signature-renewals.json`，不以原包日期推断手机当前签名。

### 首次打开

从图标进入后先等待本地账本初始化，成功后显示“记一笔、报表、明细、我的”。新账本可从“选项管理”维护字典，再录入一笔收支并在明细中核对。打开失败保留原账本，沿页面提示重试；不删除数据库解决版本不兼容。

真机安装、查看和排障等操作结束后，按[真机操作收尾](agent-works/testing/guide.md#真机操作收尾)关闭本轮目标设备的 Device Hub 预览，再交给用户在手机上完成业务验收。

### 本机导出与备份

“明细”的导出图标保存当前筛选 CSV，“我的 → 数据与安全 → 导出全部数据”保存全部 CSV；CSV 用于查看，不用于恢复完整账本。创建完整备份时输入至少 8 个字符的密码，再在系统“文件”选择保存位置。取消保存可重新保存，不改变账本；请另行保管密码，忘记后无法恢复该文件。

从文件恢复时选择 `.mybill` 并输入密码，校验后查看账目、调整和草稿范围，再确认整库替换。备份后的新增/修改不会合并；错误密码或文件校验失败时保留当前账本。

**清空本机数据**需要危险确认，会删除账目、个人配置、草稿、回收站、全部内部快照及原始故障保全副本，使用当前默认配置创建新账本；已主动保存到“文件”的副本保留。

可在“最近数据管理结果 → 恢复内部快照”选择恢复点，先校验并预览，再确认替换；启动显示“账本暂不可用”时，使用“恢复账本”进入相同面板，也可选择外部密码备份。故障文件保全不属于健康快照；清除保全副本不会清除当前账本。

账本与内部快照排除系统备份，换机需依靠已导出的副本。选择“我的 iPhone → 我的账单”仅把导出副本放在本 App 的 Documents，App 内清空保留它，卸载仍会随沙盒删除；需要长期保留时请在“文件”复制到其他位置。格式、文件保护和原子切换机制见[数据管理架构](agent-works/architecture/architecture-decisions.md#机制备份快照与数据集切换)。

## 版本与候选出包

当前版本的唯一配置为 [ios-release.json](config/ios-release.json)，首个交付版的冻结迁移摘要见 [ios-release-baseline.json](config/ios-release-baseline.json)。发布者按交付变化选择修复 `patch` 或功能更新 `minor`；跨主版本须先明确发布决定。号码、重试和占号规则见[版本准备机制](agent-works/architecture/release-architecture.md#机制版本准备与占号)，数据库与备份兼容见[已交付数据兼容](agent-works/architecture/architecture-decisions.md#机制原生数据连接与迁移)。

在仓库根目录准备新一轮发布，然后提交配置与自动同步的 package/lock/Xcode 版本：

```bash
# 仅在配置尚无 preparation 时首次递增，基于当前已分配版本；例如 0.2.0/build4 → 0.2.1/build5：
npm run release:ios -- prepare --type patch
# 功能更新改选 --type minor：中间位 +1，末位归零；build 同样 +1。
# 已有 preparation 时，不带 --from 只按同轮同类型重试。
# 开启下一轮须指定当前 VERSION/BUILD；例如当前为 0.2.1/build5：
npm run release:ios -- prepare --type minor --from 0.2.1/5
```

同轮重试沿用原命令；下一轮的 `--from` 使用实际已分配的 VERSION/BUILD。无参数 `prepare` 只同步已有版本，普通测试及重复构建不递增。

占号冲突时停止出包，核对并同步正确的最新已分配版本，再明确准备下一轮；保留旧候选和正式制品，不删目录腾号。同步中断先确认旧进程退出，按提示核对命令锁/版本锁后重试原命令，再运行 `check` 确认一致；不手改号码或准备记录绕过检查。

App 生产内容变化时，先完成[候选前适用的自动检查](agent-works/testing/guide.md#离线-app-设备选择)，再从干净提交出包。参数取自 Xcode Team、目标设备和本轮私有文件，不保存凭据。

```bash
npm run release:ios -- check
npm run release:ios -- candidate --team "$APPLE_TEAM" --device "$IPHONE_UDID" --signing personal
npm run release:ios -- install "$REVIEW_DIRECTORY"
# 确认打开并关闭预览，取得用户实际反馈后再登记
npm run release:ios -- accept "$REVIEW_DIRECTORY" "$HUMAN_FEEDBACK_JSON" "$INSTALLATION_JSON"
```

`candidate` 在干净提交上核验版本、资源和真实签名，输出独立候选目录，不等待 PR、不自动安装或启动模拟器；失败保留 pending 诊断。`personal` 保存签名 App/xcarchive，付费路径须由 Xcode 实际导出并核验 IPA。目录及装配机制见[签名候选](agent-works/architecture/release-architecture.md#机制随包构建与签名候选)，时限与告警见[任务时限与耗时分类](agent-works/testing/guide.md#任务时限与耗时分类)。

`install` 只向签名覆盖的目标设备覆盖安装并启动，不卸载 App；输出本轮签名 `installation.json` 路径。AI 确认可以打开后，先完成[真机操作收尾](agent-works/testing/guide.md#真机操作收尾)，再交由用户业务验收。收到用户实际反馈后写入本轮私有 JSON：`result` 为 `passed|failed|pending|cancelled`，`opened` 为实际确认布尔值，`statement` 为用户反馈原文，`scope` 为本次验收业务范围字符串数组，`model`/`os` 为实际机型和系统。`accept` 验证安装记录和候选后登记该结果；没有反馈不得代填通过。反馈原文不上传 Git。

人工验收通过后，按[提交与推送](#提交与推送)核验本地必需结果、推送并完成 PR。按[发布范围选择](agent-works/testing/guide.md#发布范围选择)执行或[汇总本地结果](agent-works/testing/guide.md#结果汇总与发布消费)。`--final` 接受 `release` 或 `final` 的通过目录。

对应 PR 双门禁成功且已合并后，归档并核验同一验收包。缺项按验证规范单独补齐，归档不会代为执行测试、构建、重签或安装。

```bash
npm run release:ios -- promote "$REVIEW_DIRECTORY" "$RELEASE_PR" --final "$FINAL_DIRECTORY"
npm run release:ios -- verify "$RELEASE_DIRECTORY"
```

`promote`（别名 `archive`，参数相同）将制品写入 `.local/ios/releases/`，交付关联写入 `.local/ios/deliveries/`。保留原候选清单和字节，不覆盖旧包或自动上传公开 Release。

仅续签已交付内容时，直接按[续签收尾输入与操作](#续签收尾输入与操作)处理，沿用原版本、build 和业务范围。

人工验收触发及复用按[设备选择](agent-works/testing/guide.md#离线-app-设备选择)判断。产物可先用 `npm run artifacts:ios -- plan` 只读查看，实际回收按[保留与清理规则](agent-works/testing/guide.md#本地产物保留与自动清理)执行。

### 续签收尾输入与操作

仅适用于已交付生产内容不变的签名维护，机制及字段见[签名维护与材料契约](agent-works/architecture/release-architecture.md#机制签名维护收尾)。执行者为本机续签脚本或开发者/AI；用户处理系统授权，业务反馈仍走人工验收。当前没有一键续签和采集全部材料的入口，签名身份及安装前置按[首次使用](#签名安装与首次使用)准备，不得自填成功记录。

1. 在仓库根目录、项目 Node 环境中准备本轮私有目录。以下代码只登记目录准备成功，并设置收尾前保护，不签名、不安装、不生成验收通过。将输出路径保存为 `MAINTENANCE_DIRECTORY`；后续写入该目录，不能借用其他任务目录。

   ```bash
   node --input-type=module <<'JS'
   import fs from 'node:fs'
   import path from 'node:path'
   import { registerArtifact, finishArtifact } from './scripts/lib/ios-artifacts.mjs'
   const root = fs.realpathSync(process.cwd())
   let base = root
   for (const part of ['.local', 'ios', 'tmp', 'ai-agent']) {
     base = path.join(base, part)
     if (!fs.existsSync(base)) fs.mkdirSync(base, { mode: 0o700 })
     if (fs.realpathSync(base) !== base || !fs.lstatSync(base).isDirectory()) throw new Error('维护路径不安全')
   }
   const directory = fs.mkdtempSync(path.join(base, 'ios-command-'))
   const id = registerArtifact(root, path.relative(root, directory), { kind: 'log', protected: true })
   finishArtifact(root, id, { failed: false, protected: true })
   console.log(directory)
   JS
   ```

2. 保持原交付归档不变，将完成真实续签的副本放到本轮 `App.app`，按[材料契约](agent-works/architecture/release-architecture.md#续签材料契约)准备签名关联及安装摘要。`DEVICE_UDID` 须与原候选相符，先记录真实安装开始时间，再依次采集安装、启动和进程输出；重试保留首次失败原件，使用其他文件名，不覆盖失败。

   ```bash
   xcrun devicectl --json-output "$MAINTENANCE_DIRECTORY/device-install.json" \
     device install app --device "$DEVICE_UDID" "$MAINTENANCE_DIRECTORY/App.app"
   xcrun devicectl --json-output "$MAINTENANCE_DIRECTORY/device-launch.json" \
     device process launch --device "$DEVICE_UDID" --terminate-existing com.mybill.offline
   xcrun devicectl --json-output "$MAINTENANCE_DIRECTORY/device-processes.json" \
     device info processes --device "$DEVICE_UDID"
   ```

   确认目标页面及进程真实就绪，完成[真机操作收尾](agent-works/testing/guide.md#真机操作收尾)，再按材料契约记录观察字段；该记录不代表业务验收通过。

3. 材料齐备后执行收尾：

   ```bash
   npm run release:ios -- retain-renewal "$MAINTENANCE_DIRECTORY"
   ```

   成功判据是输出新的 releases 维护归档路径、续签索引绑定相同包、临时 App 副本移除且整目录保护解除；不递增版本/build，不代填人工反馈。它另行调用受管回收；若提示“续签已归档，产物回收未完成”，先核对输出归档及 `last-cleanup.json`，只重试回收，不重新安装。

缺材料、包/设备不符或验签失败时保留源包和保护，补齐真实缺项后在同一目录重试。发布中断沿用自动生成的 closeout intent/记录，不编辑这些文件，也不改旧原始报告。已成功安装且就绪的目录只重试收尾，无需重复手机操作；已回收的历史包仅保留关联，不能作为重新安装输入。

## 当前交付与验证边界

当前已归档交付版为 0.2.2/build6：沿用覆盖安装至 iPhone 14 Pro Max / iOS 27.2.1、并由用户确认图标、白天顶部背景及三种主题切换通过的同一免费签名 Release 包。维护发布所选本地结果及 [PR #42](https://github.com/fulin-peng-ydxs/ai-my-bill/pull/42) 的真实双门禁已通过，PR 已合并。

上一交付基线 0.2.1/build5 已完成原生 SQLite、完整页面触摸及 1 万条完整容量验收、10 万条完整扩展观测，均纳入 final 且满足当时的模拟器性能判据；本次外观维护未重复执行这些完整专项。该基线的有数据覆盖升级与独立新装已在隔离的同型号 / iOS 27.0 模拟器验证，覆盖数据保留、继续写入、新装默认配置及收支持久化回读。

付费签名仍未验证，模拟器结果不代表真机量化或严格 device 汇总通过。范围见[安装兼容与容量验收](agent-works/testing/guide.md#安装兼容与容量验收)。

## 业务依据与历史追溯

当前业务范围由初始基线、离线决定及后续用户确认共同确定。

- [初始需求](agent-works/initial-development/requirement.md)及[需求闭环](agent-works/initial-development/requirement-closure.md)保留原业务范围、编号和确认依据，属于已归档基线。
- [离线改造计划](agent-works/offline-ios-app/plan.md)记录仅 iPhone、无账号和服务端、不迁移旧数据等范围变更及 D01—D07 决定；[前置技术指引](agent-works/offline-ios-app/pre-development-technical-guide.md)保留原文，须结合已确认路线及后续变更使用。
- 归档用于追溯当时要求和证据，不作为当前实现或验收状态的唯一依据，也不随新版本更新正文。原联网/PWA 范围已由离线决定替代，不据历史描述恢复退役能力。后续用户确认优先；当前交付状态见[交付与验证边界](#当前交付与验证边界)，技术和界面契约见[代码入口与文档导航](#代码入口与文档导航)。

## 代码入口与文档导航

| 入口 | 职责 |
| --- | --- |
| `app/src/views`、`components`、`composables` | 原页面、共享交互与请求状态 |
| `app/src/api`、`domain`、`data` | 本地应用调用、账本类型/精度规则及 SQLite 事务/迁移/查询 |
| `app/src/platform`、`app/ios/App/App` | 原生桥接、生命周期、文件与外观能力 |
| `app/test-support`、`app/native-tests`、`app/ios/App/NativeTests`、`app/ios/App/UITests` | 隔离合成场景、原生 SQLite 与 XCUITest；不进入生产包 |
| `scripts`、`config/ios-ci.json`、`.github/workflows` | 本地工具、套件登记与远端常规/可信回执门禁 |
| [AGENTS](AGENTS.md) | 项目特有约束、目录边界及规则读取时机 |
| [业务依据与历史追溯](#业务依据与历史追溯) | 原业务基线、离线改造决定及归档材料的使用边界 |
| [DESIGN](DESIGN.md) | 保留原页面的视觉、交互、组件与响应式契约 |
| [系统架构](agent-works/architecture/architecture-decisions.md) | 模块关系、运行链路、本地账本与数据恢复机制 |
| [CI 与验证工具架构](agent-works/architecture/ci-verification.md) | 规划、输入依赖、隔离缓存、可信结果与进程生命周期 |
| [版本与发布架构](agent-works/architecture/release-architecture.md) | 版本分配、随包构建、签名候选与交付归档机制 |
| [环境配置](agent-works/architecture/environment-configuration.md) | 工具链、测试配置、私密材料与证据位置 |
| [开发验证规范](agent-works/testing/guide.md) | 局部验证、失败锁、模拟器与真机边界 |
| [CI 选测与维护](agent-works/testing/guide.md#统一套件按需-ci-与最终验收) | 套件登记、触发/维护、公共检查复用、本地与远端双门禁及最终验收 |

代码、迁移、锁文件及实际报告是事实依据。旧 Web、服务器部署与 OpenAPI 不再是当前工程入口。

本地资料按[环境配置](agent-works/architecture/environment-configuration.md)隔离；真实账本、证书、凭据及备份不提交 Git。

本仓库未声明项目开源许可证；第三方依赖的许可证按锁定依赖及其自带 LICENSE 保留和遵守，不因旧工程退役删除 App 所需许可材料。
