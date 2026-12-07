# 开发验证规范

本指南维护改动后的验证选择、执行入口与完成判据。先按实际风险选择最低充分检查；需要隔离执行和正式报告时再使用 CI 入口。日常验证、推送门禁和最终交付分别判断，不以其中一项通过推定其余完成。

参考：[项目与工具链入口](../../README.md#离线-ios-app-开发入口) · [CI 与验证工具机制](../architecture/ci-verification.md) · [环境及私密配置](../architecture/environment-configuration.md) · [系统与数据契约](../architecture/architecture-decisions.md) · [发布机制](../architecture/release-architecture.md)。页面改动同时读取 [DESIGN 响应式契约](../../DESIGN.md#8-responsive-behavior)。命令默认在仓库根目录执行。

## 验证选择与完成条件

按下表选择本项目入口，维护项见[变更维护与验证](#变更维护与验证)。工程、页面、签名安装和人工业务验收分别判断。

| 改动或目的 | 首选检查 | 需要扩大时 |
| --- | --- | --- |
| 金额、日期、SQL、迁移及业务状态 | 对应领域/真实 Node SQLite 测试 | 原生桥、事务/文件生命周期再选原生 SQLite；不因 SQL 改动默认运行触摸套件 |
| Vue 请求、搜索、草稿、偏好及取消 | 对应组件、store/composable 的 Vitest | 键盘、选择器、滚动或触摸命中变化再选 UI 单例 |
| Swift、桥接、文件与外壳 | 对应 hosted XCTest | 原生呈现/实际触摸再选 XCUITest；升级中断使用成对场景 |
| 验证脚本、选测、缓存及报告协议 | 对应 scripts/tests/ios-*.test.mjs 的定向回归 | 实际构建、安装、驱动或生命周期行为改变才补相关受管模拟器场景 |
| 页面、样式与响应式 | 契约/组件检查及受影响状态的实际页面观察 | 共享布局、首次适配或最终复核再覆盖小/默认/大 iPhone 与方向矩阵 |
| 纯文档 | 事实/有效要求审查、documents 引用/锚点及指南契约检查 | DESIGN 另选 design-contract；随包或被代码加载的 Markdown 保留 App 检查，不按后缀豁免 |
| 发布候选 | 固定 final、本地及远端门禁、候选人工验收 | 仅按明确范围增加实体系统或真机量化专项 |

本地与远端共用登记、规划及结果校验。远端仅运行常规和可信元数据核验，不启动模拟器；平台受阻时本地独立工作可继续，合并及交付仍须取得实际门禁成功。

## 工程检查

先满足 README 的 Node/Xcode 与锁定依赖前提；不安装或启动旧 Web、Java、PG。资源由脚本生成，不手工修改 dist、原生 public 或 SPM 生成文件。

| 入口 | 覆盖与边界 |
| --- | --- |
| `npm run check:app` | 全部 App 单测及同次覆盖率、工具回归、类型、随包/探针构建、资源与设计门禁；不启动设备 |
| `npm run build:ios-app` | 未签名 iPhone Release 构建及资源检查；不证明签名或安装 |
| `npm run check:ios-app:simulator -- --from PATH` | 原生 SQLite、正式初始化/升级、字典及业务服务、文件和三阶段中断恢复；须满足下述完整入口资格 |
| `npm run check:ios-app:touch -- --from PATH` | Release App 完整原页面触摸及真实回读；各组独立准备，不替代手机业务验收 |
| `npm run debug:ios-app -- list` | 列出当前 check、原生用例及场景；实际选项以调度器输出为准 |

设计契约由 [designContract.spec.ts](../../app/src/app/designContract.spec.ts)核对组件/页面登记与原布局基线，未作为机器目标的消费者仍按影响复核。授权样式退役须保持有效声明、媒体条件和优先级，不能刷新原始摘要扩大例外。资源静态门禁不证明所有动态间接路径不可达；正式存储仍须经原生集成验证。

### 发布验证

出包协议回归入口 [ios-release.test.mjs](../../scripts/tests/ios-release.test.mjs)，版本/签名机制见[发布专题](../architecture/release-architecture.md)，命令见 [README](../../README.md#版本与候选出包)。验证同轮/下一轮、占号冲突写入前拒绝、原配置/旧制品保持、中断/并发、真实双门禁及 final 原件关联；App/IPA 分别核验，归档文件集合及字节不可被篡改、补缺或覆盖。工具替身不证明真实签名/安装；安装兼容及容量专项按[安装兼容与容量验收](#安装兼容与容量验收)执行，未执行项保持未验证。

发布协议夹具固定历史版本起点并同步所有版本消费方，不继承仓库当前发布轮；依赖选测的版本变更须相对实际输入构造真实差异，避免发布递增后测试失效。

### 安装兼容与容量验收

原延期的有数据覆盖升级、独立新装及性能容量汇总均采用隔离模拟器验收，不要求另行真机验收。普通新生产候选的人工真机验收规则仍按[设备选择](#离线-app-设备选择)执行；付费签名的真实出包与授权核验不能由模拟器替代，继续单独保留待办。

| 专项 | 操作与完成判据 |
| --- | --- |
| 有数据覆盖升级 | 使用可核实版本和来源的旧、新模拟器 App，同 Bundle 保留容器覆盖安装。升级前保存完整清单与可恢复副本；升级后及重开后核对账目及关联、用户修改的字典、模板、偏好、双类型草稿、回收站和内部快照，稳定 ID、精确值及归属保持，且能继续写入。不能用空账本覆盖或只改版本标签代替真实升级 |
| 独立新装 | 在无既有 App 数据的独立受管模拟器安装目标包，经正式启动路径初始化；核对默认字典、完整偏好、schema 与迁移记录、空账本和草稿状态，重开不重复初始化，并完成代表性收支保存和持久回读。不得卸载手机现有 App 来准备环境 |
| 性能容量与汇总 | 按[iOS 交互与容量复核](#ios-交互与容量复核)核验 1 万/10 万条完整模拟器报告、实际阶段、同源关联及既有失败屏障。复用当前有效原件，只补缺失或失效项；汇总不执行可选的严格 device install-gate，不把模拟器报告记作真机量化通过 |

记录实际包、设备、数据集与覆盖范围；范围变更本身不使未验证项通过。当前交付状态由 [README](../../README.md)维护，未执行的真机验证保持未验证。真实文件保护、硬件和付费签名等模拟器未覆盖能力不据此推定通过。

### 原生局部调试与完整验收

无需设备的最低层入口：

```bash
npm run debug:ios-app -- check --check app-tests --file src/domain/money.spec.ts
# --name 必须实际命中并通过，不接受零用例
npm run debug:ios-app -- check --check app-tests --file src/domain/money.spec.ts --name 'multiplies price and quantity'
npm run debug:ios-app -- check --check app-build
npm run debug:ios-app -- check --check probe-build
npm run debug:ios-app -- check --check resources --target source
npm run debug:ios-app -- check --check native-build --scheme App --configuration Debug
```

`script-tests` 实时保留测试进度，超时后从最后用例及原日志定位；仍须整组实际执行并通过报告对账。它不接受文件/名称筛选；局部工具回归直接使用 `node --test --test-name-pattern '实际用例名' scripts/tests/ios-xxx.test.mjs`。Vitest 争用资源时可为本次命令设置 `VITEST_MAX_WORKERS=2`，不延长时限或停止其他服务。

需要设备时由 create 新建本轮独立 iPhone 14 Pro Max / iOS 27.0，将输出的绝对会话路径保存到 `IOS_DEBUG_SESSION`；不能填入用户已有设备或另一轮目录：

```bash
npm run debug:ios-app -- create
npm run debug:ios-app -- run --session "$IOS_DEBUG_SESSION" --case NativeTests/NativeSqliteTests/testRejectUnownedTestContexts
npm run debug:ios-app -- run --session "$IOS_DEBUG_SESSION" --scenario entry-cycle
npm run debug:ios-app -- suspend --session "$IOS_DEBUG_SESSION"
# 全部定位及复验结束后关闭；run 可恢复尚未关闭的会话
npm run debug:ios-app -- close --session "$IOS_DEBUG_SESSION"
```

- `--case` 使用 list 输出的完整 target/class/method；`--scenario` 用于多步骤链路，选择器自动带必要前置并列出实际项。未知或不能独立执行的步骤不手工拆开，XCTest 按方法名词典序执行，不按参数顺序推定。
- 初始化失败先核对本轮 result/timings 及启动、App stdout/stderr、账本就绪和停止日志，保留设备与有效构建/安装，只重做失败层。不得仅因超时 close/create、删除 DerivedData 或重新编译；实际包变化/损坏或设备丢失须有证据。
- 初始准备与 UI 预启动不作冷启动性能；局部及完整 UI 入口均在同一测试启动窗口内预启动 App，首个业务用例仍须满足原功能断言，耗时按下方分类记录。就绪须证明 WebContent 已绘制、控件和完整键盘可用；前台、SQLite 就绪或输入辅助栏不能替代。输入不重放，不关闭空闲等待；精确值用新 AX 查询在同一单调 3 秒窗口内读取，迟到或卡住不得延长等待。截图/OCR 可辅助可见文字定位，不能替代金额精确回读或无障碍验收。
- UI 结果须有实际触摸完成信号、同安装/数据集的夹具与 SQL/文件回读、完整成功终态；不能从失败运行摘取绿色。夹具只准备必要前置，不预写待验业务终态；回归须覆盖实际使用的完整与局部准备入口。适用数据集、版本、金额、关联、默认配置及派生搜索键须保持正确，额外写入拒绝通过。
- 完整触摸入口的隔离清单拒绝负例须明确以守卫失败及预期退出 65 结束，并核对未写入业务。该负例之后固定重启同一受管设备、保留 UUID/账本/清单，再准备正例，不套用局部免重启例外。普通失败返回 65 不算隔离负例通过。

完整入口不接受任意过滤；局部回执用于启动和修复资格，已完成阶段仅按检查点协议复用：

```bash
# 使用对应局部成功命令实际输出的 EVIDENCE 路径
npm run check:ios-app:simulator -- --from "$IOS_NATIVE_EVIDENCE" --session "$IOS_DEBUG_SESSION"
npm run check:ios-app:touch -- --from "$IOS_TOUCH_EVIDENCE" --session "$IOS_DEBUG_SESSION"
# 同输入同平台公共工程阶段可复用，仍实际执行原生/业务阶段
npm run check:ios-app:touch -- --from "$IOS_TOUCH_EVIDENCE" --common-from "$COMMON_DIRECTORY" --session "$IOS_DEBUG_SESSION"
# 先局部修复失败目标，再从同会话的已结束失败运行续验
npm run check:ios-app:touch -- --from "$IOS_REPAIR_EVIDENCE" --common-from "$COMMON_DIRECTORY" \
  --session "$IOS_DEBUG_SESSION" --resume-from "$IOS_FAILED_TOUCH_RESULT"
```

完整触摸仅复用已完成测试及 SQL/文件回读的连续阶段前缀；`--resume-from` 须指向同会话已结束的失败运行，阶段依赖、源码快照、封存及后续失败按[检查点机制](../architecture/ci-verification.md#机制结果登记封存与失败屏障)核验。无检查点、回读未完成、取消/清理未完成、材料改变或未知数据集均不追认；恢复失败保留现场与补偿材料。明细分页限定本场景资金渠道，保留前序账目及原日期；完整与局部夹具分别校验，续验仅恢复后续所需上下文，不删除前序样本或从页面反推预期。阶段回归见 [ios-touch-checkpoints.test.mjs](../../scripts/tests/ios-touch-checkpoints.test.mjs) 与 [ios-touch-inputs.test.mjs](../../scripts/tests/ios-touch-inputs.test.mjs)。

历史局部来源先按实际请求或套件目标核对，不因无关历史的批量比较超限重跑页面；同输入缓存只复用已核验的源码关系，成功、失败及取消终态仍重读原件。

保存回读应显式覆盖检查点保留的输入日期，不以执行当天筛选替代原始日期断言。局部修复应保留续验来源的安装与数据集；若调试入口需要冷重装，使用另一受管会话。来源会话已发生受管重装时，须先核验当前安装、基线及修复结果的归属，备份当前合成现场，再恢复检查点对应的精确安装与合成快照；不适用于未知账本，不以修改摘要或放宽续验检查代替恢复。

| 条件 | 必须满足的边界 |
| --- | --- |
| 首次完整运行 | 当前输入及适用环境的受管局部成功回执，实际命中、原日志、封存及外层成功均可核验；先校验再生成资源 |
| 完整失败、取消、未完成或同输入新局部失败 | 对每个相关目标取得晚于其最近失败的真实成功；旧成功、无关用例、取消、缓存命中或改跑其他完整套件不能解除 |
| 多项修复 | `--from` 可重复传入 1–32 份，按目标和时间独立覆盖；本地 CI macos 完整组默认 App 测试前置保留，另可追加最多 31 份。不为合成一份回执重跑已修项 |
| 完整复验 | 每个输入/故障事件只允许初验加一次局部修复解锁的复验；再次失败须改相关输入后局部验证。触摸续验按权威发布的最后完成阶段归属故障事件；同一阶段失败不重置次数，只有实际完成后续阶段才形成新事件。源码往返及与失败阶段无关的变化保留历史次数，通过后无新故障拒绝重跑 |
| 缓存与公共检查 | 只复用输入、环境、实际输出及来源一致的成功。失败层须真实重做；缓存恢复不清除完整失败锁、次数或跨套件限制，后续通过 `--from` 保留真实修复来源 |
| 业务结果汇总 | 局部 UI 可汇总实际目标，但必须同宿主/工具链、会话/设备和业务基线，满足封存、双信号及后续失败屏障。原生局部不替代完整 SQLite，容量单例不替代完整规模 |

安装来源与业务来源分开核验。有效业务可按[安装来源承接机制](../architecture/ci-verification.md#机制结果登记封存与失败屏障)引用实际安装成功，保留原时间；缓存命中不修复更新的安装失败，附带用例失效也不直接使安装失效。

本地门禁与归档共用[阶段判据](../architecture/ci-verification.md#机制结果登记封存与失败屏障)：完整 hosted XCTest 只证明 App/Debug 安装；UI runner、设备准备、启动及业务/回读须分别具有对应原件，准备成功不解除业务或数据错误。

公共来源用 `--common-from`；原生/UI 局部成功已有真实编译阶段时可直接复用，也可用 `debug check` 定向补失败阶段，无需另跑独立编译。消费按[编译修复机制](../architecture/ci-verification.md#机制执行输入与场景依赖)和[公共复用](../architecture/ci-verification.md#机制公共检查复用)核验原日志、封存、输入与外层终态；缓存命中或延后完成时间不算修复。编译不代替单测、恢复或业务验收，登记损坏不得删除状态或修改报告放行。

标准 `check:ios-app:simulator` 使用 `--common-from` 且完整成功，但尚未进入 CI 套件登记时，可复核后登记，不能为补登记重复执行。参考目录必须是同输入的既有本地 CI 计划，含 `native-sqlite` 及同一公共前置；新目录仅汇总原件，不更新执行时间或取得完整候选资格。缺少该关联或核验失败时保持未登记，规则见上述 CI 结果机制。

```bash
npm run ci:ios-app -- register --results "$IOS_NEW_RESULTS" \
  --input "$IOS_REFERENCE_CI" --from "$IOS_COMPLETE_NATIVE_RESULT"
```

设备编译失败可用 `node scripts/ios-app.mjs ios-build --common-from RUN_DIRECTORY` 复用有效公共检查，成功后将新工程结果作为 `--from`。工程前置重验设备构建与资源原日志，只证明实际阶段，不证明安装或业务；不能用模拟器构建替代设备构建。

旧 UI 准备故障按[准备阶段证明](../architecture/ci-verification.md#机制结果登记封存与失败屏障)补验：`native-build` 只证明对应 UI Release 编译，初始化/启动须有当前有效输入的受管 UI 成功原件。只处理本套件业务来源会话/设备的准备缺项，不为准备层重跑业务组合；替换设备须具备自身完整业务及准备成功，不能用另一设备成功解除旧业务失败。

安装承接的拒绝边界由 [ios-delivery.test.mjs](../../scripts/tests/ios-delivery.test.mjs)回归，较新安装失败仍须实际修复，不为补安装登记重复已通过业务。

精确 App 用例失败可使用失败后通过的 common 或携带有效公共原件的 ios-build 作为前置，目标须在其已核验 Vitest 原报告中明确通过；摘要只有组成功而缺少该用例时，仍需补对应的精确 App 检查。

| 判据 | 执行与处理 |
| --- | --- |
| Agent 任务时限 | 每轮用户请求由 Agent 从开始执行时自行计时，默认最多 2 小时，包含定位、修改、工具及 CI 等待；子命令、重试或阶段切换不重新计时。到点停止继续工作，保留现场并报告阶段耗时、原因及未完成项；不以脚本统一截止时间代替 Agent 控制 |
| 业务耗时 | 既定响应、启动及性能耗时目标继续测量，超标记录为 `business-timeout` / `observed-over-target`，不终止后续程序；保持实际值和未达标结论，任务结束统一汇报告警，不将超时写成达标 |
| 功能结果 | 错误数据、内存/资源非耗时判据失败、实际断言失败、缺报告、未就绪、取消及不完整终态仍不能通过；耗时告警不能替代成功结果，也不解除相关失败锁 |
| 系统期限 | 网络请求、OS 后台窗口、预期中断准备 120 秒、设备关闭及取消清理按各自安全协议处理；这些期限不充当 Agent 总时限。无法取得结果仍记失败或未完成 |
| 清理 | 取消及失败保留既有有界补偿，主因与清理异常分别保留；不重新开始验证或以收尾为名续跑任务 |

已完整通过且仍满足当前业务/性能判据的严格预算旧结果，仅在已审定的执行封装版本等价时只读复用；未知生产者变更保持失效，旧失败、取消与未完成记录继续跨等价摘要拦截。

独立执行的虚拟时钟和受控进程夹具须隔离外部进程域；精确预算断言同时控制单调时钟和墙钟，触发超时时推进相应虚拟时间，不只缩短定时器。测试系统期限或父进程取消时显式注入对应上下文，普通子命令不继承已退役的整轮倒计时。生产子命令继续登记受管进程归属；执行环境相关改动须覆盖嵌套取消、补偿清理及真实宿主的放行器选择，不能只验证裸终端或 SDK 平台伪装场景。

新结果区分功能错误、业务耗时告警、系统期限、取消、基础设施及清理失败。先按类别定位，只补失败目标及受影响依赖；旧失败不会因取消整轮程序计时而变为成功。告警保留在本次阶段/观测及命令结果中，Agent 结束时汇总真实告警，故障注入回归不算实际业务超时。

计时观察与错误分类复用[执行策略](../../scripts/lib/ios-execution-policy.mjs)；普通构建、测试和源码核对不设置统一自动终止器。真实功能失败停止相关链路，主失败及清理异常同时保留。命令锁遗留先核对 owner PID 与后代确已退出，再处理精确锁；不清空共享目录或夺其他任务锁。执行期间输入改变不能认定当前版本通过。原始报告、工作区状态、失败锁和固定摘要不改写，关闭设备也不删除这些材料。关闭会话不影响完整封存结果的只读复核；实际续验与账本恢复仍要求开放且归属匹配的受管会话。

#### 设备恢复与重启

局部 UI 的恢复条件由 [needsSimulatorRecovery](../../scripts/lib/ios-debug.mjs)统一判断：

- 最近相关测试失败/未完成，或已经实际发起 App 启动但初始化失败/未完成时，下一轮重启同一受管设备。后来的构建、安装及准备失败不能遮住历史；成功测试可解除恢复需求。未发起启动或已进入夹具后的拒绝不新增需求，但仍追溯更早故障。
- 免再次重启仅适用于最新的同会话/设备 Release UI 失败：未取消、已实际重启、失败只在首次 App/XCTest 启动及基线恢复前的 stop-reset；恢复、停止及成功启动终态日志必须完整、有序且归属一致。已有启动、测试、基线恢复记录，或材料损坏、时间异常、取消时不适用。
- 此例外只复用设备准备，不生成测试成功或清除失败锁。stop-reset 尚未触及夹具的故障，可由同会话/设备/环境中更晚、实际执行停止子步骤的成功初始化解除该阶段；即使账本准备缓存复用，也不声称重新初始化数据库。用例和回读仍须通过，不能仅凭缺少基线字段放行。

用本轮日志和必要的有界进程采样区分 XCUITest、WebKit 与 SQLite 卡点；Device Hub 显示连接只在有本轮关联证据时隔离，不推断所有超时同因。旧制品仅辅助定位。具体恢复拒绝样例由 [ios-debug.test.mjs](../../scripts/tests/ios-debug.test.mjs)维护，定位后只补实际缺项。

## 统一套件、按需 CI 与最终验收

套件与影响路径唯一登记在 [ios-ci.json](../../config/ios-ci.json)，下方清单由机器生成。选择、输入及结果机制见[CI 专题](../architecture/ci-verification.md)；实际名单以 `list/plan/status:local` 为准。新增普通测试由既有入口发现，不手写第二份套件表。

| 范围 | 选择与使用 |
| --- | --- |
| `change` | 本地固定基础 + 自动命中专项，完整触摸/容量/安装保留 deferred；只补必要本地缺项 |
| `pull-request` 或 `change --execution remote` | 只运行常规，必要本地专项列在 localRequired，未执行范围列在 deferred，不记为通过 |
| `scripts` | 工具回归、Gitleaks、actionlint；不编译 App、不启动设备 |
| `app-common` | 全部 App 单测与覆盖率、工具回归、类型/随包/探针构建、资源及设计门禁 |
| `app-tests` | 测试专属改动的类型检查、全部 App 单测及同次覆盖率；不取得完整工程或候选资格 |
| `app-engineering` | 按变更的 App 类型/生产及探针构建、全部单测/同次覆盖率、资源和退役门禁；工具模块另选，不生成 common 复用能力 |
| `tools-*` | Linux 工具模块；选中文件整份执行，文件/参数/平台/原报告对账，不冒充完整 scripts |
| `common` | 固定常规、未签名 iPhone SDK 编译及依赖审计；无设备 |
| `app` | 本地工程、iPhone 构建及原生 SQLite，不含完整页面触摸 |
| `final` | 本地固定完整候选：工程、Release 构建、原生 SQLite/成对恢复、完整触摸、两种规模、依赖和历史密钥审计；不能删除固定最小项或由局部拼接代替 |
| `recovery`、`scale-10000`、`scale-100000` | 本地显式专项，使用既有成对恢复或 Capacity 执行器 |
| `install-gate` | 可选的严格真机容量汇总，显式提供可信 Mac 的工程、签名及两种规模真机原件；默认交付不要求 |
| 单套件名 | 显式运行登记套件；远端只开放 scripts/common/change/dependency-audit |

已有完整专项仍有效时，用 `assemble-final` 汇总固定 final，来源须唯一覆盖全部必需套件；缺项按单套件补齐。汇总不执行测试或扩大覆盖，重读原计划、报告与组终态，保留原时间。新旧输入及审计分组兼容按[执行输入机制](../architecture/ci-verification.md#机制执行输入与场景依赖)核验，不补写旧计划或以失败审计组回退到旧成功。

历史公共前置及触摸检查点按[只读历史核验](../architecture/ci-verification.md#机制结果登记封存与失败屏障)复用，不要求恢复已回收构建缓存；这不证明当前常规检查，也不能用于实际续验。已审定封装过渡仍须核对原冻结摘要、原件及后续失败，未知变化拒绝兼容。

完整触摸后的 UI 专项失败须由其后实际开始并完整通过的同专项承接，按[结果屏障](../architecture/ci-verification.md#机制结果登记封存与失败屏障)核验并保留来源；不改变旧完整触摸时间、范围或完整/恢复专项复验要求。

干净 runner 的 `dependencies` 入口必须能在尚未安装解析器时启动；解析器在实际语法分析时加载。依赖准备失败仍为失败，不以本机已有依赖证明干净检出可用。

```bash
# 变量来自各次实际输出的结果目录；COMMON_CI 为 common 范围，HISTORY_CI 为 secrets-history。
npm run ci:ios-app -- assemble-final --results "$FINAL_DIRECTORY" \
  --from "$COMMON_CI" --from "$NATIVE_CI" --from "$TOUCH_CI" \
  --from "$SCALE_10000_CI" --from "$SCALE_100000_CI" --from "$HISTORY_CI"
```

完整触摸可用已通过的同输入公共工程结果作为 `--from` 与 `--common-from`，避免重复公共检查；执行完成后登记原件，原生完整登记沿用原参考计划。登记、汇总和发布仍检查后续失败，不修改原报告或刷新执行摘要。

```bash
npm run ci:ios-app -- register --results "$TOUCH_CI" \
  --input "$COMMON_CI" --from "$TOUCH_FULL_RESULT"
```

`native-sqlite` 完整流程已覆盖三阶段成对中断，和 recovery 同时命中时按固定语义归并。独立恢复失败/取消/未完成仍要求其后开始的完整原生验证；所有消费入口同判据，不因归并省略原失败。完整前置及复验限制继续适用。

Swift 用例选测调整运行 [ios-swift-selection.test.mjs](../../scripts/tests/ios-swift-selection.test.mjs)，并联查 ios-measurement 的结果复用与失败屏障回归：无关文本不得建立调用依赖，真实及未知影响不得漏选；选测变化不刷新执行摘要或原报告。机制见[场景依赖](../architecture/ci-verification.md#机制执行输入与场景依赖)。

### 本地提交、推送和合并

```bash
npm run setup:local -- --base codex/offline-ios-app
npm run status:local
npm run verify:local
npm run push:local
```

setup 仅安装本仓库受管 hooks、保留原 hooks，不改全局 Git；用 status 核对基线/启用状态。每位开发者独立创建钥匙串私钥和登记公钥，不能复制私钥；登记失败停止。位置见[环境配置](../architecture/environment-configuration.md#离线-app-原生测试配置)。

| 时点 | 执行动作 |
| --- | --- |
| 开发 | 单文件/单用例/小场景；保存文件、启动服务不自动全跑 |
| pre-commit | 轻量核验暂存登记与生成文档，串联原 hook，不启动原生专项；允许保存待验提交 |
| post-commit | 更新本提交待验清单，不运行测试/原生工具链，不把待验记通过 |
| status:local | 只核对有效签名深核缓存；缓存缺失或失效显示尚未核对，不扫描全部历史、不执行测试，不把未知状态判为漏测 |
| verify:local | 显式核对并补缺失/失效专项；复用当前有效深核缓存，无缓存时只核对所需范围。UI 部分有效时分别列业务缺项与准备缺项，不自动重跑整套；完成后准备推送快验。同提交重新签发记录时，只刷新匹配当前 head 的已有 PR 元数据 |
| 推送准备（push:local） | 建立 Git 源码推送连接前完成深度核验和签名回执发布；读取适用原件、失败登记、基线及人工验收，生成本机签名的快验材料；源码 HEAD 只绑定本次发布；同基线、同必需定义及执行输入，工具链/原件/失败登记未变时，跨提交复用签名深核缓存，再签发当前 HEAD 的回执。仅交付文档变化重算当前身份及选测，不重复深扫；文档若实际参与执行输入仍使对应缓存失效 |
| pre-push | 只检查准备材料签名、当前 head/base/远端/环境、notes、只读工具链身份及实际读过的原件内容和目录成员；新增失败、取消、未完成或原件变化使准备失效。缺失时立即拒绝并提示 push:local，不在 Git 连接内深扫或启动测试。仅本回执 notes-only 发布豁免自身引用，混合或错误远端不豁免 |
| PR/合并 | `CI common result` 与 `Local evidence result` 均须成功，分支保持最新；合并不自动重跑本地门禁。远端绿色不能替代设备或人工结论 |

`missingPreparation` 单独列出编译等前置缺口，不把它扩散为业务用例重测。`missingCases` 是当前缺少可消费证明，不表示从未测过；回查执行前登记、实际日志与终态后，才能判断历史执行及当前复用资格。

首次创建 PR 及向已有 PR 推送新提交时，由对应 PR 事件触发双门禁，推送脚本不重复派发。重新核对/签发记录时，先请求匹配当前 head 和默认主线的已有 PR 核验，再写入准备缓存；新提交尚不匹配远端 PR 时不派发。缓存有效后，推送失败重试无需重复请求；请求前或缓存写入前中断则重新准备，不能因缓存复用漏验。请求已受理但缓存尚未写入时中断，重试可能重复请求只读核验，不重复本地测试；请求受理不等于核验通过，合并仍等待双门禁。

准备缓存与签名记录须对应同一 head/base、tree、分支、远端及环境；身份在查询返回、密钥读取和缓存发布时复核，变化即停止，PR 返回基线不符须重新准备。发布后身份变化的缓存仍只属于原快照。源码按已核对 SHA 推送，保留非快进拒绝；amend 不自动强推。纯说明/工具变更无本地必需项时，只核对提交及推送目标，不引入原生工具链或干净工作区前置。并发及失效机制见[可信本地入口](../architecture/ci-verification.md#机制统一规划与可信远端)。

刷新请求失败明确报错，仅失效本次未变化的派生快验缓存；原件、签名记录、失败锁及并发产生的新缓存保留。旧协议准备缓存不能证明刷新已请求，须重新准备，仍复用有效深核结果。签发过期重新核验，有效输入不重测。回执机制见[可信远端](../architecture/ci-verification.md#机制统一规划与可信远端)。

核验可信工作流的依赖前置时，确认仅安装可信基线 App 锁文件中的依赖；不安装 PR 依赖、不执行依赖安装脚本或启动设备。解析器缺失先修准备顺序，不能缩小范围或刷新摘要放行。

### 远端触发与对账

[offline-ios](../../.github/workflows/offline-ios.yml)在 PR opened/synchronize/reopened/ready_for_review/edited 时自动执行常规，包含更换目标分支后重新规划；同一 PR 新运行取消旧运行，取消不算通过。没有 PR 的普通分支 push 和普通标签不触发；手动及专用 ios-ci 标签只开放上述远端范围。完整、恢复和容量只在本地。依赖审计默认分支每天 UTC 21:17（北京时间次日 05:17）执行，也可显式请求；漏洞失败，网络/服务错误记受阻，不自动升级、接受风险、豁免或无限重试。审计使用独立 `audit` 组执行及归档；受阻时只重跑该组和汇总，不重跑已通过的 Linux/macOS。审计只核对锁定 npm/Swift 项，不保证操作系统或全部代码无漏洞。

[local-evidence](../../.github/workflows/local-evidence.yml)从受保护基线只读核验 PR 本地及必要人工元数据并发布独立状态，不执行 PR 代码。可信基线与候选要求取并集，候选不能降低自身要求。更换基线或修改选择器后沿所有消费入口核对，未知/缺源/不能证明的影响保守保留；纯测试、说明与无关依赖不因此扩大原生或 UI。机器策略变化在远端基线生效前保留待验。

公开仓库的自动可信核验由仓库 `Settings → Actions → Policies` 中的定向事件策略允许：仅匹配 `.github/workflows/local-evidence.yml`，启用 `pull_request_target` 和保留的 `workflow_dispatch`，不改变其他工作流或令牌权限。创建/更新 PR 自动产生可信门禁；策略及触发故障须明确报告，不静默切换备用入口。手动入口用于同提交记录刷新或明确请求的故障恢复，只核验元数据、不重复本地测试；读取型 `Verify PR local receipt` 不能替代 `Local evidence result`。后续修改仓库安全策略仍须取得授权，配置机制见 [GitHub 官方说明](https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution)。

```bash
gh workflow run local-evidence.yml --ref codex/offline-ios-app -f pr_number="$PR_NUMBER"
```

```bash
npm run ci:ios-app -- docs             # 检查生成区；更新时显式追加 --write
npm run ci:ios-app -- plan change --base "$(git rev-parse HEAD^)"
# 使用本次 plan 输出的 directory；只运行计划中实际存在的组
npm run ci:ios-app -- run --results "$IOS_CI_RESULTS" --group linux
npm run ci:ios-app -- run --results "$IOS_CI_RESULTS" --group macos
npm run ci:ios-app -- result --results "$IOS_CI_RESULTS"
# 本地执行组可追加 --session 复用本轮设备，结束 suspend
```

change 使用已核实完整 base SHA，head 为当前检出提交；本地规划同时包含未提交/新建/删除与改名双向路径。固定或单套件无需 base。远端手动 change 还须填写 base_revision；专用标签为 `ios-ci/<scripts|common|dependency-audit>/<唯一名称>` 或 `ios-ci/change/<完整base SHA>/<唯一名称>`，固定 SHA 后不重写。普通测试不会创建标签或等待远端。

`simulator-boot` 按启动可达路径选测，并以同一投影绑定证据输入；仅文档等 Linux 叶子变化不要求启动模拟器。共享启动/超时/进程、会话归属、取消或收尾变化以及无法判定的分流仍保留检查。回归见 [可信选测](../../scripts/tests/ios-trusted-selection.test.mjs)及[输入测量](../../scripts/tests/ios-measurement.test.mjs)。旧证据不自动升级，可信基线仍要求的门禁不得由候选自行豁免；`ciBootScope=2` 在可信基线生效前，旧基线的完整生产者判据继续进入本地待验及签发范围。

仓库根目录与 agent-works 下的普通说明文档仅选 Linux 的 `documents`、secret 和工作流静态检查；DESIGN 另选 `design-contract`，不连带构建、覆盖率或完整工具回归。`documents` 检查根目录及 architecture/testing 正文、本轮其他未归档 Markdown 的仓库引用/锚点、套件生成区，并运行指南命令、可信依赖说明及制品引用保护这三项定向契约；外部链接和私有制品不联网或读盘验证。事实、有效约束及职责编排仍需审查。实现见 [ios-document-checks.mjs](../../scripts/lib/ios-document-checks.mjs)，可用 `plan documents` 或 `plan design-contract` 后按上述 run/result 入口验证。

`ciCheckScope=2/3` 保留以下细分，固定 `scripts/common/app/final` 的能力下限不变：

- App 改动仅含 `app/src/**/*.spec.ts`、`app/vitest.config.ts` 或已证明仅供测试的依赖差异时，选择 `app-tests`。测试源码/配置须在变更前后均不被构建消费；显式 Vite 配置及其本地导入、模板/样式/HTML 资源引用也纳入判断，动态配置、加载、文件枚举、未知入口或依赖分析失败保留 `app-common`。全部单测、类型及同次覆盖率仍实际执行并对账，不能用过滤执行或旧覆盖率替代。共享夹具、探针、生产源码、构建配置及其他代码混改仍保留完整检查。
- 工具改动仅命中已登记 `commonOnlyScriptFiles` 的既有测试，且前后均无平台逻辑、导入/加载范围不变且可解析时，该改动不触发无关 macOS 回归。新增/删除测试、未知文件、平台或加载变化、共享工具及编排变化继续保留 macOS 回归。

版本 3 另将 App 路径触发的生产工程检查转为 `app-engineering`，保留原有构建命令及全部 App 单测/覆盖率，并独立运行真实仓库的退役门禁；构建、探针和资源检查仍经受管 `debug check`，保持空间准入、租约、原件和终态约束。未能确认的测试专属输入仍用原 `app-common`；显式完整范围及非 App 的 common 触发不改变。

Linux 工具按登记中的 `toolModules` 选择，测试文件唯一归属模块，每个选中文件整份执行，不接受名称过滤。前后两侧导入与已登记 CLI/文件/配置消费者取并集；发布测试的冻结文件/片段从两侧发布基线提取，删除冻结项仍保留原消费者。例如迁移 SQL 保留调试、缓存、场景与发布消费者，页面组件保留实际读取它的调试回归。新增/删除/未登记测试、缺源、未知输入或加载、跨出已知源码范围的导入、解析或预算失败回退完整 `scripts`；锁定依赖及共享规划、执行、报告、进程、登记和工具链变化仍整组。模块登记不视为 App 运行机制覆盖，不能取消未知源码的原生兜底。宽执行输入摘要保持不变。

定向工程/模块执行在本地开始前写入独立运行记录，失败、取消或未完成保留；套件及组终态均成功才结束本轮运行标记，不清除此前失败，并发写入互不覆盖。工具模块失败保留整组工具修复要求，后来的局部成功不能解除旧整组失败或生成完整 common 通过。

App 目录内 Markdown 保守保留 App 检查及未知运行源码的原生兜底；文档专项不视为运行机制覆盖，人工验收继续按真实生产输入判断。Linux 按选测执行工具回归、App 检查及安全/工作流/审计；macOS 执行登记的平台敏感工具文件和真实 iPhone SDK 编译/资源检查，不重复 Linux 的 App 单测和整套工具回归。平台清单由 config/ios-ci.json 的 macosScriptFiles/commonOnlyScriptFiles 维护；未知新文件默认双平台，公共专属文件出现显式平台分支时拒绝省略。Linux 成功不能登记为 macOS 原生通过。缺少能力版本的策略保留旧选测，版本 2 不自动取得版本 3 的模块和 App 工程细分；可信基线与候选的本地必需项继续取并集，候选不能自行豁免基线门禁。

result 必须对账计划、实际套件/用例、阶段、原始日志、平台、源码、范围及同一 attempt，失败/取消/TODO/空执行/缺报告/非法跳过/篡改均拒绝；组收尾和外层终态也须成功。Linux 只接受登记的精确 macOS 专用 SKIP 名称及数量，macOS 不允许跳过。独立恢复、公共检查及局部目标的新失败不能被旧成功覆盖。套件报告未生成时仍保留入口/阶段日志；仅 final 全部必需项及清理成功才能称完整候选。

App 覆盖率随同次全量测试采集，原件及当前源码清单、计数和映射必须完整；真实零覆盖保留，整轮无执行点不能伪装 100%，目前不设虚构百分比门槛。不同平台不共用结论。原始公共来源可在同计划同平台重读后复用，不共享设备业务阶段。

套件登记/分流改变时，定向核对 ios-ci、ios-delivery、ios-retired-styles、ios-scope 和 ios-verification 的实际消费断言；预期由契约确定，不由被测登记动态生成或放宽成子集。进程协议回归覆盖正常/短宽限取消、监听失效必须失败、嵌套/补偿及外层先强杀、故障注入仅命中目标阶段、归属隔离与快照失败；就绪后取消，以独立单调截止避免等待执行超时冒充取消，主因和清理异常同时保留，生产预算不变。工具回归不证明真实模拟器或页面通过。

### 生成套件清单

下列区块由 `npm run ci:ios-app -- docs --write` 更新，普通 docs、pre-commit 及远端规划检查实际版本；不手工维护生成区；生成器不自动暂存，核对后随登记提交，不把表存在当作路径覆盖已完备。

<!-- ios-ci-registry:start -->
变更固定基础：secrets, workflow-quality；F 仅用于尚未命中已知专项的运行期源码。路径先命中下表，再由可信差异分析排除普通 TS 的局部纯类型变化（AST 识别的导出契约及默认赋值导出保守保留）、按 Swift 用例及共享辅助的实际依赖细分；未知或无法解析时保守保留。这些运行期细分不取消常规检查；App 工程/测试与工具平台/模块另按 ciCheckScope 细分，固定完整范围不变。

| 套件 | 能力 | 执行环境 | 固定范围 | 影响规则 |
| --- | --- | --- | --- | --- |
| secrets | 仓库 secret 检查 | linux；本地/远端常规 | common, scripts, app, final | 显式选择 |
| scripts | 验证工具回归 | linux；本地/远端常规 | scripts | R1<br>R23<br>R24 |
| simulator-boot | 独立模拟器启动与关闭，不编译或验收 App | macos；仅本地按变更 | 单套件/按变更 | R2 |
| scripts-macos | macOS 编排与隔离回归 | macos；本地/远端常规 | scripts | R1<br>R23<br>R24 |
| app-common | App 单测、类型、随包构建与资源门禁 | linux；本地/远端常规 | common, app, final | R3<br>R23 |
| app-tests | 测试专属改动：类型、全部 App 单测及同次覆盖率 | linux；本地/远端常规 | 单套件/按变更 | 测试专属细分 |
| native-build | macOS 专项工具回归与未签名 iPhone Release 构建 | macos；本地/远端常规 | common, app, final | R4 |
| native-sqlite | 原生 SQLite、升级、文件快照与桥接集成 | macos；仅本地按变更 | app, final | R4<br>R5<br>R6 |
| touch | 完整原页面触摸与 SQLite 回读 | macos；本地按需/最终 | final | 显式选择 |
| dependency-audit | App npm 与 Swift 锁定依赖 OSV 审计 | linux；本地/远端常规 | common, final | R16 |
| ui-entry | 复用原生局部场景 entry-cycle | macos；仅本地按变更 | 单套件/按变更 | R7<br>R9<br>R15 |
| ui-personal | 复用原生局部场景 personal-cycle | macos；仅本地按变更 | 单套件/按变更 | R7<br>R10<br>R15 |
| ui-lifecycle | 复用原生局部场景 lifecycle-cycle | macos；仅本地按变更 | 单套件/按变更 | R11<br>R15 |
| ui-query | 复用原生局部场景 query-cycle | macos；仅本地按变更 | 单套件/按变更 | R8<br>R12<br>R15 |
| ui-query-input | 复用原生局部场景 query-input | macos；仅本地按变更 | 单套件/按变更 | R12<br>R15 |
| ui-reports | 复用原生局部场景 report-cycle | macos；仅本地按变更 | 单套件/按变更 | R8<br>R13<br>R15 |
| ui-merge | 复用原生局部场景 merge-cycle | macos；仅本地按变更 | 单套件/按变更 | R14<br>R15 |
| ui-paging | 复用原生局部场景 paging-merge | macos；仅本地按变更 | 单套件/按变更 | R14<br>R15 |
| ui-unit-paging | 复用原生局部场景 paging-disable | macos；仅本地按变更 | 单套件/按变更 | R14<br>R15 |
| ui-dictionary-0 | 原字典单用例 test00EightOriginalEntries | macos；仅本地按变更 | 单套件/按变更 | R6<br>R14<br>R15 |
| ui-dictionary-1 | 原字典单用例 test01CreateProduct | macos；仅本地按变更 | 单套件/按变更 | R14<br>R15 |
| ui-dictionary-2 | 原字典单用例 test02RenameProduct | macos；仅本地按变更 | 单套件/按变更 | R14<br>R15 |
| ui-dictionary-3 | 原字典单用例 test03CreateCategory | macos；仅本地按变更 | 单套件/按变更 | R14<br>R15 |
| ui-dictionary-4 | 原字典单用例 test04CreateUnit | macos；仅本地按变更 | 单套件/按变更 | R14<br>R15 |
| ui-dictionary-5 | 原字典单用例 test05CreateFunding | macos；仅本地按变更 | 单套件/按变更 | R14<br>R15 |
| ui-dictionary-6 | 原字典单用例 test06DisableCandidates | macos；仅本地按变更 | 单套件/按变更 | R14<br>R15 |
| ui-dictionary-7 | 原字典单用例 test07RestoreCandidates | macos；仅本地按变更 | 单套件/按变更 | R14<br>R15 |
| ui-report-dimensions | 九类支出、五类收入及质量线索的原生排行下钻 | macos；仅本地按变更 | 单套件/按变更 | R8<br>R13<br>R15<br>R17 |
| ui-data-management | CSV 文件、加密备份、恢复拒绝/确认与清空后的外部恢复 | macos；仅本地按变更 | 单套件/按变更 | R15<br>R18 |
| ui-ios-interaction | 原生横竖屏中文/数字键盘、日期与候选、保存可达和返回草稿 | macos；仅本地按变更 | 单套件/按变更 | R15<br>R19 |
| recovery | 原生迁移三阶段成对中断恢复 | macos；仅本地按变更 | 单套件/按变更 | R21 |
| scale-10000 | 10000 条独立 Release 模拟器原生、页面、冷启动与组合内存观测及性能退化判定 | macos；本地按需/最终 | final | R7<br>R8<br>R9<br>R12<br>R13<br>R15<br>R17<br>R20<br>R24 |
| scale-100000 | 100000 条独立 Release 模拟器原生、页面、冷启动与组合内存观测及性能退化判定 | macos；本地按需/最终 | final | R7<br>R8<br>R9<br>R12<br>R13<br>R15<br>R17<br>R20<br>R24 |
| install-gate | 可信手动输入：完整工程候选、签名检查与两种规模真机报告汇总 | macos；本地按需/最终 | 单套件/按变更 | 显式选择 |
| workflow-quality | 固定 actionlint 全部工作流语法与表达式检查 | linux；本地/远端常规 | common, scripts, app, final | 显式选择 |
| secrets-history | 显式固定 Gitleaks 全部已获取 Git 历史扫描 | linux；本地/远端常规 | final | 显式选择 |
| ui-recovery-snapshot | 内部快照恢复 | macos；仅本地按变更 | 单套件/按变更 | R22 |
| ui-recovery-startup | 启动失败恢复 | macos；仅本地按变更 | 单套件/按变更 | R22 |
| documents | 文档引用、锚点、登记生成区及指南/制品保护定向契约 | linux；本地/远端常规 | 单套件/按变更 | R25<br>R27 |
| design-contract | DESIGN 页面与组件登记的定向契约，不构建 App | linux；本地/远端常规 | 单套件/按变更 | R26<br>R27 |
| app-engineering | 按变更的 App 工程：全单测/覆盖率、类型/生产及探针构建、资源与退役门禁 | linux；本地/远端常规 | 单套件/按变更 | 按变更消费者细分 |
| tools-app-boundaries | Linux 工具模块：app-boundaries | linux；本地/远端常规 | 单套件/按变更 | 按变更消费者细分 |
| tools-resources | Linux 工具模块：resources | linux；本地/远端常规 | 单套件/按变更 | 按变更消费者细分 |
| tools-dependencies | Linux 工具模块：dependencies | linux；本地/远端常规 | 单套件/按变更 | 按变更消费者细分 |
| tools-planning | Linux 工具模块：planning | linux；本地/远端常规 | 单套件/按变更 | 按变更消费者细分 |
| tools-evidence | Linux 工具模块：evidence | linux；本地/远端常规 | 单套件/按变更 | 按变更消费者细分 |
| tools-processes | Linux 工具模块：processes | linux；本地/远端常规 | 单套件/按变更 | 按变更消费者细分 |
| tools-artifacts | Linux 工具模块：artifacts | linux；本地/远端常规 | 单套件/按变更 | 按变更消费者细分 |
| tools-release | Linux 工具模块：release | linux；本地/远端常规 | 单套件/按变更 | 按变更消费者细分 |
| tools-scenarios | Linux 工具模块：scenarios | linux；本地/远端常规 | 单套件/按变更 | 按变更消费者细分 |

| 规则 | 路径 | 排除 | 命中套件 |
| --- | --- | --- | --- |
| R1 | scripts/**, .github/**, .githooks/**, config/ios-ci.json, package.json, .nvmrc, agent-works/testing/**, config/ios-security-exceptions.json, config/ios-measurement-v1.json | agent-works/testing/**/*.[mM][dD] | scripts, scripts-macos |
| R2 | scripts/lib/ios-processes.mjs, scripts/lib/ios-process-scope.mjs, scripts/lib/ios-process-launch.sh, scripts/lib/ios-process-launch.mjs, scripts/ios-app.mjs, scripts/lib/ios-app-full.sh, scripts/lib/ios-host-diagnostics.py, scripts/lib/ios-simctl.mjs, scripts/lib/ios-simctl-sync.mjs, scripts/lib/ios-boot-proof.mjs, scripts/lib/ios-ci-run.mjs | 无 | simulator-boot |
| R3 | app/** | 无 | app-common |
| R4 | app/package*.json, app/**/Package.resolved, app/capacitor.config.ts, app/ios/**, scripts/normalize-capacitor-spm.mjs, scripts/ios-storage-policy.mjs, scripts/toolchain.sh | **/*.spec.ts | native-build, native-sqlite |
| R5 | app/data/**, app/src/data/**, app/src/platform/**, app/native-tests/**, app/test-support/**, app/src/app/**, app/src/router/** | **/*.spec.ts | native-sqlite |
| R6 | app/index.html, app/src/main.ts, app/src/App.vue, app/src/stores/bootstrap.ts | 无 | native-sqlite, ui-dictionary-0 |
| R7 | app/src/components/ProductCombobox.vue, app/src/components/NameSuggestionCombobox.vue | **/*.spec.ts, **/*.d.ts | ui-entry, ui-personal, scale-10000, scale-100000 |
| R8 | app/src/components/DictionaryFilterPicker.vue | **/*.spec.ts, **/*.d.ts | ui-query, ui-reports, ui-report-dimensions, scale-10000, scale-100000 |
| R9 | app/src/views/EntryView*, app/src/views/Expense*, app/src/views/Income*, app/src/components/entry*, app/src/components/ExpenseEntryForm.vue, app/src/components/IncomeEntryForm.vue, app/src/components/Entry*.vue, app/src/components/AmountField.vue, app/src/api/expenses.ts, app/src/api/incomes.ts, app/src/api/localEntries.ts | **/*.spec.ts, **/*.d.ts | ui-entry, scale-10000, scale-100000 |
| R10 | app/src/views/ProfileView*, app/src/stores/preferences*, app/src/components/*Template*, app/src/components/*Draft*, app/src/views/LedgerEntryPreferenceView.vue, app/src/components/DailyEntryPicker.vue, app/src/stores/theme.ts, app/src/components/ExpenseEntryForm.vue, app/src/components/IncomeEntryForm.vue, app/src/api/preferences.ts, app/src/api/dailyTemplates.ts | **/*.spec.ts | ui-personal |
| R11 | app/src/views/Adjustment*, app/src/views/Recycle*, app/src/components/Adjustment*.vue, app/src/components/Recycle*.vue, app/src/components/ExpenseAdjustment*.vue, app/src/views/LedgerView.vue, app/src/components/LedgerContextActions.vue, app/src/api/expenseAdjustments.ts, app/src/api/ledgerLifecycle.ts | **/*.spec.ts | ui-lifecycle |
| R12 | app/src/views/LedgerView*, app/src/components/Filter*, app/src/components/*Search*, app/src/components/GlobalLedgerSearch.vue, app/src/api/ledgerEntries.ts, app/src/components/LedgerContextActions.vue, app/src/components/LedgerListItem.vue | **/*.spec.ts, **/*.d.ts | ui-query, ui-query-input, scale-10000, scale-100000 |
| R13 | app/src/views/Report*, app/test-support/report*, app/src/components/Report*.vue, app/src/api/reports.ts | **/*.spec.ts, **/*.d.ts | ui-reports, ui-report-dimensions, scale-10000, scale-100000 |
| R14 | app/src/views/me/dictionaries/**, app/src/components/Dictionary*, app/src/api/dictionaries.ts | **/*.spec.ts, app/src/components/DictionaryFilterPicker.vue | ui-merge, ui-paging, ui-unit-paging, ui-dictionary-0, ui-dictionary-1, ui-dictionary-2, ui-dictionary-3, ui-dictionary-4, ui-dictionary-5, ui-dictionary-6, ui-dictionary-7 |
| R15 | app/src/App.vue, app/src/components/AppShell.vue, app/src/components/AppDialog.vue, app/src/components/BottomNavigation.vue, app/src/components/ScrollRegion.vue, app/src/components/CompactSelect.vue, app/src/components/DateTimeControl.vue, app/src/components/DictionaryPicker.vue, app/src/components/FundingChannelPicker.vue, app/src/components/UnsavedChangesDialog.vue, app/src/styles/**, app/ios/App/UITests/**, app/ios/App/NativeTests/OwnedSimulatorTestContext.swift, app/src/components/AppStateBlock.vue, app/src/components/AppAsyncRegion.vue, app/src/components/AppRequestError.vue, app/src/components/CachedPageView.vue, app/src/components/AppToast.vue, app/src/components/ComboboxField.vue, app/src/components/DictionaryCombobox.vue, app/src/components/AnchoredDropdown.vue, app/src/components/PageWorkspace.vue, app/src/components/AppDrawer.vue, app/src/components/FormField.vue | **/*.spec.ts, **/*.d.ts | ui-entry, ui-personal, ui-lifecycle, ui-query, ui-query-input, ui-reports, ui-merge, ui-paging, ui-unit-paging, ui-dictionary-0, ui-dictionary-1, ui-dictionary-2, ui-dictionary-3, ui-dictionary-4, ui-dictionary-5, ui-dictionary-6, ui-dictionary-7, ui-report-dimensions, ui-data-management, ui-ios-interaction, scale-10000, scale-100000 |
| R16 | app/package*.json, app/**/Package.resolved, scripts/lib/ios-audit.mjs | 无 | dependency-audit |
| R17 | app/src/data/reports/**, app/test-support/dimensionReport*, app/src/composables/useReportData* | **/*.spec.ts, **/*.d.ts | ui-report-dimensions, scale-10000, scale-100000 |
| R18 | app/src/data/management/**, app/src/components/DataManagementActions.vue, app/src/components/DataExportAction.vue, app/src/api/exports.ts, app/src/platform/ledgerTransfers.ts, app/src/platform/backupLifecycle.ts, app/src/views/ProfileView.vue, app/src/stores/bootstrap.ts, app/src/components/SettingsGroup.vue, app/ios/App/App/LedgerDataFiles.swift, app/ios/App/App/LedgerFilesPlugin.swift, app/ios/App/App/Info.plist, app/src/data/entries/querySql.ts, app/src/data/ledgerDatabase.ts, app/src/components/LedgerRecoveryDialog.vue, app/src/platform/recoveryState.ts | **/*.spec.ts | ui-data-management |
| R19 | app/src/platform/textScale*, app/src/composables/useKeyboardViewport*, app/src/components/AppShell.vue, app/src/components/PageWorkspace.vue, app/src/main.ts, app/ios/App/UITests/**, app/src/App.vue, app/src/components/EntrySaveBar.vue, app/src/components/BottomNavigation.vue, app/ios/App/App/LedgerFilesPlugin.swift, app/src/platform/appearance*, app/ios/App/App/LedgerAppearancePlugin.swift, app/src/components/AnchoredDropdown.vue | **/*.spec.ts | ui-ios-interaction |
| R20 | app/src/data/**, app/src/domain/**, app/src/platform/**, app/native-tests/**, app/test-support/**, app/ios/**, app/package*.json, app/vitest.config.ts, app/src/main.ts, app/src/App.vue, scripts/lib/ios-scale*, scripts/lib/ios-capacity*, scripts/toolchain.sh, app/src/views/ReportView.vue, app/src/views/LedgerView.vue, app/src/components/Report*, app/src/stores/bootstrap.ts, app/src/api/**, app/src/composables/useReport*, app/src/composables/reportChartRuntime.ts, app/src/composables/useIncrementalLedgerQuery.ts | **/*.spec.ts, **/*.d.ts, app/src/api/generated/** | scale-10000, scale-100000 |
| R21 | app/src/data/migrations/**, app/src/data/seed/**, app/src/data/management/**, app/src/data/ledgerDatabase.ts, app/src/platform/ledgerFiles*, app/ios/App/App/LedgerFilesPlugin.swift | **/*.spec.ts | recovery |
| R22 | app/src/components/LedgerRecoveryDialog.vue, app/src/components/DataManagementActions.vue, app/src/platform/recoveryState.ts, app/src/platform/ledgerTransfers.ts, app/src/data/management/**, app/src/data/ledgerDatabase.ts, app/src/stores/bootstrap.ts, app/src/App.vue, app/ios/App/App/LedgerDataFiles.swift, app/ios/App/App/LedgerFilesPlugin.swift, app/src/components/AppShell.vue, app/src/components/AppDialog.vue, app/src/components/BottomNavigation.vue, app/src/components/ScrollRegion.vue, app/src/components/CompactSelect.vue, app/src/components/DateTimeControl.vue, app/src/components/DictionaryPicker.vue, app/src/components/FundingChannelPicker.vue, app/src/components/UnsavedChangesDialog.vue, app/src/styles/**, app/ios/App/UITests/**, app/ios/App/NativeTests/OwnedSimulatorTestContext.swift, app/src/components/AppStateBlock.vue, app/src/components/AppAsyncRegion.vue, app/src/components/AppRequestError.vue, app/src/components/CachedPageView.vue, app/src/components/AppToast.vue, app/src/components/ComboboxField.vue, app/src/components/DictionaryCombobox.vue, app/src/components/AnchoredDropdown.vue, app/src/components/PageWorkspace.vue, app/src/components/AppDrawer.vue, app/src/components/FormField.vue, app/src/composables/useDialogController.ts, app/src/composables/useKeyboardViewport.ts, app/src/components/AppOverlayContent.vue | **/*.spec.ts, **/*.d.ts | ui-recovery-snapshot, ui-recovery-startup |
| R23 | config/ios-release.json, config/ios-release-baseline.json, scripts/ios-release.mjs, scripts/lib/ios-release.mjs | 无 | scripts, scripts-macos, app-common |
| R24 | config/ios-simulator-performance.json, scripts/lib/ios-simulator-performance.mjs | 无 | scripts, scripts-macos, scale-10000, scale-100000 |
| R25 | **/*.[mM][dD] | 无 | documents |
| R26 | DESIGN.md | 无 | design-contract |
| R27 | config/ios-ci.json, scripts/lib/ios-document-checks.mjs, scripts/lib/ios-ci-docs.mjs, scripts/tests/ios-artifact-initialization.test.mjs, scripts/tests/ios-measurement.test.mjs, scripts/tests/ios-artifacts.test.mjs, scripts/ios-document-checks.mjs | 无 | documents, design-contract |
| F | app/src/** | **/*.spec.ts, **/*.d.ts, app/src/api/generated/** | native-sqlite, scale-10000, scale-100000 |
<!-- ios-ci-registry:end -->

## 变更维护与验证

### 离线 App

| 变更 | 同步维护与验收重点 |
| --- | --- |
| 页面、主题、共享组件与响应式 | DESIGN 登记与消费者；四态、可达、方向、键盘、焦点与动态效果。先组件/契约，呈现变化再实测受影响页面 |
| 默认字典、偏好、草稿与模板 | 稳定 ID、版本及本地契约；新装/升级仅补缺省，保护用户修改，验证恢复/重置/重试、失效回退及数据集隔离 |
| 金额、SQL、索引与迁移 | 精确十进制、上海日历及真实查询计划；旧结构/算法冻结、事务/履历回滚、重跑和配置保护。按桥接/文件风险补原生 |
| 保存、调整、生命周期与查询 | 幂等、冲突、撤销、累计、分页/取消/旧响应及上下游；通过真实入口回读终态，不能只断言消息或返回码 |
| 导出、备份、恢复和清空 | 格式与版本、密码/完整性、快照、文件补偿、数据集和取消；未知终态拒绝重置，不用卸载解决 |
| CI/测试/本机清理与发布脚本 | 登记、输入、失败屏障、平台、报告和资源归属；改消费协议重读原件，不补字段或刷新摘要追认旧成功 |
| Capacitor CLI 的归档依赖 | 先执行 [CLI 模板解包回归](../../scripts/tests/ios-capacitor-template.test.mjs)及依赖审计，再核对随包构建/原生同步；手机业务验收按生产输入判定，不由开发工具版本变化直接触发 |
| 新测试或专项 | 普通测试自动发现；独立场景维护实际依赖、前置、夹具及回读，登记真实消费方并补正反例；不复制手写套件表 |

## 业务专项验证

以下是选择入口与验收边界；具体用例、合成数值与故障注入由链接的测试及共享场景维护。业务口径以[系统架构](../architecture/architecture-decisions.md)及领域契约为准，不把测试夹具变成另一套业务定义。

### 字典治理、初始化与生命周期的最小入口

文件选择沿用 `debug check --check app-tests --file <下表路径>`，可追加已存在的 `--name`；原生使用 `debug run --session "$IOS_DEBUG_SESSION" --case NativeTests/NativeSqliteTests/<方法>`。场景和必要前置以 list 输出为准，不为单项故障默认重跑业务组合。

| 变更或故障 | 最低层入口 | 需要桥接/原生行为时 |
| --- | --- | --- |
| 字典 CRUD、合并、引用及模板冲突 | [dictionaryService.spec.ts](../../app/src/data/dictionaries/dictionaryService.spec.ts) | testOfflineDictionaryGovernance；只定位时选 [scenarios.json](../../app/native-tests/scenarios.json) 的对应字典场景 |
| 默认项、用户修改保护及升级 | 上述字典文件中的升级测试、[ledgerDatabase.spec.ts](../../app/src/data/ledgerDatabase.spec.ts)，业务升级另选所属数据层文件 | 字典 `upgrade` 场景；正式升级中断用原有三阶段成对场景，不能只执行半流程 |
| 字典末页刷新、失败重试及过时补读 | [DictionaryDetailView.spec.ts](../../app/src/views/me/dictionaries/DictionaryDetailView.spec.ts) | 字典桥接页面选 testOfflineDictionaryPages；真实末页触摸再选 paging-merge / paging-disable |
| 清理收尾落盘失败及部分提交 | [lifecycleService.spec.ts](../../app/src/data/entries/lifecycleService.spec.ts) 的“最终状态”等对应测试 | testOfflineCleanupFinalization，不附带无关调整触摸链 |
| DOM/原生前后台资格和乱序 | [cleanupLifecycle.spec.ts](../../app/src/platform/cleanupLifecycle.spec.ts) | testOfflineCleanupForegroundState |
| 草稿后台窗口、同态去重及旧回执/到期回调 | [draftLifecycle.spec.ts](../../app/src/platform/draftLifecycle.spec.ts) | testNativeLifecycleDraftWindow；表单慢写另选 useLedgerDraft.spec.ts |

### 收支保存与编辑

先选 [entryService.spec.ts](../../app/src/data/entries/entryService.spec.ts) 与 [entrySubmission.spec.ts](../../app/src/components/entrySubmission.spec.ts)，原生用例 testOfflineEntryWrites 复用 [entryScenarios](../../app/test-support/entryScenarios.ts)。验证精确量价、引用/快照、原操作 ID 幂等重试、旧编辑冲突、回执丢失及写失败回滚、撤销、升级和用户配置保护；连接重开不能冒充 App 进程重启。

页面选 `entry-cycle` 连续覆盖支出保存/终止重启/编辑及收入保存并继续/备注编辑与另一类型草稿保护；共享同安装及自动化会话，步骤间不额外重置。只定位备注分别选 `income-note` 或必须先保存的 `income-note-after-save`；它们不能代替收支组合或解除完整组合锁。`keyboard-ready` 只建立空搜索键盘、不写业务或偏好，不能作为业务套件通过。仅处理已识别的系统键盘引导，不泛化关闭弹窗。

保存以持久结果、精确金额、撤销可用及停止后的 SQLite 回读为准；连续保存不丢另一类型草稿，编辑只改变约定对象/字段并正确更新版本及搜索键。截图和短暂成功提示不代替持久化。

### 草稿、偏好与模板

先选 [personalState.spec.ts](../../app/src/data/personal/personalState.spec.ts)、[useLedgerDraft.spec.ts](../../app/src/composables/useLedgerDraft.spec.ts) 和 [preferences.spec.ts](../../app/src/stores/preferences.spec.ts)；原生 testOfflinePersonalState 复用 [personalScenarios](../../app/test-support/personalScenarios.ts)。双类型草稿须保护最新输入，每轮失败续写有界，旧防抖不能额外写入；连续失败可重试，清除/换数据集后迟到任务不能复活。偏好保存/重置保护归属，模板只回填白名单、失效字段回退后复验，移除不误删其他模板或来源。

页面按影响选 `template-cycle`、`draft-relaunch` 或组合 `personal-cycle`；金额替换可单选 test22PrepareDualDrafts，再按需要补重启链。实际输入须完整替换，不能用 JS/改库代替；只读核对双草稿、模板/偏好及来源账目未被额外改写。具体前置由选择器带入，不重复无关模板或调整场景。

### 退款报销与回收站

先选 [lifecycleService.spec.ts](../../app/src/data/entries/lifecycleService.spec.ts) 及 [cleanupLifecycle.spec.ts](../../app/src/platform/cleanupLifecycle.spec.ts)，原生选 testOfflineAdjustmentLifecycle；页面选 `lifecycle-cycle` 或 list 中对应小场景。累计退款/报销、幂等、原支出删除/恢复、关联永久删除及过期清理须联动正确。

清理验证前台资格、DOM/原生乱序、时钟保护、有界批次及中断续作；最终状态落盘失败仍刷新已提交结果，部分失败进度真实，主失败与补偿原因保留。同态通知不增加草稿重试，旧回执/到期回调不能结束新后台窗口。生命周期数值与时钟口径引用系统机制，不在此另定义。

### 明细查询与搜索

先选 [ledgerQuery.spec.ts](../../app/src/data/entries/ledgerQuery.spec.ts)、[useIncrementalLedgerQuery.spec.ts](../../app/src/composables/useIncrementalLedgerQuery.spec.ts) 和 [GlobalLedgerSearch.spec.ts](../../app/src/components/GlobalLedgerSearch.spec.ts)；原生 testOfflineLedgerQuery。核对组合条件、20 笔稳定游标分页、跨午夜有界重建、空页/刷新失败保留适用列表、编辑返回深度及滚动位置，旧响应和销毁/取消重入不启动读取或覆盖结果。

页面 `query-cycle` 覆盖查询/筛选/编辑返回；`query-input` 只覆盖真实输入与粘贴的 200 个 Unicode 码点及第 201 个拒绝，不能以 DOM 组合事件回归冒充原生键盘/剪贴板实测。输入及精确回读前均须确认真实焦点与键盘就绪；超限字符必须实际发送，不能把未送达当作拒绝。清除、条件替换和离页取消旧防抖；输入法取消或超限回退只恢复一次未提交合法搜索，已提交值不重发。仅调度逻辑变更可复用范围匹配的原生结果。

### 导出、完整备份与清空

先选 [dataManagement.spec.ts](../../app/src/data/management/dataManagement.spec.ts) 及导出/草稿/前台/换库的实际消费者；原生选 testOfflineDataManagement、testDataFileSecurityAndSwitchRecovery。CSV 的筛选、精度、转义和公式防护须正确，真实查询计划命中导出索引；扫描量翻倍增长小于 2.5 倍，不能只查输出行数。备份须密码认证加密、完整且可升级，错误密码/篡改/截断拒绝；快照触发、七份轮换和残缺副本隔离不能阻塞健康主库。

页面按风险选 `data-cycle`、`data-backup`、`data-restore`、`data-clear` 或 `data-restore-clear`，选择器携带备份/预览等必要前置。创建与恢复使用经真实系统输入并确认完整交付的一致合成口令；只回读长度，不输出口令。保存提示或文件头不能代替外部文件的认证、恢复和业务回读。原生文件面板就绪仍计入单例预算；不另开系统文件 App，不写个人 iCloud，不预写恢复或清空终态。

换库须事先登记归属意图，取消/超时保留后在下一轮重置前核验真实终态；未知中间态、缺来源/外部文件或错数据集停止，不能卸载绕过。恢复核对全部对象、关系、偏好及草稿归属；清空逐项对照正式初始化的默认字典全字段与完整偏好，不能只计数。校验失败不登记/覆盖回执、不消费意图、不改原数据，失败锁保留。具体协议见[结果与隔离机制](../architecture/ci-verification.md#机制测试隔离与分层准备)。

### 内部快照与启动失败恢复

按[恢复机制](../architecture/architecture-decisions.md#机制备份快照与数据集切换)选 [ledgerDatabase.spec.ts](../../app/src/data/ledgerDatabase.spec.ts)、[dataManagement.spec.ts](../../app/src/data/management/dataManagement.spec.ts) 和 [DataManagementActions.spec.ts](../../app/src/components/DataManagementActions.spec.ts)；原生文件用例 testLedgerRecoveryFiles，页面分别选 test54InternalSnapshotRecovery / test55StartupSnapshotRecovery，不携带键盘或外部文件前置。

正常/启动失败入口共用校验、预览、取消与确认恢复；失败后旧确认失效，重新校验可重试。预览计数按对应操作前夹具精确核对，完整流程保留前序样本，不能套用局部固定计数或从页面反推预期。恢复应产生新数据集，完整业务/偏好/双草稿保持，源快照及清单不改写；启动故障原字节须保全。故障只注入本轮已停止且归属核验的 App；未知终态不消费意图，原失败锁保留。

### 总览与时间报表

先选 [reportQuery.spec.ts](../../app/src/data/reports/reportQuery.spec.ts)、[useReportData.spec.ts](../../app/src/composables/useReportData.spec.ts)、[ReportView.spec.ts](../../app/src/views/ReportView.spec.ts) 及 [dimensionReports.spec.ts](../../app/src/data/reports/dimensionReports.spec.ts)；原生分别选 testOfflineCoreReports / testOfflineDimensionReports。五种时间粒度的补零/累计、同比环比/历史覆盖、九类支出/五类收入、单位隔离和精确量价按系统报表契约验收。

质量历史须检查实际生产 SQL 的查询计划与扫描工作量：命中历史索引、无重复候选扫描或临时排序；数据/候选商品翻倍 VM 指令增长小于 2.6 倍，增加窗外或无关噪声小于 1.1 倍。查询次数和小夹具不能代替扫描或容量证明。

时间页面选 `report-cycle`；只定位总览/粒度可选 `report-overview-grains`、`report-grains` 或 list 中单例。报表及多维报表前置先复用本轮原生键盘就绪检查，再导航进入报表；不以其他运行曾出现键盘代替本轮准备。键盘前置等待真实搜索控件，仅通过原按钮关闭已确认的首次时钟基线提示，不自动忽略其他异常。资金渠道先点选真实可见的精确候选，未呈现时使用原搜索控件；两路均核对已应用的精确渠道及日期。日期和时段统一消费[绝对日期夹具](../../app/test-support/reportTouchFixture.json)，不取执行日/本月；先总览及日期准备，再两组粒度，编辑后再比较，不以参数顺序代替实际执行顺序。各粒度必须同时核对当前值、正确时段、可用下钻和合计/当期/累计精确金额，旧快照相同金额不得误过。总览流出与趋势净支出的符号按各自业务角色，不能混用；历史不足明确提示不可比较。

多维页面选 `report-dimensions` 或对应支出/收入/质量小场景；`report-dimension-details` 只补频次、质量及五类收入，使用前须确认其他组已有当前有效结果。排行和下钻控件须实际可见、可触摸并核对真实组成条数及返回维度。所有下钻固定展示快照的绝对范围，返回保留条件/位置，过时响应及刷新失败不误启下钻。各组用独立夹具，停止后只读核对业务未被分析改写；不把多维结果混作时间粒度通过。

## iOS 交互与容量复核

`ios-review` 核对六个个人页面及既有视口/方向下的名称、溢出、网络资源、原外壳、状态栏和文字大小通知；呈现按 DESIGN 实测。`ios-interaction` 覆盖横竖屏中文/数字键盘、保存可达/草稿保持及候选/原生日期；`ios-candidates` 只补后两项，保留真实前置。不能以英文输入替代中文组合输入，或仅凭 hittable 点击被固定栏遮挡的节点；横屏候选滚动须使用当前可见内容区，不能从屏外工具条发起手势。

三例准备只捕获正式空基线，不预写草稿；单例通过原页面建立必要初值，不依赖前一例残留，组合中已有有效初值时直接复用。完成后业务未额外入账、字典/无关偏好未改、草稿属于原数据集。SQL 回读与每例真实触摸信号同时必需，封存、归属和外层终态完整；单例或组合均按实际选择校验。具体夹具/信号格式由 [ios_interaction.py](../../scripts/fixtures/ios_interaction.py)、[触摸用例](../../app/ios/App/UITests/DictionaryTouchTests.swift)及协议回归维护。

容量使用 `scale-10000` / `scale-100000`，支持 -prepare/-native/-pages/-cold；-cold-01 至 -cold-05 仅作对应单例定位，不采 RSS、不拼接为完整规模。完整规模按准备→原生→页面→五次冷启动执行，独立 Capacity Bundle/Release 缓存，不替换普通 App；同轮源码/制品/设备/数据集及完整阶段、五份无重复样本、真实组合内存和外层成功共同证明完成。合法夹具复用不代替新测量，未知安装或旁路文件拒绝换库，提交前失败保留原库、提交后不回滚。

| 项目 | 通过判据 |
| --- | --- |
| 原生/页面 | 经正式服务和实际页面等待本轮查询/渲染并回读精确值；服务耗时或旧快照不能冒充页面时间 |
| 冷启动 | 每例先停止 App，不预启动；五次独立样本，既有表单就绪业务判据从启动前独立采样；自动化执行使用本轮共享预算，不再受 90 秒总命令或旧 60/180/900 秒执行上限误截。实际样本仍由性能判据判断，业务及系统明确期限不因此放宽 |
| 停止终态 | 正常退出或退出码 3 且明确 found nothing to terminate 才接纳已停止；其他退出/取消/超时及补偿异常保留失败 |
| 模拟器判据 | 按 [ios-simulator-performance.json](../../config/ios-simulator-performance.json)的可比环境和分规模上界重算，不自动接受当前数据为基线。两种规模的耗时超标均记 observed-over-target 并在任务结束告知；1 万条内存上界继续拦截，10 万条资源指标保留扩展观察；数据错误、崩溃、来源/隔离及报告缺失均拒绝 |
| 报告 | 原生/页面/冷启动及组合 RSS 指标齐全，样本和时间窗同源、有限、有序且位于实际阶段；源码/工具链/判据变化按输入规则失效，不向旧报告补字段或刷新摘要 |

夹具只在受管随机库构造，优化须保持原结构和约束；临时缓存须在成功或失败后恢复，并在业务测量前释放准备缓存页；收尾失败不能继续测量。保存超限时，从原日志的 `IOS_CAPACITY_SAVE_DIAGNOSTIC` 区分提交时未完成桥接、保存就绪和绘制收尾，诊断不替代正式耗时。

模拟器原生服务 3 次、文件 1 次、页面当前各 1 次、冷启动 5 次，只作现有环境退化判定；自动化冷启动是保守上界，不套用真机绝对阈值或宣称 30 次统计精度。App 与唯一对应 WebContent 的 RSS 合计，不混其他任务；真实设备的文件保护、VoiceOver 和硬件行为未实测则保持未验证。

严格 device 容量只在另行要求时启用 Capacity 的真机路径，NativeTests/DictionaryUITests 的模拟器守卫不变。它要求干净 Release、真实签名及同轮/设备的完整原件，至少 30 次交互、各 5 次重操作和完整窗口组合内存；不能用模拟器报告替代，未执行不阻断默认开发/合并/交付。

#### 可选真机量化的材料与命令

仅在明确要求严格 device 专项时使用；未执行保持未验证，不追加到默认交付。本路径由可信 Mac 使用独立 Capacity Release 构建采集真实数据，不接受模拟器材料。当前报告校验器限定 iPhone 14 Pro Max / iOS 27.2.1，设备/系统变化须先调整并验证校验口径，不能改旧报告适配。

```bash
# 每种规模各有一次真实运行的来源回执、成功测试日志及端到端采集
node scripts/ios-capacity-report.mjs "$CAPACITY_RECEIPT" "$NATIVE_TEST_LOG" "$CAPACITY_REPORT" "$DEVICE_CAPTURE"
# 正式 App 的真实签名核验；不生成证书、不代做人工验收
npm run ci:ios-app -- signing-check --app "$SIGNED_APP" --candidate "$SIGNING_CANDIDATE_JSON" --output "$SIGNATURE_REPORT"
# 同源码 final、签名和两种规模原始材料的只读汇总
npm run ci:ios-app -- install-gate --input "$INSTALL_INPUT_JSON" --output "$INSTALL_REPORT"
```

变量均为本次私有材料路径，输出使用新路径，不覆盖旧报告。 此处 candidate 是严格签名/容量汇总的 CI 元数据，须核对字段与来源，不能直接假定 release:ios 的候选清单格式相同。输入契约如下；字段和格式校验分别见 [capacityReport](../../scripts/lib/ios-capacity.mjs)、[signing-check](../../scripts/ios-signing-check.mjs)及[安装汇总入口](../../scripts/ios-install-gate.mjs)。

| 材料 | 必需来源与关联 |
| --- | --- |
| 容量来源回执与原始日志 | 同一次真实 Capacity 运行的 runId、源码/提交、制品、规模、设备及 Release/无调试器环境；日志须实际成功且只有一份原生观测 |
| DEVICE_CAPTURE | 原始页面/冷启动样本、逐项时间窗与组合内存，绑定上述运行及数据集；device 缺采集只能记 incomplete，不能以服务观测代替页面 |
| SIGNING_CANDIDATE_JSON | 与当前 CI sourceIdentity 一致的 `source`，以及 `configuration=Release`、`workingTree=false`、`debugger=false`、`appId`、`artifactHash`、`teamId`、`version`、`buildVersion`、`deviceId`；严格汇总另含 `capacityArtifactHash` 和 `measurementSourceHash`，正式 App 与容量包摘要分开 |
| INSTALL_INPUT_JSON | `ci`、`candidate`、`signature` 是上述同源码完整 final 的 ci-result.json、候选元数据及签名报告路径；`devices` 是两份规模材料 JSON 的路径数组，各文件内嵌原始 `receipt`、`observation`、`capture` 对象，不能直接替换成派生容量报告 |

signing-check 核对真实 App 字节、Bundle/版本/Team、证书/权限与描述文件设备授权及有效期；合成授权或仅编译不算通过。install-gate 重新对账 final 及原材料，要求两种规模同候选/设备/Team：两种规模耗时超标保留 observed-over-target 与告警，1 万条内存超标仍拒绝；缺项、混轮、Debug、错误签名/源码、稳定性及完整性错误均拒绝。该汇总不替代用户业务验收或正式 promote；付费签名及未执行的真机专项继续按真实状态记录。


工具协议/隔离先选 [ios-capacity.test.mjs](../../scripts/tests/ios-capacity.test.mjs)、[ios-debug.test.mjs](../../scripts/tests/ios-debug.test.mjs)、[ios-measurement.test.mjs](../../scripts/tests/ios-measurement.test.mjs) 及对应 App 测试；只操作合成数据、使用原生命令替身并恢复平台注入，不能跳过守卫或改共享夹具/生产预算。初始化失败先分离准备与测试卡点，保留缓存，不重跑已过规模。

## 本地产物保留与自动清理

[保留配置](../../config/ios-artifacts.json)是参数源；自动维护放在受管会话 suspend/close 收尾及发布、安装和签名维护边界，每个上海自然日最多尝试一次，低于 20 GiB 时可在这些边界提前维护。普通测试/构建前只做空间准入，提交/推送/状态查询/纯规划及远端不触发清理。维护前保护本轮输入、候选、会话及所读构建缓存；仅 source 检查不租用大构建，读取已编译包只保护对应缓存。轻量检查不要求大构建空间；大构建须至少 10 GiB 可用且满足预计新增量加 5 GiB。

新增会话的只读准入盘点现存会话数量与设备数据容量，未登记会话同样计入但不自动纳管；出包及归档准入盘点候选和发布制品容量。准入不生成删除计划，无关证据图不阻塞容量盘点；相关归属、回收状态或计量不完整仍拒绝新增。实际删除继续执行完整引用、身份及租约校验，扫描不完整时保留对象。

| 对象 | 当前策略摘要 |
| --- | --- |
| 已登记构建/依赖缓存 | 闲置 14 天，12 GiB 触发 LRU、目标 8 GiB；活动租约保护 |
| 受管模拟器 | 最多 2 个、设备数据预算 8 GiB；闲置 7 天可校验后关闭。合法未登记历史会话计数但不接管 |
| 无保护日志/成功附件 | 常规 7 天，日志/截图/覆盖率合计 1 GiB；有效引用、原始证据及必要失败记录保护 |
| 补充 xcresult | 7 天及 3 GiB；成功目标须全部已失效，无混合有效目标或未知状态。已修复失败至少保留 30 天，不能覆盖其他强保护 |
| 无引用候选 | 常规 14 天；失败 pending 超 7 天只回收可重建大文件，失败记录及日志保留 |
| 旧续签维护包 | 同设备/同 App 有更晚成功安装、旧签名已过期且无有效引用时，回收 App 字节；原清单、签名及安装关联保留 |
| 有效证据/原正式交付包 | 证据 8 GiB 预警，候选/正式合计 10 GiB 预警、预计 15 GiB 阻止新增；不强删有效证据或正式包，须人工迁移或决定 |

历史初始化使用 `npm run artifacts:ios -- inventory` 生成逐对象清单，随后用 `initialize INVENTORY_JSON --catalog-only` 核对纳管后的回收候选，再执行 `initialize INVENTORY_JSON`。清单限定本项目、协议、目录身份和原始年龄；执行前重读占用及元数据，变化即停止。初始化不生成成功结果、不解除失败锁，不把未知目录或活跃会话当垃圾；清单外的历史临时副本须单独核实引用、用途和占用后处理。日常 gc 仍不自动接管未登记对象。

续签收尾的材料来源、准备及重试统一见[续签收尾输入与操作](#续签收尾输入与操作)。归档完成后释放临时副本和保护，后续诊断按上述保留策略管理。

旧续签回收纳入上述边界维护、显式 `gc` 及续签收尾后的维护，共用每批 20 项/10 秒预算。`plan` 的 `renewals` 展示候选与保护状态；`last-cleanup.json` 的 `reclaimedRenewals` 记录结果。替代依据为同设备/同 App 的实际成功安装时间与制品摘要，覆盖普通新版本安装；当前手机使用包即使过期也必须保留；登记的观测边界及外部安装后的核对见[安装登记与设备核对](#安装登记与设备核对)。旧收尾重放不回退当前登记。验收、交付、文档、制品来源及未完成续签的有效引用均保护；未知、损坏或时序有歧义时保留。回收中断保留意图并在后续维护续作，原报告和失败锁不改；`release:ios -- verify DIRECTORY` 对已回收维护包返回 `renewal-reclaimed`，不再视为完整可安装制品。机制见[签名维护收尾](../architecture/release-architecture.md#机制签名维护收尾)，定向回归见 [ios-artifact-initialization.test.mjs](../../scripts/tests/ios-artifact-initialization.test.mjs)。

压力下可提前回收无保护对象，天数不是最低保证。未知/未登记历史目录、账本、用户文件、外部备份、凭据/证书及旧端资料不自动接管。新目录由生产入口登记，借用租约与生产成功/失败独立，释放占用不能清除原失败；强杀遗留租约/锁先查归属，不自动夺锁。明确关闭的本会话及已删子缓存可幂等收尾，不扩展到其他文件。

自动回收成功附件须证明全部目标失效；任何当前有效、混合有效、不可判定或显式交付引用继续保护。只删已登记可回收附件，原报告/日志/封存/失败锁不改；后来恢复旧源码不能凭已删附件恢复旧绿色。原报告及失败历史不因预算强制解除，整体目录仍可能增长。

```bash
npm run artifacts:ios -- plan    # 只读候选、保护原因与预警
npm run artifacts:ios -- gc      # 显式受管清理，不能据此接管历史目录
# 初始化清单为本地私有 JSON；用 --silent 保持重定向输出为纯 JSON
npm --silent run artifacts:ios -- inventory > "$INVENTORY_JSON"
npm run artifacts:ios -- initialize "$INVENTORY_JSON" --catalog-only
npm run artifacts:ios -- initialize "$INVENTORY_JSON"
```

预警见输出 warnings 和 `.local/ios/maintenance/last-cleanup.json`；普通 App/发布命令尚未统一显示，暂无桌面/手机通知。预警本身不失败，准入硬限制另判。每批最多 20 个对象并受调度预算约束；维护失败或未完成保留原因/进度并进入当日冷却，不在下一条普通命令重扫，可显式 `gc` 续作，次日或压力边界可再尝试；清理前重验身份/引用/租约，失败保留主因和收尾异常，后续按归属续作，不能把执行失败改为成功。规则回归入口 [ios-artifacts.test.mjs](../../scripts/tests/ios-artifacts.test.mjs)，不以测试为由清理本机历史数据。

### 安装登记与设备核对

`installed-apps.json` 保存本机通过项目 `install` 成功安装并启动，或 `retain-renewal` 完成实际安装/就绪材料核验后确认的设备/App 绑定。它不持续读取手机，无法自动感知 Xcode、Device Hub 等外部安装或系统还原。没有外部变更迹象、受管操作连续时可复用有效记录，无需为日常检查反复连接手机。

保护要求仍是：原正式交付包、手机实际正在使用的包及有效引用均不得回收，当前包过期也不解除保护。发现未登记安装或有具体迹象表明登记与手机不一致时，清理前按以下顺序核对：

1. 暂停显式 `gc`、历史初始化执行，以及可能触发自动维护的 App/发布命令，保留相关本地签名包和原始安装材料。只读规划和制品完整性查询可继续；单凭旧登记、版本号相同或签名过期不能判定可删。
2. 在 Xcode 或设备只读信息中确认目标设备及 Bundle、版本/build，并与本次实际安装使用的签名包、成功安装回执和就绪材料对应。可在已配对且解锁的设备上读取 App 信息；下列命令只查询，不安装或启动 App：

   ```bash
   xcrun devicectl --timeout 30 --json-output - device info apps \
     --device "$IPHONE_UDID" --bundle-id com.mybill.offline
   ```

   `IPHONE_UDID` 为本轮核对的实际设备标识。设备列表中的版本/build 只作辅助，不能据此反推出包的 `artifactHash`；无法连接、缺少原始签名包/回执或信息冲突时，保持未确认并保留所有可能相关的包。
3. 若证据表明只是启动了已有 App、未发生安装替换，且实际包与有效登记一致，可继续复用该登记。确有未登记安装时，核对本身不会自动写回登记；只有能将当前包绑定到本地制品，并通过只读 `plan` 确认当前包不在回收候选中，才可按已有授权通过受管 `install` 或同源续签收尾形成新记录。覆盖安装会实际更换 App，不能当作只读核对步骤。

现有工具没有外部安装的一键补登记或暂停回收开关，上述暂停由执行者落实。受管安装/收尾命令也会先运行维护；当前包仍在候选中或无法可靠绑定时，不直接调用这些命令，先保留资料并解决安全登记/保护缺口。不得手改 `installed-apps.json`、替换旧回执或删除候选来消除冲突。所有真机核对结束仍按[真机操作收尾](#真机操作收尾)关闭预览；技术核对不代替人工业务验收。

### 续签收尾输入与操作

本节维护 `retain-renewal` 的输入契约，适用于原生产内容不变的签名维护。执行者为本机续签脚本或负责操作的开发者/AI；用户处理系统授权，业务反馈继续走人工验收流程。当前命令只消费已完成的操作材料，没有一键续签和采集全部材料的入口；不得用自填成功记录补齐缺失的实际安装或就绪事实。签名身份与安装前置沿用 [README](../../README.md#签名安装与首次使用)。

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

2. 保持原交付归档不变，把完成真实续签的副本放到本轮 `App.app`。JSON 使用 UTF-8，时间为带时区的 ISO 字符串；原包身份从归档文件读取，不根据外层源码目录名猜测。材料及来源如下，字段与采集命令在表后说明。

   | 材料 | 来源与用途 |
   | --- | --- |
   | `App.app/` | 原交付包的真实续签副本，生产内容、Bundle、版本/build、Team 与目标设备授权保持一致 |
   | `signature-renewal.json` | 续签执行者记录原包关联、本轮包摘要和实际签名有效期 |
   | `maintenance-installation.json` | 执行者记录本次安装开始时间、设备与真实执行状态 |
   | `device-install.json` | devicectl 实际成功安装的原始 JSON 输出 |
   | `readiness-observation.json` | 观察者根据真实页面、设备进程及预览关闭状态记录就绪事实 |
   | 可选原始诊断 | 安装/启动 JSON 和日志，保留首次拒绝或失败的原件 |

   **签名关联字段**

   - `kind` 为 `signature-maintenance`；`originalArtifact` 为原归档绝对路径，`originalArtifactHash` 取原 release.json 的 `artifactHash`。
   - `productionInput`、`source`、`appId`、`version` 取原 candidate.json 的同名值，`build` 取其 `buildVersion`。
   - `app` 为本轮 App.app 绝对路径；`artifactHash` 用项目 `hashPaths(app, ['.'])` 计算；`profileExpiresAt` 取真实描述文件的 UTC 到期时间。收尾会再次独立验签。

   **安装摘要及原始输出**

   安装前记录实际 `startedAt`、本轮 `artifactHash`、原 `productionInput`、`device`（原候选 deviceId）及实际 `uninstalled=false`。安装/启动结束后，`status` 按实际结果取 `installed`、`launched` 或 `failed`；首次失败保持原状态，后续就绪另记。

   `DEVICE_UDID` 必须与原候选相符。以下命令分别采集安装、启动和进程信息；安装输出必须包含真实成功结果、命令参数及安装 URL。固定输入 `device-install.json` 必须是成功回执的原样输出或逐字副本，不能手工拼接成功；如需重试，先以独立文件名保留失败原件，不覆盖它。

   ```bash
   xcrun devicectl --json-output "$MAINTENANCE_DIRECTORY/device-install.json" \
     device install app --device "$DEVICE_UDID" "$MAINTENANCE_DIRECTORY/App.app"
   xcrun devicectl --json-output "$MAINTENANCE_DIRECTORY/device-launch.json" \
     device process launch --device "$DEVICE_UDID" --terminate-existing com.mybill.offline
   xcrun devicectl --json-output "$MAINTENANCE_DIRECTORY/device-processes.json" \
     device info processes --device "$DEVICE_UDID"
   ```

   启动输出及 `device-install.log`、`device-launch.log` 作为可选原始诊断保留；首次拒绝/失败不覆盖，后续操作使用其他文件名。

   **就绪观察字段**

   真实打开目标 App，确认页面就绪及对应设备进程，完成[真机操作收尾](#真机操作收尾)后，由观察者记录：

   - `kind=signature-maintenance-readiness`、`status=opened` 和实际 `observedAt`。
   - `process` 原样取目标 App 的设备进程记录，须含真实 `executable` 和 `processIdentifier`；executable 对应成功安装 URL 下的 App。
   - `preview` 仅在停止共享并看到 View Screen 后取 `stopped; View Screen visible`。该文件不承载业务验收通过结论。

3. 材料齐备后执行收尾：

   ```bash
   npm run release:ios -- retain-renewal "$MAINTENANCE_DIRECTORY"
   ```

   成功判据是输出新的 releases 维护归档路径、续签索引绑定相同包、临时 App 副本移除且整目录保护解除；不递增版本/build，不代填人工反馈。它另行调用受管回收；若提示“续签已归档，产物回收未完成”，先核对输出归档及 `last-cleanup.json`，只重试回收，不重新安装。

缺材料、包/设备不符或验签失败时保留源包和保护，补齐真实缺项后在同一目录重试。发布中断沿用自动生成的 closeout intent/记录，不编辑这些文件，也不改旧原始报告。已成功安装且就绪的目录只重试收尾，无需重复手机操作；已回收的历史包仅保留关联，不能作为重新安装输入。

## 页面复测方式与选择

页面的真实呈现、键盘、焦点和原生选择器不能由类型、lint、单测或构建替代；只复核本次受影响状态与消费者，不机械重复全设备矩阵。

### 离线 App 设备选择

| 范围 | 选择及完成条件 |
| --- | --- |
| 日常业务、原生数据库、页面和容量 | 默认独立模拟器；业务用 XCUITest、数据库/桥接用 hosted XCTest，纯逻辑先 Node/Vitest |
| App 生产源码/类型契约、原生工程、随包资源及运行依赖变化 | 适用自动检查完成后，构建/安装冻结 Release 候选；推送前必须取得该内容的人工真机业务通过，远端核验签名登记 |
| 纯测试、说明文档、独立测试 scheme、开发工具及仅开发依赖 | 不触发手机业务验收；随包 Markdown/资源不按后缀或测试名字豁免，混改/改名/未知加载按真实输入判定 |
| 真机独有故障或明确要求的系统授权/文件保护/硬件专项 | 先说明模拟器缺口与范围，再按授权验证；没有执行保持未验证，不自动扩大成全机型要求 |
| 最终手机版本 | AI 核对签名、安装与正常打开，用户完成受影响业务验收；归档已验收同一包及完整 final/真实双门禁 |

工程声明仅 iPhone、最低 iOS 27.0，未限制只能安装 14 Pro Max，也未逐机型验收。日常模拟器基准 14 Pro Max / iOS 27.0，人工真机基准为该型号 / iOS 27.2.1；升级后记实际范围，不改写历史材料。小/默认/大 iPhone 与横竖屏完整矩阵在首次适配、相关响应式变化或最终复核执行。

人工反馈须明确对应候选和实际范围，AI 不代填、不从等待推定通过；安装失败/中断、待验或登记未完成不得退回旧通过。生产内容相同可复用原反馈并重签当前交付绑定，原记录不改；生产输入变化必须重新验收。机器核验签名、归属与记录完整性，不能独立证明人在手机上操作或业务覆盖充分；人工通过也不覆盖自动失败。具体分类/可信协议见[CI 专题](../architecture/ci-verification.md#机制执行输入与场景依赖)。

开发工具安全更新仍须依赖审计和适用工程验证，不因此要求手机业务复验。限定覆盖能否复用人工反馈按 CI 专题的生产输入规则判断；未知、共享或运行内容变化不豁免。

final 只输出工程与模拟器完整候选，不连接手机。按 [README](../../README.md#版本与候选出包)使用 `promote DIRECTORY PR_NUMBER --final FINAL_DIRECTORY` 只读重验原件、当前生产内容、工具链及后续失败后归档，不能用历史交付补写新规则通过。默认不要求可选 install-gate 或真机量化；当前交付和延期事项以 README 为准，归档保留当时范围，不把未执行改成通过。

### 方式选择

优先现有原生单例/小场景；桌面直接操作模拟器用于呈现、触摸及自动化未覆盖的观察，核对终态与回读，不以截图或坐标命中代替业务成功。不能向生产页注入结果，不以 OCR 通过声明 VoiceOver 通过。

### 执行与证据

记录源码、制品、实际用例/设备/数据集及终态；正反例只证明所用层次。有效原件重读后复用，新失败保留并补对应目标，不为生成新回执扩大测试。原始索引、报告、失败锁及固定摘要保持。

### 模拟器连接与复测

沿[受管会话入口](#原生局部调试与完整验收)创建/复用/暂停/关闭，保持 Mac 解锁并核对窗口 UUID；需要完整软键盘时关闭模拟器硬件键盘连接，再实际聚焦确认。只操作本轮设备，全部工作结束 close；暂停保留设备/缓存。

### 真机连接与自动化

真机只在[设备选择](#离线-app-设备选择)命中时使用；用户在 Xcode 完成 Team、开发者模式、信任/解锁及钥匙串授权，账号密码不进入聊天或命令。AI 记录真实签名、候选及设备，安装打开到可用页面后交用户反馈，版本不明先核对。编译不算安装，安装不算业务通过；NativeTests/DictionaryUITests 仍只接受受管模拟器。

#### 真机操作收尾

安装、预览、排障或任何真机操作结束，以及交用户验收前，都关闭本轮目标 Device Hub 预览；这是操作者实际收尾，不是安装脚本自动能力。

1. 目标正在预览时，在其“更多操作（…）→ Stop Screen Sharing”停止共享，其他设备/任务不动；已关闭则保持。
2. 确认目标恢复 `View Screen` 或等效未共享状态后再报告完成。手机 App、数据及配对保留，由用户继续操作。
3. 失败/可控中断同样收尾；工具不可用或 Mac 锁定无法核实时，明确报告未关闭/未确认，不能以安装成功代替。

### 焦点与动效

按 DESIGN 在真实受影响页面核对开关/取消/失败后的焦点、快速反转、键盘遮挡、减少动态、草稿和滚动保持；静态 CSS 不能证明帧率与触摸可达。

## 环境与服务保护

App 验证只操作本仓库、本轮设备/进程及合成账本，不终止 stock 或其他服务，不启动旧 Java/PG/Docker/Web。`.local/ios` 与 `.local/web`、server/.local/web 隔离；旧私密数据库、凭据、备份和发布材料及真实 App 数据不加载、不清空、不被夹具替换。工具回归导入 Python 使用 -B，专门的字节码反例只在隔离目录；修改外部服务或真实设备须有对应授权。
