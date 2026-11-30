# 版本与发布架构

## 用途与范围

- 读者与技术问题：

  面向发布维护者，解释随包构建、版本分配、签名候选与正式交付关联；操作顺序由 README 维护，测试范围和人工验收判据由测试规范维护。

- 依据范围与当前结论：

  依据 release CLI、版本配置、冻结基线及交付核验器描述当前机制。配置版本、某次候选和已交付状态分别核对；当前版本与交付摘要由 README 维护，逐候选状态读取原始清单与交付登记。

## 技术全景与边界

- 输入输出与调用者：

  输入是干净源码、显式发布类型、签名 Team/设备和真实验收结果；输出是不可覆盖的候选、签名安装记录和正式制品关联，不自动上传公开 Release。

- 组成与关系：

  准备版本 → 提交配置 → 构建签名候选 → 安装并确认打开 → 用户业务验收 → 本地及 PR 双门禁 → 本地 final 结果核验 → promote 同一制品。prepare 分配号码，candidate 构建，install 安装，accept 登记人工结论，promote 只归档，不重编译。

- 共用依赖与事实源：

  [版本配置](../../config/ios-release.json)、[冻结基线](../../config/ios-release-baseline.json)、[release CLI](../../scripts/ios-release.mjs)和[发布实现](../../scripts/lib/ios-release.mjs)是机制来源；[系统架构](architecture-decisions.md)维护数据库/恢复，[验证专题](ci-verification.md)维护结果可信性，[README](../../README.md#版本与候选出包)维护操作。

## 核心机制

### 机制：版本准备与占号

- 目标与入口：

  [版本配置](../../config/ios-release.json)分别维护 App version/build、schemaVersion 和 backupFormatVersion；App 发布准备不自动改变数据库或备份格式。发布者按交付变化显式选择 patch/minor，不从提交标题猜测；跨到稳定版 1.0.0 的主版本决定另行明确。操作入口见 [README](../../README.md#版本与候选出包)，实现为 [ios-release.mjs](../../scripts/lib/ios-release.mjs)。

- 处理与结果：

  版本计算以配置中的已分配版本为基准：patch 递增末位，minor 递增中间位并将末位归零，build 同时加一。`preparation` 保存本轮类型及原基准，同轮同参数重试复用号码；开启下一轮须用 `--from` 显式匹配当前已分配版本。切换本轮类型、过时基准、非法值或溢出拒绝。无参数 prepare 只同步已配置版本；check 只读；普通测试、重复 candidate、重签和 promote 均不分配号码。

- 数据、权限与状态：

  准备与出包共用占号校验，在写入版本文件前核对本机 `.local/ios/candidates/` 和 `.local/ios/releases/`，pending/失败目录也占号。新分配不能接管已有号码；带 preparation 的合法同轮重试仅复用相同版本/build 与当前源码。没有 preparation 的旧配置允许同源同步，不分配新号码。任一目录中的不同源码、同源码不同版本或更高 build 冲突均拒绝，合法目录不能遮蔽其他冲突；合法较低 build 历史不阻断新一轮。

- 配置与扩展：

  App version/build、schemaVersion 和 backupFormatVersion 分开演进；新迁移、备份格式兼容及旧定义冻结见[原生数据连接与迁移](architecture-decisions.md#机制原生数据连接与迁移)。

- 失败与资源边界：

  App package/lock 与 Xcode 消费配置先完整预检，再逐文件原子替换，权威配置最后提交；命令锁和版本锁拒绝并发写入。占号或预检失败时不写配置；同步中断由 check 拒绝漂移，确认旧进程已退出后重试同一准备命令，按原权威版本收敛、不跳号。冲突不通过自动跳号、删除旧制品或手改准备记录处理。

- 局部风险与复核：

  版本回归检查同轮/下一轮、跨分支占号、中断重试和并发；普通构建不占新号，失败候选仍占号，不能删除旧制品腾号。

### 机制：随包构建与签名候选

- 目标与入口：

  构建由 [ios-app.sh](../../scripts/ios-app.sh) 调用 app 的 `native:sync`：Vite 将 Vue 编译至 app/dist，Capacitor 将资源复制到原生 App/public，并生成配置和 CapApp-SPM 清单。配置不接受环境变量覆盖远程地址，未配置 `server.url`；WKWebView 从 `capacitor://localhost` 随包入口加载，HTML 的 CSP 将资源连接限制为自身。SwiftPM 清单由 CLI 生成，不维护另一份手工副本。[生成适配](../../scripts/normalize-capacitor-spm.mjs) 的 `--prepare` 在 sync 前从锁定 CLI 自带模板补齐缺失的 CapApp-SPM 文件（包含 Swift target 源），使干净检出也选择 SPM；已有工程与生成物不被准备阶段覆盖。普通构建和局部分层构建共用该入口。CLI 8.6.2 在 tools 5.9 清单中生成 `.iOS(.v27)`，sync 后同一脚本将这一已知形态转换为等价的 `.iOS("27.0")`；形态变化时明确失败，升级 CLI 时需重新评估。npm 依赖由 app/package-lock.json 锁定，原生远程依赖由 [Package.resolved](../../app/ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved) 固定，禁止自动漂移。

- 处理与结果：

  候选在干净提交上核验版本、生产资源和真实签名。Personal Team 保存签名 App/xcarchive；付费路径由 Xcode 实际导出 IPA 并单独核验 IPA 内签名、Bundle、Team 及设备授权，未实测不能记通过。

- 数据、权限与状态：

  候选目录包含源码 SHA、版本/build、签名方式和唯一制品 ID；签名私钥、凭据及设备描述文件不提交 Git 或混入生产资源。安装只向授权设备覆盖安装并启动，不卸载 App；安装成功只证明打开就绪。

- 配置与扩展：

  签名身份来自本机 Xcode 与钥匙串；描述文件是 Apple 对 App、Team、设备及有效期的授权，不因重复构建保证延期。到期重新有效签名并覆盖安装；身份变化先通过完整外部备份迁移。参数和目录见[发布入口](../../README.md#版本与候选出包)。

- 失败与资源边界：

  构建与取消沿用受管预算和[进程清理](ci-verification.md#机制进程与设备生命周期)；失败保留 pending 诊断，旧候选/正式制品不覆盖。生产包不含探针、测试写入口或真机验收自动通过逻辑。

- 局部风险与复核：

  AI 核对签名、安装和打开就绪；真机操作结束须关闭本轮 Device Hub 预览，用户独立做业务验收。权限、系统信任和凭据只在 Apple/Xcode 系统界面操作。

### 机制：签名维护收尾

已交付 App 内容不变时，签名维护沿用原包的源码和版本/build，不能将当前工具源码变更冒充新的业务包。收尾由 [retainSignatureRenewal](../../scripts/lib/ios-signature-maintenance.mjs)消费原交付归档、续签字节、真实安装回执及打开就绪观察，复用签名检查器核验 Team、App、设备和有效期。它不补写人工业务通过或 final，不改变普通新版本的双门禁和最终验收要求。

安装包和必要原件进入独立、不可覆盖的 `signature-maintenance` 制品，维护索引位于 `.local/ios/maintenance/signature-renewals.json`。发布意图先落盘，归档核验完成后才解除源目录的显式保护并移除临时重复包；失败保留源包，重试承接同一归档。首次启动失败及后续就绪原件分别保留，不用后者覆盖前者。

[续签回收器](../../scripts/lib/ios-renewal-cleanup.mjs)只消费已登记的 `signature-maintenance` 归档；原正式交付包不进入该回收路径。普通安装与续签收尾共享设备/App 安装登记（`.local/ios/maintenance/installed-apps.json`），并以封存安装原件复核，按真实安装时序而非归档顺序识别替代。登记反映项目流程最近确认的操作，不持续读取手机状态；外部安装后的核对与继续维护条件见[安装登记与设备核对](../testing/guide.md#安装登记与设备核对)。历史无该登记时由已归档安装原件回推，材料缺失或时序歧义时保留。共享规划与执行入口强制提供权威引用读取器；回收前重读引用与包身份，先保存回收意图，再隔离并删除旧 App；原始清单及签名/安装材料保持不变，索引另记替代关系、可复核的安装原件关联、回收状态和有序时间，并由当前状态、重试及发布查询共用校验。中断续作核对剩余字节归属；已回收材料只作关联记录，完整包核验继续拒绝，版本占号不释放。操作与保留条件见[测试规范](../testing/guide.md#本地产物保留与自动清理)。

### 机制：候选签名与交付归档

- 目标与入口：

  [promote](../../scripts/lib/ios-release-build.mjs)消费候选、人工安装/反馈记录、对应 PR 双门禁和显式提供的完整 final 目录；不因 CI 常规通过自动发版。

- 处理与结果：

  经[最终候选核验器](../../scripts/lib/ios-release-final.mjs)只读重验固定套件、原件、当前生产内容与可比工具链，并调用[共享结果与失败屏障](ci-verification.md#机制结果登记封存与失败屏障)。后续失败、取消或未完成不能被旧成功覆盖；归并的恢复专项负面仍须由其后开始的完整原生验证承接。

- 数据、权限与状态：

  原候选字节、清单和签名不改写；promote 复制已验收的同一包，并在 .local/ios/deliveries 保存人工结果、双门禁和最终结果的关联/摘要。正式制品在 .local/ios/releases，与候选及测试中间产物分开。历史交付不追写新验收，重签生成新制品，不覆盖旧包。

- 配置与扩展：

  生产内容变化时推送前取得对应候选的人工业务通过；纯测试/文档/开发工具变化不触发，生产内容相同才可复用结论。分流归[设备选择](../testing/guide.md#离线-app-设备选择)，参数及执行顺序归 README，正式包保留归[产物规则](../testing/guide.md#本地产物保留与自动清理)。

- 失败与资源边界：

  缺少或过时 final、失败/取消/未完成、错误授权、人工通过记录缺失或格式不合法及双门禁未通过均拒绝归档；不补写旧报告或刷新摘要绕过。原正式交付包、当前手机包和有效验收引用不得回收；旧续签维护包须满足专用条件，设备状态不明时先按[安装登记与设备核对](../testing/guide.md#安装登记与设备核对)处理。受保护材料超限按既有规则预警或阻止新增。

- 局部风险与复核：

  [人工记录核验](../../scripts/lib/ios-manual-acceptance.mjs)检查签名、通过状态、生产输入/候选关联及 scope 非空和格式，不能自动判断实际业务覆盖是否充分或人在手机上完成了哪些操作。范围是否满足本次交付要求须依据用户实际反馈和约定人工判断；缺项不得以机器核验通过补记。归档核验不启动设备或补做验收，付费真实出包、覆盖升级和新装仍分别读取其验收状态。

## 接入、扩展与变更影响

- 消费与接入方式：

  以[README 发布流程](../../README.md#版本与候选出包)执行 prepare、candidate、install、accept、promote 和 verify；不要把测试构建目录当作已签名交付包。

- 扩展与兼容边界：

  修改版本准备须同步 package/lock/Xcode 消费设置并保留占号规则；修改数据格式须遵守系统的历史迁移和备份算法冻结，不仅递增版本数字。

- 依赖及消费方影响：

  门禁及结果原件的信任判据只由验证专题维护；发布维护者消费判据并保存关联。路径/变量归环境配置，操作归 README，验证范围归测试规范，不在本篇重复命令册。

## 验证入口与已知限制

| 验证或风险事项 | 条件与入口 | 证据状态及位置 | 结果或影响 | 后续处理 |
| --- | --- | --- | --- | --- |
| 版本与归档协议 | [发布回归](../../scripts/tests/ios-release.test.mjs)及[协议回归](../../scripts/tests/ios-verification-policy.test.mjs) | 代码/回归可追溯；工具夹具不证明真实签名 | 校验分配、拒绝和归档机制 | 按变更定向运行 |
| 人工功能交付 | [README](../../README.md#版本与候选出包)与本机候选/交付登记 | 免费功能版的实际范围和通过记录由上述入口维护 | 不自动继承到新生产内容 | 新内容绑定实际候选重新验收 |
| 延期专项 | [README 当前交付状态](../../README.md)及[设备选择](../testing/guide.md#离线-app-设备选择) | 未验证项目以当前交付状态为准；历史依据从[历史归档](../README.md#历史归档)追溯 | 未执行项不能标成通过；默认性能判据使用模拟器 | 按后续明确范围执行，不自动重跑 |
