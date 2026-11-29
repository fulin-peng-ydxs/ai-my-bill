# 开发验证规范

按改动风险选择最低充分检查，覆盖实际入口、处理、结果和适用失败边界。命令均在仓库根目录执行，先满足 [README 工具链前提](../../README.md#离线-ios-app-开发入口)。页面开发前读取本文页面复测部分和 [DESIGN 响应式契约](../../DESIGN.md#8-responsive-behavior)。

本分支仅保留离线 iOS CI：PR 自动按变更运行常规检查；模拟器专项在本地按变更验证，完整候选及容量在最终候选阶段本地集中验收；没有 PR 的普通分支 push 不运行远端验证。旧 Web/服务端的 release-gate（含 PostgreSQL、Java、浏览器及服务器部署检查）已撤下，不再安装 PostgreSQL 16。仓库通用 secret 检查拆出为 scripts/check-secrets.sh，由离线流水线保留，不依赖 Java 或旧端依赖。退役入口不再提供手工运行；历史命令及要求从文档索引中的固定基线查看。

可信元数据核验器从 PR 目标基线运行，不导入 PR 代码。新增用例或场景在旧基线未知时保守保留选测，不因选择器版本落后退出；选测协议变更先单独更新可信核验器，再提交依赖它的新能力。启动分流及成对恢复归并沿用下文统一套件规则，不在可信核验器另定义一套执行标准。对应局部入口为 `node --test scripts/tests/ios-trusted-selection.test.mjs`，不启动模拟器。

## 工程检查

| 命令（根目录） | 何时使用 | 做什么 |
|---|---|---|
| npm run check:app | 离线 App 入口、依赖或资源变更 | Node 24：领域、队列、初始化状态、字典/合并 SQL、组件四态及设计契约测试、类型检查、Vite 构建、Capacitor sync、生成 SPM 兼容适配及资源门禁正反例；不启动 Web/PG |
| npm run build:ios-app | 原生工程/依赖或安装候选资源变更 | Xcode 27 / iOS 27 SDK：未签名真机架构 Release 编译与产物资源检查；不证明签名/可安装 |
| npm run check:ios-app:simulator | 原生 SQLite 桥、外壳及导航变更 | Xcode 27 / iOS 27.0 runtime：独立 iPhone 14 Pro Max 模拟器，hosted XCTest 验随包入口、原生事务/精度/聚合溢出拒绝、正式初始化/升级/seed 保护、八类字典和合并/模板事务、原页面操作、进程中断重开及排除系统备份；清理本轮设备 |
| npm run check:ios-app:touch | 影响跨场景原生交互、夹具隔离或完整触摸编排时；单页定位先选对应局部场景 | 独立 iPhone 14 Pro Max 模拟器；外部 XCUITest 对 Release App 依次验证字典与末页治理、收支保存/编辑/重启、草稿/偏好/模板、调整/回收站、明细筛选/搜索/分页、总览/五种时间粒度及九类支出/五类收入报表；各组准备专用合成夹具并只读回验 SQLite，包含隔离拒绝负例与设备清理；不替代真机交付 |
| npm run debug:ios-app -- list | 最低层检查、原生单用例或单场景定位 | 列出 check 白名单与可选用例/场景；create/run/suspend/close 显式管理本轮独立模拟器，按内容摘要复用构建，结果仅记局部验证 |

常规局部修改选择最低充分检查，不默认每次全跑；纯文档通常检查差异、引用与事实。检查以实际执行及退出状态判断，数据库测试被跳过不能记为通过。app/dist、原生随包资源和 Xcode 产物由脚本生成，不手工编辑。

设计基线检查由 `app/src/app/designContract.spec.ts` 核验原模板与全局样式。授权移除无消费者的旧身份/管理/PWA 规则时，保留 uiBaseline 的原始来源摘要，单独记录清理后的完整样式及键盘反向重建摘要；不得同时改变有效声明、媒体条件或选择器优先级。退役选择器复活、有效 token/焦点变化和键盘例外扩大仍须被拒绝，个人外壳的收键盘、输入保留及卸载清理由 shellState.spec.ts 回归。该设计基线更新不更改原生测量的固定摘要、失败锁或旧报告。

App 检查统一从 [ios-app.sh](../../scripts/ios-app.sh) 进入 [命令调度器](../../scripts/ios-app.mjs)，完整检查委托 [完整流程](../../scripts/lib/ios-app-full.sh)，需先按 [README](../../README.md#离线-ios-app-开发入口) 安装 app 锁定依赖。各入口只证明本次回执中实际执行的范围；基础 sqliteProbe 使用受控实验数据，不能代替正式记账、完整升级/恢复、容量或真机验证。金额、时间及文本实现统一位于 app/src/domain；App 只消费本地契约与领域实现。模拟器入口通过 test bundle 调用正式 LedgerDatabase.open→upgrade，在保护快照完成、迁移 SQL/履历已写但事务未提交、升级事务已提交三个阶段分别挂起；脚本动态定位本轮沙盒，观察到匹配阶段信号后仅终止本 App。每次故障步骤须返回预期 65，恢复 XCTest 必须核对已提交基线、版本/结构/履历及重试结果，并回读保护快照排除标记。另外通过原生文件守卫用例验证完整头中 magic 清零的非热 journal 可保留（包括其余头字段仍有值的情况），热 journal、短头和非空 WAL 拒绝复制；正式中断重试用例必须能重新生成快照。原始 SQLite 事务探针不能代替这组正式流程验证；模拟器不验证实体文件保护等级。

App 设计门禁由 [designContract.spec.ts](../../app/src/app/designContract.spec.ts) 经 check:app 同一入口执行：Vue/TypeScript 解析真实导入和模板消费，核对九个核心组件登记、个人页面的唯一角色/路径及实际路由，拒绝私有颜色、注释假导入、缺登记与重复角色反例。21 个关键共享组件模板及三份全局样式的 SHA 基线来自准备提交 6419b93；已登记的搜索输入绑定及横屏键盘样式适配均须可逆还原并匹配原摘要，例外不豁免其他布局变化；未作为检查目标的业务消费者仍须按改动复核。四态及初始化重试由组件/状态测试覆盖，不用它们证明原生呈现。

[关闭重试回归](../../app/src/data/ledgerDatabase.spec.ts) 经 check:app 执行，在原生桥边界注入失败，覆盖关闭后禁止读写、保留所有权、重复关闭、直接重开及打开/校验与关闭同时失败的原因链；它不模拟真实 SQL 持久化。check:ios-app:simulator 的 lifecycleProbe 在真实原生库上补充注入关闭拒绝，恢复后调用真实关闭/重开，核对数据集、已提交金额和同名账本交接；故障包装仅存在于 test bundle，finally 恢复，不进入生产入口。

原生 [shellProbe](../../app/native-tests/shellProbe.ts) 在实际 WKWebView 中检查四导航、原图标、切页草稿、主题及抽屉焦点返回。嵌套放弃/取消使用 test bundle 内共享组件夹具，验证父子层与未保存作用域，不冒充账目编辑链路。探针不进入生产资源。主题选择接 SQLite 后，探针在每次点击前等待上一笔保存结束、控件恢复可用，不能把对禁用控件的 DOM 点击当作已执行。页面复测按[离线 App 设备选择](#离线-app-设备选择)覆盖受影响的导航、表单、完整软键盘、原生选择器、主题、方向及减少动态效果；小/默认/大 iPhone 的完整适配矩阵在首次适配、相关布局/响应式契约变化或最终集中复核时执行，纯数据或工具改动不机械重复全部设备矩阵；记录原页面操作和各自边界，不将脚本派发事件当成触摸验证。未接通功能应显示明确不可用而非假成功。

[字典场景](../../app/test-support/dictionaryScenarios.ts)与[升级场景](../../app/test-support/dictionaryUpgradeScenario.ts)由 Node SQLite 测试及原生 dictionaryProbe 共用，覆盖八类字典、规范化唯一键、两级分类、有界分页、排序故障回滚、类型/引用保护、历史快照、模板冲突（含相同时间下 UUID 有符号高/低位的取舍）、合并幂等及 v1→v2 升级。Node 测试只在原生桥边界换成临时文件 SQLite，不证明 iOS 文件策略，也不进入生产包；原生测试经正式生命周期核验相同 SQL/事务及快照。seed A/B 样本核对用户改名/停用/排序、删除项及 false/0/空值不被新版清单覆盖，并验证必需数据迁移冲突的拒绝、回滚与重试。

[字典详情组件回归](../../app/src/views/me/dictionaries/DictionaryDetailView.spec.ts)挂载正式页面，在 API 边界控制响应顺序，检查末页收敛、补读失败后的重试，以及旧补读晚于新搜索翻页返回时不覆盖新结果或页码；它不替代原生 SQLite 与触摸验证。

[dictionaryUiProbe](../../app/native-tests/dictionaryUiProbe.ts)驱动正式页面与原生 API，核验八类入口、新增/重名保留输入/改名/停用/恢复、预览取消不写入及确认合并。历史账目和模板仅在隔离测试沙盒经原生连接准备，合并后直接读回金额和快照；该字典探针不操作账目保存、明细或模板 UI，这些消费者按对应业务场景另验。派发事件证据还须配合模拟器图标启动后的实际触摸、键盘和页面核验。

NativeTests 与 DictionaryUITests 只支持 simulator SDK，并由共享 [OwnedSimulatorTestContext](../../app/ios/App/NativeTests/OwnedSimulatorTestContext.swift) 在注入探针或启动 UI 操作前核对本轮设备；物理设备测试编译直接拒绝。生产 App 不编译守卫、不读取清单。清单来源及传递见[环境架构](../architecture/environment-configuration.md#离线-app-原生测试配置)，不手工绕过 Xcode 直接测试的拒绝。原生守卫用例覆盖平台、缺失/不匹配设备、路径、App ID、大小及无效内容；touch 脚本另在本轮空模拟器对两个入口去掉清单，要求具体用例以隔离守卫错误失败、xcodebuild 返回 65，再只读确认业务行未增加。普通测试失败返回 65 不能充当该负例成功。

脚本先构建、安装并等待专用模拟器正式账本完成初始化，结束宿主后再执行测试，以分离首次运行时准备；准备有界等待不属于冷启动性能测量，也不改变原生入口 20 秒等待和普通单用例 60 秒预算。局部入口的启动、账本就绪和结束宿主分别保留 initialize-launch.log、initialize.log、stop-initialize.log；局部和完整入口的启动/终止输出直接写文件，初始化同时将 App 自身 stdout/stderr 写入本轮私有日志（局部 initialize-app-*、完整 prepare-app-*），以命令退出状态判断完成，避免辅助进程继承输出管道导致已退出命令仍等待 EOF。缺少就绪标记或终止失败仍拒绝准备夹具，整个初始化阶段继续受同一 60 秒预算约束。自动回归的 TestAction 不挂载调试器，日常 Run 调试设置保持；性能专项及手机交付的环境与完成判据统一见[设备选择](#离线-app-设备选择)。

[原生触摸用例](../../app/ios/App/UITests/DictionaryTouchTests.swift)由独立 DictionaryTouch scheme 执行，使用 XCUITest 的 tap/typeText/原生选择器操作 Release App，不注入 JavaScript、不替换业务 API。与 hosted XCTest 的 DOM 事件场景分别记录，不将两者混称为真实触摸。check:ios-app:touch 先验证正式初始化并结束宿主，再用[受限夹具](../../scripts/fixtures/dictionary-touch.py)准备本轮空模拟器账本的历史引用；夹具拒绝已有自定义数据，不清空、不连接真机。缺少归属清单的预期拒绝完成后，先重启同一受管模拟器以释放 UI runner 会话，再准备正例夹具；设备 UUID、账本和清单保留。原有 11 项 UI 用例顺序共用本轮交互会话，各用例保留截图，最后验证重启；回读后追加 21 项商品/单位夹具，以另 4 项用例验证搜索末页合并、启用筛选末页停用后的有效页回退及条件保留，再只读核验结果。脚本结束 App 后回读稳定 ID、引用、模板、行版本、金额、名称快照、事件和幂等回执，执行完整性及外键检查；用例按操作链路拆分并保留原 60 秒执行预算配置，不上调超时；改名等实际输入后以 3 秒有界等待核对 AX 精确值；局部键盘前置只建立空搜索输入会话，不重复输入或提交查询；搜索和表单共用原生收键盘辅助：已收起时无操作，显示时只选择当前可触摸的“完成”按钮并断言键盘消失；拒绝遗留同名 AX 节点，不以滚动替代收起；合并保留商品的“请选择”提示值不依赖 AX label，以截图定位后原生触摸；触摸定位仍可用本机 Vision OCR 定位截图文字，再由 XCUITest 坐标触摸；通用可见文字断言保留画面或 AX 命中的原判据，先观察画面，避免慢 AX 快照错过短暂提示。不将 OCR 通过作为无障碍验收。此流程证明模拟器页面链路，手机安装与人工业务验收按设备选择规则另行判定。

资源门禁使用锁定的 TypeScript 解析器检查 JS/MJS/CJS 及内联脚本，拒绝已知 IndexedDB、Web Storage、WebSQL、WASM 的直接标识符、别名来源与静态括号访问；合法注释及文案不作为调用。该静态检查不证明所有动态间接访问不可达，正式数据入口仍须通过原生集成验证。正反例通过同一门禁入口执行。

每轮 build.log/test.log、interruption-阶段/recovery-阶段 日志、阶段回执及 xcresult 位于 .local/ios/tmp/ai-agent/native-*；失败不冒充成功，模拟器清理失败也返回失败。原生缓存与产物留在 .local/ios，不复用 .local/web。旧 Web/Safari 自动化入口已退役；不能用浏览器结果代替原生测试。

设备选择、提前使用真机的条件及最终候选范围见[离线 App 设备选择](#离线-app-设备选择)。性能容量默认按模拟器专项判定；实体系统行为只声明实际实测范围，不自动追加硬件或真机量化条件。

### 原生局部调试与完整验收

日常开发、局部修复及阶段推进以本地最低充分验证为准：先执行目标文件或用例，只有风险确实跨越该层才扩大。下面的场景表决定本轮必需范围；必要局部检查失败仍须修复，不能将实际失败记为计费问题。远端计费、额度、排队或平台故障单独记为“远端受阻/未验证”，保留已完成的本地结论，不阻塞不依赖远端机制的开发、提交与推送，不触发自动重跑或扩大验收。涉及 GitHub 特有触发、权限或 runner 行为的结论须保留远端待验，最终交付前补齐。选择依据、命令和结论边界写在交付回复，不新增过程台账。

| 场景 | 首选方案与扩大条件 |
| --- | --- |
| 金额、日期、SQL、迁移、队列或业务状态 | 先选文件，例如 `npm run debug:ios-app -- check --check app-tests --file src/domain/money.spec.ts`，可追加已有 `--name` 过滤；仅原生桥或文件策略无法由 Node SQLite 证明时补对应 hosted XCTest，不因 SQL 文件变化默认运行触摸套件 |
| Vue 请求时序、搜索、草稿、错误与取消 | 对应真实组件或组合函数的 Vitest；纯事件调度未改呈现或原生机制时复用范围匹配的页面证据。键盘、选择器、滚动或实际触摸命中变化再选原生 UI 单例 |
| 验证脚本、缓存、安装与夹具隔离 | Node 脚本测试、受控 CLI 和真实 SQLite 文件故障注入。仅回执、失败目标、CI 策略或目录替换状态变化时，验证对应允许/拒绝和恢复路径；未改实际构建参数、安装方式、UI 驱动或原生桥，可沿用范围匹配的原生证据。实际包/资源或原生编排机制变化再用同一独立模拟器做冷准备与热复用小场景，不重复完整 touch |
| Swift 原生逻辑或 UI 定位器 | 协调器或桥接变化选对应 hosted XCTest；仅触摸定位器变化选相应 UI 单例及显式必要前置。利用分层缓存保留未变资源、App 安装和本轮设备 |
| 多步骤状态依赖或跨页面链路 | 单项稳定后运行对应 `--scenario` 小组合一次；失败立即缩回目标。只有局部不能证明影响范围或候选集中验收需要时才进入既有完整入口，并满足下表证据锁 |
| 首次安装、升级中断、签名、离线、容量与硬件 | 首次初始化和完整升级入口保留冷路径，不能以基线恢复冒充；中断使用成对场景。签名安装与明确要求的实体系统专项按设备选择规则验证，容量默认使用模拟器；不把调试缓存耗时当作冷启动性能 |

本机默认并行导致 App 单测争用资源时，可在本次命令前设置 `VITEST_MAX_WORKERS=2`，与常规覆盖率检查的两 worker 设置一致；先复验超时文件，保持原断言和单例时限，不以停止其他项目服务为前置。该变量只影响 Vitest，不改变原生初始化、触摸或性能预算。

失败先依据 result.json 的 failure.stage、timings.json 和对应日志区分构建、安装、初始化、测试及回读。初始化卡住时先保留会话和制品，核对启动回执及正式账本提交；需要时有界采样本轮进程，随后只恢复同一 UUID、执行最小相关用例。不得仅因初始化超时执行 close/create、删除 DerivedData 或重跑完整构建；真正的包变化或产物损坏才使构建或安装失效，实际设备丢失或损坏须先有证据再另建。中途暂停用 suspend，全部定位与复验结束才 close。

初始化阶段只卡在 stop-reset、尚未恢复任何夹具时，须同时核对受管失败登记、归属、stop-reset 日志及基线/夹具/测试未开始的文件状态；不能仅凭基线字段缺失推定。该停止子步骤可由同会话、设备和环境中更晚的成功初始化阶段解除：即使账本初始化缓存复用，生产入口仍实际执行 stop-initialize；不据此声称重新初始化数据库。仍须当前输入的成功用例、原始封存及数据回读，阶段省略、跳过或其他设备均不算。已开始基线的初始化失败、业务及回读失败仍按原基线隔离，原始失败登记保留；同一失败的历史路由保留原归属，不能重复变成无归属屏障。

原生输入与值回读按以下判据执行，具体定位器和输入序列由[触摸实现](../../app/ios/App/UITests/DictionaryTouchTests.swift)及 [ios-debug.test.mjs](../../scripts/tests/ios-debug.test.mjs) 的键盘/页面就绪/值同步回归维护：

- 就绪须实际确认 WebContent 已绘制、目标控件和完整键盘可用；前台状态、SQLite 就绪或输入辅助栏不能代替。预启动路径也要激活并检查页面，保留 20 秒就绪等待及原 60 秒单例预算。
- 输入不重放，不以额外收起/重聚焦替代正常输入；只处理已识别的系统键盘引导。原生控件优先、截图后备的定位方式继续核验可见与可触摸范围；两种方向均须保证输入及保存可达。
- 精确回读使用新 AX 查询和同一单调 3 秒窗口，首次立即读取；迟到值不通过，空值须实际读到字符串。失败诊断复用窗口内最后观测，AX 查询卡住记失败，不追加读取或延长窗口。
- 候选/类型切换须回验 `recentEntryType`、有效 UTC 毫秒 `updatedAt` 及其所属操作时间窗，拒绝跨轮或其他偏好改写；只建立键盘的前置不得新增偏好元数据。
- 调整弹层的坐标后备仅适用于受管 iPhone 14 Pro Max 竖屏，先确认空初值、完整键盘及方向，再以键盘消失、精确金额和 SQLite 回读证明动作完成。交互组合与局部前置按[交互专项](#ios-交互与容量复核)选择，不以重试代替缺失前置。

先在能证明问题的最低层定位：纯领域、组件与执行器问题先用 Node/Vitest；桥接或页面触摸问题再运行对应原生单用例/场景。局部通过且相关源码稳定后，仅在影响范围确有必要时执行一次完整验收；共享脚本变化不自动要求重跑全部页面。以下规则由 [ios-verification.mjs](../../scripts/lib/ios-verification.mjs) 与根目录统一入口强制执行，适用于本机和 CI，不提供 force/skip/CI 环境变量绕过：

| 条件 | 实际执行约束 |
| --- | --- |
| 首次启动 simulator/touch 完整验收 | 必须提供 `--from RUN_DIRECTORY`，指向本工作区受管局部运行的当前版本成功回执（ios-check-* 或会话 run-*）；先校验回执、实际用例通过日志、范围、完成时间及输入摘要，再允许生成资源和启动完整工作 |
| 正例出现失败或执行时间告警 | 每 100ms 观察正例日志；发现首个失败立即终止本次进程组并执行清理，不继续后续测试阶段；记录失败用例及日志路径，下一步只能先局部定位 |
| 完整验收失败、取消或宿主中断 | 工作区状态保留失败/未完成锁；旧回执、失败之前的回执、无关用例以及改跑另一完整套件均拒绝。失败的用例、具体场景、Vitest 精确目标、资源目标或构建/安装阶段必须由新局部成功证据覆盖；首次完整验证及完整失败后的局部新故障也须有相关修复证据；当前输入的各套件结论从完整历史取得，不能以其他输入后来通过覆盖旧输入的失败；不将无用例名称的失败降级成任意原生烟测，缺入口先补入口 |
| 同一输入复验再次失败 | 每个输入和故障事件只允许初验加一次相关局部证据解锁的复验；A→B→A 保留 A 的历史次数。再次失败/中断后须修正相关输入并重新局部验证，不能靠换输入再切回或刷绿色重置次数 |
| 完整验收已通过且输入未变 | 默认拒绝再次启动。若通过后实际观察到同输入的新局部失败，须记录真实失败事件，并在其后取得覆盖全部相关目标的新成功回执，才开放该故障事件的复验；空匹配、取消、旧证据或无故重跑绿色不能解锁。README、规范措辞和生成物不使完整证据失效 |
| 分阶段超时 | 所有根目录入口（含 common / ios-build）的单次构建 10 分钟、显式安装 2 分钟、设备启动 2 分钟、初始化 1 分钟、非原生检查 5 分钟；build-for-testing、simctl install 和 test-without-building 分开计时并写 timings.json。测试启动/用例交接等待 180 秒；局部 UI 预启动与 runner 准备共用同一启动窗口，不重置起点，也不消耗已结束的账本初始化预算，普通单用例仍为 60 秒（容量 native/pages 的明确例外见下节）；预期中断准备为 120 秒。XCTest 可能再次校验或安装 runner，其耗时属于测试准备，不包含编译 |
| 整轮超预算 | 调度器从入口建立单调时钟截止时间，SDK、runtime、Xcode 查询、证据检查及后续构建/执行共用剩余预算，不在进入验收体时重新计时。debug 局部调试与 ios-smoke 为 15 分钟；覆盖字典、收支、个人状态、生命周期、明细、报表及数据管理的 ios-touch 独立为 40 分钟，common / ios-build 仍为 40 分钟。预算由 totalBudgetFor 同时供入口截止时间和完整子流程使用，不受命令参数或环境变量覆写。CI `checks` 矩阵中的原生组全部步骤共用外层 45 分钟，脚本/通用组为 10 分钟。其中每个构建/检查阶段仍分别受 10/5 分钟限制，单条工具链查询最多 5 分钟，实际取阶段/子命令上限与整轮剩余时间的较小值。超时终止后最多再给清理 10 秒；各阶段和单用例预算仍独立生效；完整触摸的总预算匹配多阶段范围，不把局部调试、单用例或初始化故障改成更长等待 |

输入摘要覆盖 App、测试/探针、Vitest 执行配置、工程、依赖锁、Node、宿主系统/架构，以及执行器、夹具和资源门禁；原生证据另绑定 Xcode、iOS SDK 与模拟器 runtime build，Node 检查不要求安装 Xcode。局部构建缓存与执行证据摘要分别维护，不因夹具修改无谓重编原生包。`.local/ios/tmp/ai-agent/ios-verification-state.json` 与 `ios-full-*/result.json` 保存尝试、来源证据、失败锁和次数；schema 2 保留全部历史及新局部失败事件，从 v1 合并已有逐轮回执并保留次数，不因关闭调试会话删除。禁止删除状态、换会话/工作目录或直接调用内部 Shell 规避限制，也不得用无关注释/格式改动刷摘要重置次数；内部 Shell 在生成资源前核对调度器活动许可。进程被 SIGKILL 留下 running 状态时按未完成处理，不自动放行。

#### 设备恢复与重启

共享 UI 执行器通过 [needsSimulatorRecovery](../../scripts/lib/ios-debug.mjs) 追溯实际测试和未完成的 App 启动，不限于收支场景：

- 默认情况下，最近相关测试失败或未写完终态，或已有 `initialize-launch.log` / `ui-launch.log` 而初始化失败或未完成时，下一次相关 UI 运行重启同一受管设备；UUID、有效构建与失败锁保留。后续构建、安装或其他准备失败不能遮住该历史。未发起启动的故障、已经进入夹具后的拒绝不新增恢复需求，但仍追溯更早故障；后续成功测试可解除自动化恢复需求。
- 已重启后的例外：最新运行必须是同会话、同设备的 Release UI 目标，失败且未取消，并有实际设备恢复记录；失败仅在首次 App/XCTest 启动及基线恢复前的 `stop-reset` 阶段。须核对正常且归属一致的结果、恢复和停止日志，`native-boot` 成功阶段的完整有序时间，以及原始启动日志的 `isTerminal=YES` 和末尾 `Finished`。存在启动、测试或基线恢复记录，或材料缺损、时间异常、取消及归属不符时，继续默认恢复判断。
- 满足例外时复用已经恢复的设备，避免因同一历史故障再次冷启动；它只决定设备准备方式，不生成测试成功、不清除任何失败锁。后续初始化、必要前置、业务用例和回读仍须通过。

初始化卡住先区分启动回执、正式账本提交和测试准备；必要时对本轮进程做有界采样。若观测到可访问性处理且连着本轮 Device Hub 显示，可先隔离显示连接再局部复验，不据此推断全部超时的原因。旧制品只辅助诊断，不替代当前源码回执，也不要求重复完整构建。

局部回归：`node --test --test-name-pattern '恢复需求|初始化启动|未启动原生|已完成重启' scripts/tests/ios-debug.test.mjs`。既有工具套件自动发现该文件；例外判断的全部拒绝样例由该回归维护。

完整检查不接受单用例过滤，仍重新生成资源、执行原范围与门禁；默认新建独立模拟器，也可通过 `--session` 借用本轮受管设备。局部证据只用于启动资格，不替代完整结果，也不消费旧测试结果。多个故障分别修复时，可以重复传入 --from（1 至 32 份）；每份回执均须匹配当前输入及适用环境，重复路径、失败/过期回执拒绝。覆盖按每个目标自己的最近失败时间判断，允许先修 A 再修 B，无须因 B 后来失败而重跑已修复的 A；不能用无关新回执搭配目标的旧回执解锁。本地 CI 原生执行组使用同一约束：先执行最低层 App 测试取得新回执，再进入原生完整验收并 finally 关闭会话；失败时按对应目标局部修复，不增加无关原生烟测。

本机 `ci:ios-app -- run --results PATH --group macos --session SESSION` 可重复追加 `--from REPAIR_DIRECTORY`，将其他失败目标的局部修复证据传给完整原生入口；默认 App 测试前置保留，额外最多 31 份。修复证据按独立角色归档，避免同名报告覆盖；原生入口仍核对当前输入、环境、失败目标与时间，脚本阶段失败不能由 App 测试绿色代替。该参数不适用于非完整套件或远端执行，不解除完整失败锁。

无需模拟器的局部检查由 [ios-checks.mjs](../../scripts/lib/ios-checks.mjs) 白名单统一定义，命令、失败目标和证据校验同源：

```bash
npm run debug:ios-app -- list
npm run debug:ios-app -- check --check app-tests --file src/domain/money.spec.ts
# --name 为 Vitest 的 testNamePattern；必须实际命中并通过，不接受零用例
npm run debug:ios-app -- check --check app-tests --file src/domain/money.spec.ts --name 'multiplies price and quantity'
npm run debug:ios-app -- check --check script-tests
npm run debug:ios-app -- check --check app-build
npm run debug:ios-app -- check --check probe-build
npm run debug:ios-app -- check --check resources --target source
# simulator/device 资源检查需要对应 Release 产物；编译故障可不启动模拟器
npm run debug:ios-app -- check --check native-build --scheme App --configuration Debug
npm run debug:ios-app -- create
```

Vitest 精确修复回执只覆盖报告中实际通过的测试；只有无过滤且整组通过才覆盖 check/app-tests。资源检查区分 source/simulator/device；原生构建区分 App/Debug 与 DictionaryTouch/Release，安装与初始化故障通过相同目标的原生局部运行重做该阶段，不能仅用命中缓存代替修复证据；实际重做并通过后恢复局部缓存，故障记录仍保留用于判断必要复验。缓存恢复独立记录在 schema 2 的可选 cacheRepairs 中，按当前输入、原生环境及构建/安装/初始化阶段匹配；回执须晚于该阶段完整失败时间，旧输入、其他环境、错误阶段和工程检查均不能恢复缓存。再次完整失败会使此前缓存修复失效。恢复缓存不会修改完整失败状态、次数或跨套件限制；若后续局部命中缓存，应保留并通过 --from 提供之前真正重做失败阶段的回执，不能用缓存命中冒充新的阶段修复。

构建命中只省准备工作，执行仍须实际核验当前用例和回读。App/runner 安装、空基线、沙盒迁移及目录替换恢复的统一机制见[安装归属与分层缓存](../architecture/architecture-decisions.md#安装归属与分层缓存)。仅重做失败阶段；错误归属或无法确认的数据集拒绝重置，不借卸载绕过。缓存回归先选 `node --test scripts/tests/ios-cache.test.mjs`；统一 CLI 的安装切换、初始化失败、沙盒迁移、完整借用及失败锁由 `scripts/tests/ios-verification.test.mjs` 覆盖，不为工具回归启动完整原生验收。

create 输出 `SESSION=...` 与本轮模拟器 UUID。将输出的绝对会话路径保存到当前终端变量 `IOS_DEBUG_SESSION`，再执行以下命令；不能填入用户已有设备或其他轮次的 native-* 目录。

```bash
npm run debug:ios-app -- run --session "$IOS_DEBUG_SESSION" --case NativeTests/NativeSqliteTests/testRejectUnownedTestContexts
npm run debug:ios-app -- run --session "$IOS_DEBUG_SESSION" --scenario template-tie
npm run debug:ios-app -- run --session "$IOS_DEBUG_SESSION" --scenario interruption-migration-recorded
npm run debug:ios-app -- run --session "$IOS_DEBUG_SESSION" --scenario paging-disable
npm run debug:ios-app -- suspend --session "$IOS_DEBUG_SESSION"
# 将对应局部成功命令输出的 EVIDENCE= 路径分别保存为这两个变量
# IOS_NATIVE_EVIDENCE=...；IOS_TOUCH_EVIDENCE=...
# 仅按必要影响执行；失败后须覆盖实际失败目标，普通绿色不自动要求全跑
npm run check:ios-app:simulator -- --from "$IOS_NATIVE_EVIDENCE" --session "$IOS_DEBUG_SESSION"
npm run check:ios-app:touch -- --from "$IOS_TOUCH_EVIDENCE" --session "$IOS_DEBUG_SESSION"
# 只有同时修复了不同层次故障时，合并各自的新成功证据；无需为凑单份回执扩大验证
npm run check:ios-app:simulator -- --from "$IOS_NATIVE_EVIDENCE" --from "$IOS_NODE_EVIDENCE" --session "$IOS_DEBUG_SESSION"
# 需要回查时 run 恢复；全部工作结束后清理
npm run debug:ios-app -- close --session "$IOS_DEBUG_SESSION"
```

- 单用例使用 list 输出的完整 `target/class/method`。原生普通用例只执行所选一项；三阶段中断的准备/恢复方法不能作为普通单用例启动，须用 interruption-snapshot-ready、interruption-migration-recorded、interruption-upgrade-committed 成对局部场景，或 interruption-all；复用完整流程的阶段信号、预期退出 65 和恢复断言，不允许只跑半流程。
- 原生字典场景使用独立的 scenario/…/场景名 覆盖键；失败锁、阶段元数据、回执及日志信号均核对场景名。crud 通过不能替代 template-tie 修复，只有方法名通过也不算场景通过。
- 原生字典场景由 [scenarios.json](../../app/native-tests/scenarios.json) 列出，复用同一 dictionaryProbe 与 SQL 场景，只执行指定组；选择保存在已校验测试清单中，不为生产 App 添加参数。`paging-merge`、`paging-disable` 各执行两项业务触摸及一项键盘就绪前置；前置从原明细搜索控件建立完整键盘、确认原输入仍为空，通过原生“完成”按钮收起软键盘后再返回“记一笔”；文本输入、退格及 Unicode 边界由搜索业务用例验证，不保存业务数据。`merge-relaunch` 执行对应两项触摸，`merge-cycle` 连续验证取消、确认和重启三项触摸。选择依赖页面状态的单用例 test10/test12/test14 时，也显式携带 test09/test11/test13 前置；新增/改名用例 test01–test05、搜索用例 test11/test13 及其依赖链都先执行键盘就绪前置。输出与回执列出实际执行项，其余触摸用例通过共用夹具准备必要数据。
- 多维报表复用 `ReportDimensionPanel`，不改模板/样式。Node 的 `app/src/data/reports/dimensionReports.spec.ts` 与原生单用例 `NativeTests/NativeSqliteTests/testOfflineDimensionReports` 使用同一业务场景：九类支出、五类收入、量价/单位/空分组、180 天/3 样本/50%/10 分钟边界及 v7→v8 索引升级。Node 另核验未舍入排行、截断、旧响应/失败保护和缺失资料，不把模拟器小样本当容量验收。
- 质量历史查询的局部入口为 `npm run debug:ios-app -- check --check app-tests --file src/data/reports/dimensionReports.spec.ts`，定位扫描问题可加 `--name '质量历史实际'`。扫描回归的商品及合成账目在单事务内批量准备，首个商品及账目仍经真实服务生成；准备后重读实际账目数、商品基数及窗外/无关商品两类噪声的数量和日期，拒绝少造数据；不把上千次字典创建的唯一性、排序和独立提交混入报表扫描测试，也不减少商品/账目/噪声规模、不放宽 5 秒单测时限。候选商品只从本次快照提取一次，每组最多 128 个商品、每次最多 256 条历史；完整尾游标续读当前商品，再合并后续商品索引流，禁止逐页重跑候选子查询。回归捕获真实 `ReportQueryService.snapshot` SQL，在 Node SQLite 检查实际 EXPLAIN，再用本机 `python3` 标准库只读重放同一受控数据库、检查计划与返回条数，并按每条 SQLite VM 指令计工作量；文件由原夹具 dispose 回收，不使用用户账本。两种引擎都须命中 `ledger_report_history`，不得出现历史全扫、候选子查询或临时排序；覆盖单商品/129 商品的同时间 ID 分页、512→1024 个不同商品、窗外及无关商品噪声、分页取消和跨商品批次的全局时间过窗。2048→4096 条或候选商品翻倍时 VM 指令增长须小于 2.6 倍；分别增加 4096 条同商品窗外记录和无关商品记录时须小于原工作量的 1.1 倍。查询次数仅作批量读取辅助断言，不能替代实际计划与扫描工作量；这些结构门禁不替代实际容量观测，测量环境按设备选择规则确定。现有 `app-common` 自动发现上述单测，源文件变更沿既有报表专项分流，无须新增套件或默认启动模拟器/远端 CI。
- 多维原生触摸使用 `report-dimensions`，可分别选择 `report-expense-groups`、`report-expense-analysis`、`report-income-dimensions`、`report-quality`；`report-dimension-details` 只组合频次、质量及五类收入，基础分组和习惯/价格不在该组合内；仅当它们已有覆盖当前改动且仍有效的成功证据时，才可用此较小组合补验，否则选择对应分组或完整多维场景。单用例入口携带 `test00PrepareDimensionReport`：通过原页面应用固定 JSON 日期和专用渠道，准备与业务用例分别遵守原 60 秒上限，每个业务用例最多两种维度；不在每个业务用例重复日期操作。排行定位核对真实分组；WKWebView 的 isHittable 不能单独证明未被固定底栏遮挡，触摸前须把排行行的点击中心滚入内容视口；不要求页面底部的整行全部露出。 下钻后的精确“已加载 N 笔”计数通过原生滚动进入实际主导航上沿以内的正文可见区，再核对实际文本；不能只等待屏外标签，也不能用任意计数节点代替约定条数。辅助方法改动须保持无关触摸目标的方法依赖摘要不变。下钻逐维断言预期组成条数及返回后的维度，不假定有占比的行也显示“查看明细”。新增字典、单位和质量样本使用合法 UUID，避免路由校验丢弃条件后误通过。夹具与总览/时间报表隔离，报表金额按原 MoneyValue 精确节点核对；明细行合并 AX 文本时，沿既有编辑入口核对精确实付并关闭，不猜独立金额节点、不修改或保存账目。回读验证整个账本未被分析改写；专项 `ui-report-dimensions` 与最终完整触摸共用相同用例/夹具，最终报告必须有 `touch-dimensions` 测试和原生回读阶段。日常仍先局部定位，不因新专项自动运行远端或完整验收。
- 会话只绑定 create 新建的 iPhone 14 Pro Max / iOS 27.0。每次运行及关闭前都核对会话真实路径、清单权限、UUID、runtime、型号、名称和可用状态；不接管已有设备，不自动换设备。局部失败保留本轮设备、日志和失败回执，可以修复后在同一会话重试；下一轮是否重启按[设备恢复与重启](#设备恢复与重启)统一判断。局部与完整原生入口都不收集耗时的 sysdiagnose，仍保留日志、截图、xcresult 和原断言；完整验收前可 suspend 关闭本轮设备的运行但保留缓存，需要回查时 run 恢复；本轮全部工作结束必须 close，关闭后再次运行明确拒绝。close 重复执行安全，只删除该会话设备和专用构建缓存，保留必要证据。
- 完整流程先校验脚本语法，再执行启动时的不可变快照；执行期间脚本变化不破坏当前进程，但本轮不能认定当前脚本通过，需冻结后复验。所有入口共用工作区命令锁，避免同步资源和构建互相覆盖；并发调用明确拒绝。中断转发给本命令的子进程组并释放命令锁。若进程被 SIGKILL 或宿主崩溃导致锁遗留，先核实 `.local/ios/tmp/ai-agent/ios-command.lock/owner.json` 中 PID 已退出且无相应子进程，再移除该锁；禁止清空共享目录或接管其他任务。

除只读 list 外，命令入口另保存 ios-invocation-*/result.json（scope=invocation），记录包含前置检查的总预算、单调累计耗时、preflight/execution 位置及最终状态。前置检查超时也有证据；尚未取得有效工具链/证据时不创建完整尝试、不消耗完整复验次数。该回执不作为局部修复或完整验收资格。CI 各验证 job 均归档这组入口回执。

整轮预算回归位于 ios-verification.test.mjs，可先用 Node 24 的 `node --test --test-name-pattern '完整触摸.*预算|整轮预算|单调整轮|前置检查消耗' scripts/tests/ios-verification.test.mjs`。受控 CLI 只推进单调时钟，不编译或启动模拟器：验证完整触摸超过 15 分钟但仍在 40 分钟内可完成；前置检查和执行累计超过 40 分钟则失败，保留完整失败锁，旧成功回执不能重试解锁；原生烟测和局部仍按 15 分钟截止。另核对入口与子流程预算同源、阶段上限以及 CI job 的 45 分钟外层限制。统一 script-tests 与 CI 消费同一回归，不以虚拟时钟结果冒充页面或性能验收。

common / ios-build 的工程检查保存于 ios-command-*（scope=engineering），包含 result.json、progress.json 和 timings.json；独立活动许可绑定工作区命令锁及模式，不能直接调用内部 Shell 跳过阶段计时。这类结果不记为局部修复或完整验收，也不消耗完整尝试次数。CI 各验证 job 均归档对应阶段证据，job 超时仍是额外的外层限制。

SPM 准备机制见[构建架构](../architecture/architecture-decisions.md#随包构建与插件装配)。ios-cache.test.mjs 的干净检出场景在临时工程中使用真实 native:sync、锁定 Capacitor CLI 和独立插件副本；仅将未受影响的 Vue 编译替换为最小资源准备，不调用 Xcode、模拟器或网络包解析。断言首次无 CapApp-SPM/Podfile 时同步成功、生成 Swift target 源与 iOS 27.0 清单、重复同步与缺失骨架恢复不覆盖项目，并拒绝链接写入。该结果证明 SPM 初始化和同步，不代表原生编译或页面验收。统一 script-tests 在 Linux/macOS 消费同一场景；局部分层构建在 sync 前另记录 spm-prepare.log，沿用原构建阶段预算。

## 本地产物保留与自动清理

保留参数唯一维护在 [ios-artifacts.json](../../config/ios-artifacts.json)。本地 App 调度器和签名候选入口复用原生命令锁串行维护，不安装后台服务，远端不运行本机清理。按上海自然日，在每天首次受管 App/发布命令执行维护，磁盘低于 20 GiB 时允许再次执行；单纯提交、推送或仅规划 CI 不触发清理。先保护本命令输入再维护：当前候选及复用会话的子缓存一并取得租约，失败、取消时释放正常租约，不更新原始输入摘要。清理错误保留诊断，不把验证失败改为成功。资源检查读取已编译的 simulator/device 包时，维护前只租用其 DerivedData，不续租无关 SourcePackages、不触发重编译；source 检查不租用构建缓存。轻量检查及 Git 提交不以大构建空间作为前置；大构建至少保留 10 GiB 可用空间，且满足预计新增量加 5 GiB 余量。

| 对象 | 保留与容量规则 |
| --- | --- |
| 已登记构建/依赖缓存 | 14 天闲置可回收；12 GiB 触发 LRU，目标 8 GiB；当前使用的缓存先取得租约，清理不删除活动层 |
| 受管模拟器 | 最多 2 个，设备数据预算 4 GiB；闲置 7 天可经既有归属校验关闭；关闭回收会话缓存，保留报告。已有合法但未登记的会话计入数量、保持保护，不自动接管 |
| 无引用普通日志、成功附件 | 常规保留期 7 天，日志及截图/覆盖率附件合计预算 1 GiB；失败原始报告及有效引用持续保护。已失效成功报告的附件按下述判据回收，正文和原始日志保留 |
| 补充 xcresult | 成功记录须先证明全部目标已失效，再按 7 天及 3 GiB 预算回收；当前有效、混合目标仍有效、无法证明失效、未解决失败或直接被引用时保留；已有正式修复记录的失败结果至少保留 30 天。原始 test.log、回读、封存及失败锁不随补充 bundle 回收 |
| 未交付候选 | 无验收引用时保留 14 天；失败 pending 超过 7 天仅回收可重建的 App/xcarchive/导出大文件，原 failed.json 和日志保留 |
| 有效证据与发布制品 | 证据 8 GiB 预警；候选与正式制品合计 10 GiB 预警、预计达到 15 GiB 停止新增候选/归档。不得为满足预算删除唯一有效证据或正式安装包，需人工迁移或明确决定 |

预警作为 warnings 字段出现在 plan/gc 输出及自动维护的 .local/ios/maintenance/last-cleanup.json 中；普通 App/发布命令尚未统一打印返回的预警，也没有桌面或手机通知。预警本身不使命令失败，新增构建/归档的硬限制另由准入检查执行。

容量是回收/准入预算；超限或磁盘压力下可提前回收未到常规保留期的无保护对象，天数不是硬性最低保留期。活动对象、受保护证据及未知占用可能超过预算，此时报告占用，不强行删除。现有无登记缓存和历史目录保留，不能仅凭年龄或名称采纳为自动删除目标。新产生的缓存、局部会话、日志、xcresult 和签名候选记录目录身份与租约；完整 ios-full-*、默认及自定义 ios-ci-* 结果目录由创建入口登记，读取旧目录不补登记。手动签名/安装门禁的新诊断目录统一使用 ios-ci-manual-gate-* 并登记生产终态，旧 ios-gate-* 不自动接管；这些入口不启动清理。执行组取得租约，正常及异常收尾登记状态；索引目录不能登记为产物。强杀遗留的活动登记或命令锁须先核对，不自动夺锁。正式包、账本、外部备份、证书、用户文件及旧端资料不在自动删除范围。

生产终态与租约释放使用独立接口：只有生产者显式登记成功/失败，历史失败标记保持锁存；借用结束只释放占用及记录最近使用，不设置完成、不清除失败、不更新输入。本轮会话关闭明确标记的会话与已删除子缓存可重复收尾，其他任务、普通删除墓碑或重建后的缓存不能套用此豁免。附件登记失败仍继续结束其他产物和租约，保留原执行失败及收尾异常。本地门禁从创建后即覆盖异常收尾，计划写入、索引读取或核验失败均结束本轮活动登记并保留失败；主异常与收尾异常同时发生时一并报告，不自动夺取强杀遗留租约。直接或父目录交付引用、活动父报告租约、显式固定等强保护先独立判定；“已修复满 30 天”只能解除失败造成的保留，不能覆盖强保护。

每次测试产生的过程材料并非全部按时删除：已登记目录中的无保护临时日志和过程文件可随目录回收；截图、覆盖率及 xcresult 按附件规则处理。原始报告/日志、必要失败材料、工作区验证索引、失败锁和人工验收记录按其保护规则保留，正式安装包不自动删除。仓库里的规范、开发计划等长期文档不属于本机产物清理对象；散落在未登记目录的过程材料也不会仅凭名称自动接管。

历史索引继续保护报告正文和日志，不再因此永久保留已失效成功的全部附件。对于新登记的覆盖率目录、截图及补充 xcresult，只有能够证明全部目标已经失效时，才允许释放历史成功引用：App/UI 局部用例及 CI 专项复用既有等价输入校验，混合目标中任一仍有效则保留；普通检查使用真实输入摘要，缺失、损坏、未完成或失败均不能当作过时成功。当前有效报告的引用及显式交付引用仍保护附件。回收仅删除已登记附件，不修改原报告、原始日志、封存、状态索引或失败屏障；未来恢复旧源码时，缺失附件不能恢复成旧绿色，仍须按原消费规则核验并补缺。原始报告及失败历史的保留不会因容量预算强制解除。

先运行 `npm run artifacts:ios -- plan` 只读列出候选、保护原因与预警；`npm run artifacts:ios -- gc` 执行受管清理。清理前重新检查身份、引用与租约，先登记 retiring 意图再原子改名，失败后按同一身份续作；不跟随内部符号链接，不改写原报告或其摘要。每批最多 20 个对象，达到本批调度预算后留待后续。维护索引只压缩已完成删除的旧条目，不清理验证状态、失败历史或原始验收记录。

回归入口为 `node --test scripts/tests/ios-artifacts.test.mjs`，覆盖容量/时间、当前候选及子缓存租约、原始证据和正式包保护、过时成功附件/混合目标/显式引用、默认和完整结果登记、未知目录/路径拒绝、其他任务保护、删除中断及重复维护；强保护与 30 天修复、压力同时成立时仍不得回收，借用和成功归档不得清除原失败。受控关闭 CLI 由 ios-verification.test.mjs 覆盖真实入口的缓存删除及重复收尾；夹具只对子进程显式注入平台，先核验 Linux 守卫拒绝且缓存/会话保持，再以合成 darwin 平台和已替换的 Apple 工具核验正常关闭，在两种 runner 均实际执行，不新增平台跳过、不放宽生产守卫；二者均由既有本地及远端 script-tests 自动发现。真实 release/CI 归档 CLI 在合成目录验证先后顺序及失败保留，回归只清理独立合成目录，不以测试为由清理本机历史数据。当前/混合/未知成功 xcresult、source/simulator/device 资源缓存租约及两种手动门禁成功/失败登记由 ios-artifacts.test.mjs 覆盖；本地门禁计划写入和索引读取异常由 ios-ci.test.mjs 覆盖。

## iOS 交互与容量复核

沿用 `npm run debug:ios-app -- run --session <本轮独立会话>`，单例选 `--case`，场景选 `--scenario`。`ios-review` 核查六个实际页面在 360×800、390×844、430×932、844×390 下的名称、溢出和网络资源，以及状态栏、Dynamic Type 通知和原外壳。`ios-interaction` 分成三个 XCUITest：横竖屏中文/数值键盘、保存可达与草稿保持，竖屏候选搜索/原生日期，横屏候选选择与收键盘后的页头恢复；`ios-candidates` 仅组合后两项，保留前一项已选分类的真实前置。横屏改选沿原输入一次点按聚焦并置尾，向原生键盘退格后先精确核对空值；候选点击中心必须位于清除工具条下缘与输入框上缘之间，不能以工具条上缘或被裁切节点的 hittable 代替真实可触摸范围。仅低高度“记一笔”键盘状态临时让出固定页头，短屏候选工具条允许随列表滚动，避免工具条独占可见区；正常页面与样式仍按原基线；hosted DOM 证据与原生触摸分开登记。三例单独或组合均使用 `interaction-61`、`interaction-62`、`interaction-63` 及对应逗号列表夹具，准备阶段只读捕获空账本、安装/数据集归属、schema、字典和偏好参照，不预写草稿；结束后核对正式业务未写入、字典与无关偏好未改写、草稿属于原数据集，以及实际单价 `12.3456`、候选分类与最终收支类型。SQL 回读 `IOS_INTERACTION_SQLITE_VERIFIED cases=...` 与每例既有触摸完成信号同时必需，仍须通过日志、原封存、安装基线及受管命令终态校验；任一缺失不得登记成功。准备拒绝残留草稿/旧回执，回读拒绝跨安装/数据集、错场景、残缺或链接回执，均不改原数据；这组脚本回归不替代三例实际 XCUITest。对应回归由 ios-debug.test.mjs、ios-measurement.test.mjs 自动纳入本地和远端常规工具测试。不声称模拟器执行了 VoiceOver 或真机硬件检查。合法备份密码字段不属于登录入口，外壳守卫按真实登录/组织/管理路由及入口拒绝。

容量采用 `--scenario scale-10000` / `scale-100000`，支持 `-prepare`、`-native`、`-pages`、`-cold` 子阶段；冷启动定位可用 `-cold-01` 至 `-cold-05` 仅运行对应单例，例如 `--scenario scale-10000-cold-02`。单例回执标明样本序号并明确不采 RSS，避免调试时引入无关进程观测；只能作为局部修复证据，完整专项仍须同轮五份样本，不拼接单例成功。完整场景按准备、原生服务、页面、冷启动执行；局部失败仅复验目标子阶段，不重复完整验收；冷启动自动化故障按既有恢复规则仅重启本轮设备，保留 UUID、数据与有效构建缓存。Capacity-Release 独立缓存与 Bundle 不替换普通调试 App；安装绑定本轮设备、会话和新旧制品。夹具在检查摘要、schema、数量、datasetId、完整性/FK 后才原子安装至隔离 App 的动态沙盒；外部安装、错误回执和未关闭旁路文件拒绝接管。已验证兼容的夹具可复用，测量仍绑定新运行/源码/制品，不拼接多轮局部成功。 换库前在受管容量沙盒内先登记精确操作，绑定会话、设备、独立 Bundle 与操作 UUID；先写权限 600 的会话/设备专属临时登记，完整写入、刷新并关闭后原子发布正式登记，发布前不复制数据库。未发布的空/半写入文件只在受管沙盒的精确专属路径清理，并校验文件类型、所有者、权限、链接数及大小；其他会话文件和非法正式登记不自动删除。登记失败不复制，复制/权限/校验/提交失败清理本次暂存文件并保留原库，清理失败保留主失败与登记。下轮先停止容量 App、重验安装和沙盒归属，再清理登记的残留；原子重命名后中断只清登记，不回滚已提交主库。跨会话/设备、非法登记及链接拒绝，未知文件不按前缀删除。

合成夹具经正式迁移/服务生成，含两类收支、365 天、退款与约 10% 回收站（保留原始支出用于编辑），500 条有界批次；回收期限从执行时计算。服务阶段观测真实 SQLite 与加密备份/保护恢复；页面阶段通过正式路由、表单和桥调用测量明细/筛选、保存、总览、五种时间粒度、九类支出和五类收入，等待当前查询与渲染、回读精确金额，不能以旧快照或服务耗时代替页面。冷启动从进程退出计至可用表单，XCUITest 结果标为自动化保守上界；同一测试会话内执行五个独立用例，每例输出一份带序号的原始样本。汇总必须恰好收到本轮同源码/制品/设备/数据集的五份无重复样本，缺失或混轮拒绝，不拼接旧结果。模拟器记录基线提交、实际工作区源码摘要和 workingTree 标记，不把未提交源码冒充已验证提交；服务取 3 次、文件 1 次、页面各 1 次、冷启动 5 次，按模拟器回归判据判断；App 与唯一关联 WebContent 的 RSS 合计单列，不能混入其他任务或冒充真机门槛。

容量 native/pages 单例预算 600 秒，prepare/cold 及其他单例仍 60 秒；冷启动每例先终止目标 App，再测量真实启动，不预启动目标 App；每轮临时 xctestrun 将失败诊断策略设为 Never，与命令行选项一致；容量 UI target 的 PreferredScreenCaptureFormat 显式设为 screenshots，避免全程录屏竞争启动时的合成/GPU 资源，hosted target 与缓存原清单不改写，失败截图、原始日志及失败状态仍保留。每例单独计时，表单就绪等待使用从启动前起算的 55 秒剩余预算并预留 5 秒收尾，不在 60 秒单例外追加等待，也不扣除慢启动耗时；自动化启动和收尾各受既有 180 秒约束，不能把三段压成 90 秒命令上限，也不延长 900 秒局部整轮预算。收尾仅接纳正常退出，或退出码 3 且明确返回 found nothing to terminate 的已停止终态；该预期终态不先触发异常取消，其他退出、超时及取消仍失败，补偿异常保留具体原因。既有构建/安装/初始化预算累计、失败锁保持。普通 smoke 使用 App scheme 的 NativeTests，不加载 Capacity scheme，日常检查不暗中跑大数据。启动失败先对照 XCUITest launch/自动化会话、WebKit 进程启动/导航与 SQLite 就绪时间；必要时用同一隔离安装包直接启动并短时采样定位，诊断启动不计性能通过，不清空缓存或改变其他服务。冷启动清单/收尾回归由 ios-capacity.test.mjs 的“逐次测试清单”“容量收尾”“冷启动五单例”覆盖，共享执行器沿用 ios-ci.test.mjs 的超时/取消/嵌套清理回归。当前登记 `ui-ios-interaction`，规模专项已接入同一 CI 规划/对账入口；PR 按变更选择原生交互，规模仍按需触发。

性能和容量默认使用[模拟器性能判据](../../config/ios-simulator-performance.json)，不要求额外真机量化报告。基线保存两种规模的既有完整观测指标及原报告 SHA-256/源码归属；硬件型号和逻辑核数在登记时只读核对，不向旧报告补字段。该口径衡量同硬件及相同 Xcode/SDK/runtime、Node、架构和系统环境下的退化，不换算为手机性能；环境不匹配时拒绝比较，须显式审查新的基线，不自动接受本轮数据作为基线。

完整规模报告新增 `performance`：原生服务按现有 3 次样本取 P95、文件按 1 次取值、页面按现有样本取 P95（当前各 1 次）、冷启动取五次最大值，耗时上界为 `max(基线×1.5, 基线+50ms)`，App/WebContent 组合 RSS 峰值上界为基线×1.25。冷启动仍是包含自动化等待的保守上界，不套用真机 3/5 秒目标；少量样本只作当前模拟器回归判据，不声称具备真机 30 次采样的统计精度。每个原生、页面、冷启动和内存指标均须存在；1 万条任一超标则专项失败并保留失败锁，10 万条仅性能超标记为 `observed-over-target`，不阻塞交付；正确性、崩溃、来源、数据隔离及报告完整性错误在两种规模均拒绝。模拟器专项通过不补标实体系统行为或真机性能。

生产者在归档报告前计算判定，本地汇总、CI 收集和既有结果消费均由[同一校验器](../../scripts/lib/ios-simulator-performance.mjs)重算；缺字段、伪造通过或判据变化后沿用旧成功均拒绝。判据绑定规模执行输入，不因单纯修改阈值使无关 UI/SQLite 证据失效；改基线必须走正常评审，不刷新原报告或固定摘要绕过。`scripts/tests/ios-simulator-performance.test.mjs` 覆盖合法边界、超标、不可比环境、指标缺失、旧成功拒绝及定向失效；由既有本地/远端常规工具回归自动发现，不为判据回归运行真实规模。历史 D07 的目标真机阈值保留为可选测量口径，人工真机业务分工见[设备选择](#离线-app-设备选择)。

如用户另行要求真机量化专项，仍使用 `Capacity` Release scheme，两个测试 target 支持 iPhone SDK，原有模拟器守卫不放宽。可信 Mac 按[容量配置](../architecture/environment-configuration.md#离线-app-原生测试配置)设置独立 Bundle、名称及目标设备，签名后执行同组 XCTest，冷启动不挂调试器。`node scripts/ios-capacity-report.mjs receipt.json native-test.log report.json [device-capture.json]` 只消费一次真实成功输出，不触发重跑、不覆盖旧报告。device 报告必须绑定同一运行、源码、制品、夹具和设备，要求干净工作区的 Release 候选，包含端到端时间窗、至少 30 次交互/各 5 次重操作、完整窗口 App/WebView 组合内存与正确性结论；缺项、样本不足或环境不符拒绝通过。组合内存同样绑定运行、源码、制品、设备和规模；冷启动连续测量段的进程缺席必须显式标注，不能用零值掩盖其他操作缺测；MB 按十进制计。该可选专项的严校验保持，不能以模拟器报告代替其 device 输入；未执行不阻断默认开发、合并或交付。

局部 UI 预启动将 App 的原生 stdout/stderr 写入本轮 `app-stdout.log` / `app-stderr.log`（600）；只在受管模拟器及本机私有证据目录保留，不开启远程 Web Inspector。候选原生命中检查使用实际节点类型与可见区域，不能仅凭 WebKit 的 isHittable 点击被工具条或固定栏盖住的行。

协议/隔离回归用 `node --test scripts/tests/ios-capacity.test.mjs`；换库局部选 `--test-name-pattern '容量登记|容量换库'`，用真实 SQLite/文件及创建后写入前、半写入、发布前后、复制后、提交后的子进程强杀验证恢复，并覆盖部分写入与清理同时失败后的重试，不启动模拟器或重复规模观测。外观通知乱序与释放、容量夹具及原设计基线使用对应 App Vitest 局部文件。采样停止或部分证据落盘失败仍尝试停止隔离 App，保留主失败与补偿失败，不能改记测量成功。

完整原生报告的阶段能力从已封存并通过原报告校验的 timings 读取，不要求局部结果才有的扁平 coverage 字段；局部报告仍取成功阶段与显式覆盖的交集。ios-smoke 的 App/Debug 是 hosted XCTest，成功安装阶段可证明 App 组件安装，不能据此证明独立 UI runner、其他方案或配置。旧失败仍按目标与时间核对，不改原报告、补字段或重跑已有效的原生专项以迁就汇总格式。

纯类型检查、资源检查和编译可消费另一用例实际完成的同阶段：必须重新校验原始封存、完整编译源码摘要、全部执行输入、宿主、工具链、同一受管会话与设备，以及晚于失败的真实阶段开始时间；纯类型/资源检查也可由当前全输入摘要完全一致且已严格核验的正式结果，或独立 `debug check`（`app-build`、`probe-build` 或源资源 `resources`）的真实成功提供。独立检查须携带原外层 invocation 与 ownerPid，外层同时绑定本次检查目录、名称和输入，不能借用另一检查的成功；命令及参数符合白名单，阶段日志在本轮目录内、时间有序，外层成功且已释放命令锁；失败、取消、未完成、错归属、旧输入和跳过均不能用于修复，缺少关联的旧检查不补造字段。汇总保留实际检查、日志及外层终态摘要；缓存命中或跳过不能修复旧构建失败。这些阶段不读取账本，不要求相同数据基线；安装、初始化、业务用例和数据回读继续按原场景与基线校验，不使用此例外，旧失败记录不删除。

## 统一套件、按需 CI 与最终验收

公共 runner 在生成实际计划时检查 App 锁文件的下载地址（单独读取登记或判断路径不要求存在依赖锁文件），只接受 npm 官方 HTTPS 源，拒绝私有镜像、HTTP、带凭据或查询参数的地址，避免到安装阶段才等待超时；变更下载地址时核实原版本及 integrity 不变，不据此升级依赖。

[套件登记](../../config/ios-ci.json)统一维护本项目已有检查的执行类型、Linux/macOS 归属、固定范围、专项影响路径、测试文件排除及确有覆盖关系的去重。登记只接入离线 App 的现有执行器，不注册旧 Web、Java、PostgreSQL、服务器部署或尚未实现的真机性能能力。[CI 规划器](../../scripts/lib/ios-ci-plan.mjs)、[执行与对账](../../scripts/lib/ios-ci-run.mjs)由本地和远端同一入口调用；不查询历史绿色或计费，不继承旧提交的验收结论。

验证范围分为日常局部、固定集合和变更专项。日常局部用 `debug check --file/--name` 或原生 `--case/--scenario` 选择目标；固定集合定义该集合一旦执行就必须完成的内容，不表示每次保存、提交或推送都执行。`change` 则按本轮变更选择固定工程集合及必要专项。本地 `plan` 只规划不执行，须显式调用 `run` 才开始检查；远端 PR 的 `prepare`、`run`、`result` 由工作流自动串联。

变更基础套件、固定范围或按变更选择规则时，沿 `registry/selectSuites/executionMatrix` 的所有测试消费方检索精确清单断言；当前分流消费方同时包括 ios-ci.test.mjs、ios-delivery.test.mjs、ios-retired-styles.test.mjs 和 ios-scope.test.mjs，矩阵消费方还包括 ios-verification.test.mjs，不能只验证规划器所在的测试文件。先复现失败断言，再覆盖受影响消费方的定向用例，保留纯单测不扩大原生/UI、实现和混合变更不漏专项以及本地/远端/固定模式的安全基础项。精确预期按已确认契约维护，不从被测登记动态生成预期，不用放宽为子集断言掩盖漏项。仅改这些测试断言时不启动模拟器或重复完整验收，远端仍运行登记的常规工具回归。

影响分析以套件为选择单位；本地 UI 交付证据可按实际用例汇总。例如 App 改动通常会选中 `app-common`，它会运行全部 App 单测及工程检查；`.spec.ts` 变更不因此额外选中 UI 专项。需要快速定位时先用日常局部入口，不为生成正式 CI 报告重复已经充分且适用的局部验证。

| 范围 | 实际覆盖与使用条件 |
| --- | --- |
| `pull-request` | 远端常规：共同祖先到实际 head 按变更选择 Gitleaks 密钥、actionlint 工作流质量、工具回归、App 工程、必要的未签名 iPhone SDK 编译及审计；不创建模拟器。`localRequired` 列出按变更需在本地执行的原生专项，`deferred` 保留未在该计划执行的影响范围，均不计为通过 |
| `change` | 默认本地按变更选择常规及必要原生/UI 专项；完整触摸、容量和安装留在 deferred，仅明确请求或最终候选执行。`--execution remote` 只选常规并列出 localRequired；同一专项合并多条理由 |
| `scripts` | Linux/macOS 验证工具回归、Gitleaks 密钥及 actionlint 检查；不编译 App、不启动模拟器 |
| `app-common` | 常用固定工程套件（根目录 `npm run check:app`）：全部 App 单测及同次执行的 V8 覆盖率、验证工具回归、类型检查、随包资源与探针构建、资源/设计门禁；不启动模拟器 |
| `common` | 固定常规范围：Gitleaks、actionlint、App 工程、未签名 iPhone SDK 编译及依赖审计，不启动模拟器；可本地或远端执行 |
| `app` | 仅本地：App 工程、未签名 iPhone Release 构建及原生 SQLite 集成；不包含完整页面触摸 |
| `final` | 仅本地最终集中验收：App 工程、Release 构建、原生 SQLite、完整原页面触摸、两种规模模拟器专项及依赖审计；固定最小门禁不能被登记删除或由局部替代 |
| `recovery`、`scale-10000`、`scale-100000` | 仅本地显式执行，复用成对恢复或 Capacity 原执行器；规模必须包含准备、原生、页面、冷启动及组合 RSS；缺阶段、混轮、少跑和错误指标拒绝。不是目标真机性能通过 |
| `install-gate` | 可选的严格真机容量汇总，仅可信 Mac 显式提供完整工程、签名及两种规模真机报告时执行，未接入自动触发，也不是默认交付必选项；选用后仍按原规则拒绝缺项及错误候选，不能由工程绿色兜底 |
| `workflow-quality` | 固定 actionlint 检查全部工作流的语法与表达式；每次按变更计划及固定集合必需，不启动设备 |
| `secrets-history` | 本地显式完整已获取历史扫描；`final` 必含，不在日常 PR 隐式重扫全部历史 |
| `dependency-audit` 或其他登记套件名 | 本地可只规划单套件；远端除上述范围外仅提供独立依赖审计，避免引入多套入口 |

本地自动门禁由 [ios-local](../../scripts/ios-local.mjs)安装和组织，专项仍复用原有 plan/run/result 与 [local-gate](../../scripts/lib/ios-local-gate.mjs)，不另建测试执行器。首次在已核实的功能分支执行：

```bash
npm run setup:local -- --base codex/offline-ios-app
npm run status:local
npm run verify:local
npm run push:local
```

`setup:local` 将本仓库 Git 挂到完整的 `.git/codex/hooks-*` 受管转发目录，不改全局 Git。pre-commit/post-commit/pre-push 加载版本化 `.githooks` 并串联原 hook；其他可执行 hook 按原路径 exec，保留参数、stdin、退出码及基于原始路径的资源定位，原文件不修改。整代文件完整写入后才切换 core.hooksPath；半写不启用，切换失败保留意图并复用完整目录恢复，孤立残缺目录不参与重试；同配置重装幂等，受管文件外部变更拒绝覆盖。旧代可能仍被 Git 进程使用，不在重装时删除。目标分支、原 hook 路径及启用状态保存在 Git 私有配置。它在 macOS 钥匙串创建 Ed25519 私钥，只把公钥追加到仓库变量 `IOS_LOCAL_EVIDENCE_SIGNERS`；读取或登记失败不得默认为成功。私钥、账本、原始日志及本机路径不上传。其他开发者须独立安装并登记自己的公钥，不能复制现有私钥。

| 时点 | 动作与阻断条件 |
| --- | --- |
| 开发定位 | 使用既有单文件、单用例和场景入口；不因保存文件自动启动设备。正式本地 CI 执行前登记未完成尝试，完成后自动登记实际结果，强杀或失败不能沿用旧成功 |
| 提交前 | pre-commit 核验暂存区的登记和生成文档，串联既有 hook；不运行原生专项。允许保存尚未交付的开发提交 |
| 提交后 | post-commit 刷新当前提交的本地待验清单，撤销旧交付绑定；不读取原生工具链、不运行测试，不把待验记成通过 |
| 显式本地验证 | verify:local 按目标分支共同祖先至当前源码计算必需本地专项，只补缺失或失效项；有效项重读报告后复用，不执行 final、完整触摸或容量 |
| 推送前 | pre-push 重新读取目标分支、当前 HEAD、本地专项及必要的人工真机验收；缺失、失败或失效则阻断功能分支推送。只核验，不自动启动设备或代填人工通过；notes-only 发布只豁免自身回执引用，混合引用、错误远端或其他提交不豁免 |
| PR 与合并前 | GitHub 分支规则要求 `CI common result` 与 `Local evidence result` 均成功，并要求分支保持最新；PR 核验绑定实际 head/base。本地 hook 在推送前核验证据，不在合并时自动重跑 local-gate；网页和工具合并均受这两项远端必需检查约束 |

`verify:local` 是显式补验动作，可能启动命中的独立模拟器；没有命中本地专项时不读取 Xcode/runtime，也不启动设备。普通文档、无关脚本及纯单测由登记选择常规检查；混合实现变更仍须选择真实影响项。裸 debug 单例只覆盖实际通过项；符合下述粒度与隔离规则时可汇总为登记 UI 套件，不把它当作 final 或完整 touch。

退役样式的选测由 `ios-retired-styles.mjs` 在本地规划与可信 PR 消费端共同判别：仅限 tokens/focus 中无当前源码消费者的旧身份、管理和网页安装规则删除。使用锁定的 CSS 解析器检查选择器语法后，保留规则的选择器优先级、声明及顺序、媒体条件和其他 at-rule 必须等价。选择器内注释、PostCSS 规范化的 raw 选择器、带退役引用的未知引号上下文及非法语法保守回退；注释中的旧类名不能作为退役依据。声明仅忽略普通缩进和冒号空白，hack 前缀与未知分隔符拒绝豁免，其余 raw 值和 important 写法继续参与对比；规则外注释及普通声明空白不误触发专项。外壳排除旧管理员类的守卫只接受保持优先级的既定替换，焦点列表只删除旧分支。设计基线仅允许适配说明变化，原始来源不变。键盘源码的守卫删除仍选择 `ui-ios-interaction` 三例；其他运行源码混改、消费者仍存在、缺源或无法证明时回退原专项。常规套件不减少，执行测量、原报告、失败锁和双门禁不变，不通过缩小选测将失效报告改称有效。修改选测策略须先经独立 PR 合入可信基线，再用于后续清理 PR，不能由 PR 自行降低自己的要求。

工具回归直接导入生产 Python 模块时须使用 `-B` 禁写字节码，并断言不产生缓存；避免干净 runner 在测试期间改写受测源码目录。专门验证字节码隔离的用例仍在自己的合成夹具内生成，不扩大任何证据排除规则。

PR 常规工作流的只读回执作业先通过 `prepareTrustedParser` 校验官方依赖源并以 `--ignore-scripts` 准备当前 PR 锁定的解析器，再读取回执；不发布受保护状态或启动设备。它与可信元数据工作流共用准备实现，后者仍仅安装可信基线锁文件中的依赖并独立发布 `Local evidence result`，不执行 PR 依赖或代码。两侧解析前提须一致，缺解析器时保持拒绝，不按较小范围猜测通过。

选测按实际职责细分：明细组件使用明确名单，恢复面板不因 `Ledger` 前缀归入搜索；共享 `App.vue` 仍保留跨页专项。退役纯样式删除的例外不取消真实键盘消费者：键盘选择器同时涉及 iOS 交互与正常/启动恢复入口时，三类套件均保留，不能沿用新增恢复入口前的单套件预期。启动专项仅在 AST 能证明 `debug create` 于业务执行前返回、完整 Shell 仅在非 debug 或原生业务路径读取、且 `runPartial` 无额外引用时排除业务正文及完整 Shell 的独立修改；启动、关闭、取消、预算和未知调度变化仍选中。无法取得或解析来源时保守保留。基线与候选策略继续取并集，不能只改 PR 登记来取消基线要求；可信远端使用目标分支已经生效的脚本，新规则尚未进入目标分支时不冒充已生效。

`native-sqlite` 的完整 `ios-smoke` 已包含三阶段成对中断恢复。两者同时命中时，由固定语义覆盖规则归并执行；只选 `recovery` 仍执行原独立专项，不由普通单例替代。消费完整原生结果必须逐阶段核对中断与后续恢复的顺序、预期中断标记、独立成功 XCTest 日志及精确阶段回读，缺一不可。独立恢复任务的正式失败、取消或未完成登记仍承接为原生完整结果的时间屏障（`requiredAfter`），较早的完整成功不能覆盖它；实际更晚的完整验证才可建立当前通过，不删除原记录。基线/候选策略并集也执行相同的语义归并；最终完整候选、失败锁及双门禁要求不因此取消。

本地汇总按[执行输入与场景依赖](../architecture/architecture-decisions.md#执行输入与场景依赖)判定失效范围，并按[登记封存与报告消费](../architecture/architecture-decisions.md#登记封存与报告消费)重读原件。成功、失败、取消及未完成使用同一等价关系；[失败屏障](../architecture/architecture-decisions.md#失败屏障与等价证据)逐目标保留，不能用旧成功覆盖新失败，不能补写旧报告或刷新固定摘要。UI 汇总仍要求同会话/设备及业务基线；原生局部不替代完整 SQLite 集成，Capacity 按其执行前登记和真实报告单独校验。

`status:local` 返回 `missingCases` 及已核验的 `proofs`。 `missingCases` 表示当前尚无可消费的通过证明，不等于历史从未执行。判断历史是否测过须回查执行前登记、实际目标/日志、成功或失败终态及原报告；判断能否复用还须匹配当前执行输入、宿主/工具链、会话/设备、数据基线和后续失败屏障。没有找到这些材料时只记“未找到可核验执行记录”，不推断为通过。UI 已有部分有效证据时，`verify:local` 明确停止并列出缺项，避免自动把整套再跑一遍；先按现有单例/场景入口补齐缺项及必要前置，再核验汇总。不能安全独立执行的连续链仍按原场景完成，不强行跳过前置。只有缺失/失效项会被补验，证据核验本身不启动设备。真实 UI/原生实测与最终候选仍按各专项执行，本地协议回归不证明页面或安装通过。粒度回归入口为 `node --test scripts/tests/ios-measurement.test.mjs`；该文件由本地及远端常规工具回归自动发现。

推送将签名回执发布到 `refs/notes/ios-local-evidence`，不进入 App 源码树，也不产生“提交回执后再次失效”的循环；正常快进保留回执历史。回执绑定仓库、提交、目标基线、Git 树、精确专项、输入/报告/环境摘要和签发时间。七天签发窗口到期只要求重新核验并签发，输入有效时不重测。失败回执也会阻断；回执在本机尚未发布时，远端无法感知其变化。`push:local` 在没有新提交时也能发布或刷新回执，并请求现有 PR 的轻量核验；有效且内容相同的签名回执不重复发布。计费或排队受阻不阻止本地验证和提交，远端受阻保持待验，不伪造合并资格。

[可信元数据工作流](../../.github/workflows/local-evidence.yml)只执行受保护基线中的验证器，PR 文件只作为 Git 对象读取；合并共同祖先的改名双向路径按同一选择器处理，同时保留基线和候选策略要求，PR 不能自行删除应跑专项。公钥来自仓库设置，不接受 PR 自带信任声明。必需项缺失、失败、取消、非法跳过、签名错误、旧提交/基线、过期或重复项均拒绝；没有本地必需项时明确判为不适用。核验完成前重读 PR 和 notes 引用，过时快照不得发布成功。`pull_request_target` 的写权限仅发布状态，不检出或执行 PR 代码；仅安装可信基线 App 锁文件中的依赖以准备解析器，不安装 PR 依赖、不执行依赖安装脚本或启动设备。签名证明授权本机签发了结果，不独立证明测试实现无误；当前来源为 GitHub Actions，仓库管理员及有权修改工作流/规则的人员属于信任边界，未配置专用 GitHub App 的来源隔离。

套件说明由登记生成到下面的唯一受管区；运行 `npm run ci:ios-app -- docs --write` 更新，`docs` 只检查。生成器不改正文、不自动暂存；pre-commit 检查暂存版本，远端规划前检查实际版本。影响路径完整性仍需维护回归，生成表不替代业务覆盖审查。

<!-- ios-ci-registry:start -->
变更固定基础：secrets, workflow-quality；F 仅用于尚未命中已知专项的运行期源码。路径先命中下表，再由可信差异分析排除普通 TS 的局部纯类型变化（AST 识别的导出契约及默认赋值导出保守保留）、按 Swift 用例及共享辅助的实际依赖细分；未知或无法解析时保守保留。常规检查不被该细分取消。

| 套件 | 能力 | 执行环境 | 固定范围 | 影响规则 |
| --- | --- | --- | --- | --- |
| secrets | 仓库 secret 检查 | linux；本地/远端常规 | common, scripts, app, final | 显式选择 |
| scripts | 验证工具回归 | linux；本地/远端常规 | scripts | R1<br>R23<br>R24 |
| simulator-boot | 独立模拟器启动与关闭，不编译或验收 App | macos；仅本地按变更 | 单套件/按变更 | R2 |
| scripts-macos | macOS 编排与隔离回归 | macos；本地/远端常规 | scripts | R1<br>R23<br>R24 |
| app-common | App 单测、类型、随包构建与资源门禁 | linux；本地/远端常规 | common, app, final | R3<br>R23 |
| native-build | 未签名 iPhone Release 构建 | macos；本地/远端常规 | common, app, final | R4 |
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

| 规则 | 路径 | 排除 | 命中套件 |
| --- | --- | --- | --- |
| R1 | scripts/**, .github/**, .githooks/**, config/ios-ci.json, package.json, .nvmrc, AGENTS.md, README.md, agent-works/testing/**, agent-works/architecture/environment-configuration.md, config/ios-security-exceptions.json, config/ios-measurement-v1.json | 无 | scripts, scripts-macos |
| R2 | scripts/lib/ios-processes.mjs, scripts/lib/ios-process-scope.mjs, scripts/lib/ios-process-launch.sh, scripts/lib/ios-process-launch.mjs, scripts/ios-app.mjs, scripts/lib/ios-app-full.sh, scripts/lib/ios-host-diagnostics.py, scripts/lib/ios-simctl.mjs, scripts/lib/ios-simctl-sync.mjs, scripts/lib/ios-boot-proof.mjs, scripts/lib/ios-ci-run.mjs | 无 | simulator-boot |
| R3 | app/**, DESIGN.md | 无 | app-common |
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
| F | app/src/** | **/*.spec.ts, **/*.d.ts, app/src/api/generated/** | native-sqlite, scale-10000, scale-100000 |
<!-- ios-ci-registry:end -->

安全工具由 [ios-security.py](../../scripts/lib/ios-security.py)统一固定 actionlint 1.7.12 / Gitleaks 8.30.1。只从官方版本发布下载并核验 SHA-256，仅提取普通可执行文件，完整工具与摘要原子发布至 `.local/ios/tools`；每次命中重新验证缓存内容摘要及版本，不执行 PATH 中的浮动版本。下载和执行有界，拒绝校验失败、损坏缓存、路径链接、空工作流集合、非零退出或不完整扫描报告；不关闭 TLS 校验、不修改系统证书、工具链或全局选择。工作流检查禁用可选 ShellCheck/Pyflakes，范围仍是全部工作流结构及表达式。普通 `secrets` 扫描当前受控/未忽略源码，以及 PR 共同祖先到 head（本地无范围时最近一次提交）的补丁；不复制依赖、私密配置和本地账本。`bash scripts/check-secrets.sh --history` / `plan secrets-history` 显式扫描已获取的全部历史，保留敏感文件名拒绝规则；完整候选包含该历史专项，日常不做重复全历史扫描。

Gitleaks 使用默认规则，禁用行内 allow 注释、外部忽略文件及宽泛目录豁免；唯一例外登记在 [ios-security-exceptions.json](../../config/ios-security-exceptions.json)，必须精确匹配文件、规则和命中行字节 SHA-256，含原因及 UTC 到期日。过期、重复、内容变化或当前已不命中的遗留例外均失败；历史命中按原提交内容核验，不能用当前文件覆盖历史事实。当前仅允许原设计基线 tokens.css 摘要这一非凭据误报，不修改基线原文。输出不含匹配值和代码片段。上述规则变化须同步精确反例，不能扩大豁免来通过。新增安全回归由 `ios-security.test.mjs` 自动接入既有工具套件，实际 Python 夹具覆盖下载/缓存/原子发布、工具失败、范围、路径及例外失效；本地证据回归由 ios-ci.test.mjs 的“本地必需证据”“本地核验真实 CLI”覆盖。工具测试不启动业务服务或模拟器。登记文档生成沿用本节唯一受管区；定时依赖审计的范围与触发规则见下文，不另设安全专项执行器。

覆盖率随既有 App 测试一次采集，固定最多两个 worker 控制插桩并发开销，不延长单测默认时限，也不再单独重跑同一套测试；V8 provider 与 Vitest 同版本锁定。范围为 app/src 的可执行 TS/Vue，排除 spec、声明与生成 API 类型。覆盖率目录独立于执行日志，包含未导入源码；对账重新计算逐文件与总计、校验完整源码清单及摘要，缺文件、坏计数、映射缺失或整轮零执行点不能通过；纯类型文件可以没有执行点，真实 0% 基线仍保留，不用零采集伪装 100%。位置校验兼容 V8 的行尾 null、Vue 源映射逆序和隐含 else 空位置。当前先记录真实基线，不设虚构百分比阈值；原始 coverage-final/summary 与 proof 随同一 attempt 归档。ios-delivery.test.mjs 用真实局部 V8 采集及坏报告反例验证，不把协议夹具当成真机采样。

原生执行组可在本机 `run --group macos --session "$IOS_DEBUG_SESSION"` 显式复用已核验的本轮会话，结束只 suspend、保留缓存；未提供时创建本组设备并在结束 close。外部/闭合会话拒绝，失败与完整锁仍按原规则保留。性能页面、共享组件的所属规则同时登记 UI 与两种规模，命中 UI 不代表容量已覆盖；FormField、AppDrawer 按表单、明细编辑、筛选和数据管理等真实消费者归入共享跨页规则，不作为数据管理专属组件，也不自动选择完整 touch。API、查询/报表组合逻辑、存储、启动和依赖按各自影响选择规模专项，单测、声明与生成类型排除，字典管理等无容量消费的页面不因此追加规模；无已知专项归属的 app/src 运行源码保守追加原生和两种规模，spec/声明/生成类型不走这条兜底。

本地完整规模在发布成功前归集已结束阶段，将 timings 与覆盖范围一并传入与 CI 收集/汇总共用的报告校验器；最终回执保留同一阶段记录，失败不登记绿色。规模对账核验冷启动设备、mode 与 automation-upper-bound 口径；页面/冷启动时间窗必须有限、end > start 且落在真实执行阶段内，之后才比较耗时与窗口长度的 1 毫秒误差，合法亚毫秒窗口可接纳。冷启动单例解析同样拒绝零长度和逆序窗口。RSS 报告由同一采样器绑定 runId、源码/制品、设备、规模、mode、datasetId 及 windowStart/windowEnd，时间必须有限、单调且位于本轮窗口，原生/页面/冷启动阶段均有实际观测，不以峰值自洽代替来源。新增字段缺失的历史报告仍是原版本证据，不能补字段后冒充当前完整规模汇总；需要新汇总时由原执行器采集。模拟器完整规模按独立回归上界判定，不套用真机绝对门槛或要求真机连续采样。

入口接线由 ios-verification.test.mjs 的“完整规模 CLI”局部回归覆盖两种规模的阶段传入、最终回执一致及校验拒绝不发布成功；受控执行器和校验边界不调用 Xcode 或模拟器。真实报告内容由 ios-delivery.test.mjs 的“规模原始报告”校验，共享组件分流由同文件及 ios-ci.test.mjs 核验，冷启动单例/五份聚合由 ios-capacity.test.mjs 核验；上述文件由既有 script-tests 在本地及 Linux/macOS CI 自动发现，不新增完整验收或远端触发条件。

CLI、局部回执、CI 汇总及完整失败锁共用 ios-errors.mjs 的有界原因链，主失败、嵌套 cause 与各补偿失败均保留；循环及过大链截断，不输出堆栈或任意对象属性，不改变失败/取消状态和清理预算。

实际签名候选使用以下签名检查入口；它只核验制品，不代做人工业务验收：

```bash
npm run ci:ios-app -- signing-check --app "$IOS_SIGNED_APP" --candidate "$IOS_CANDIDATE" --output "$IOS_SIGNING_REPORT"
```

以上变量为本次命令参数，不是 App 运行环境配置。candidate JSON 保存 source（同 CI 的 commit/hash）、configuration=Release、workingTree=false、debugger=false、正式 appId、artifactHash、teamId、version、buildVersion、deviceId。仅在另行执行严格真机容量汇总时补充 capacityArtifactHash、measurementSourceHash；正式 App 与独立容量 App 摘要分开，测量源码、版本和 Team 必须一致。signing-check 在干净检出上核对实际 App 摘要、codesign、Info.plist 和描述文件的 Team/设备/有效期，并提取实际签名 entitlements 与叶证书：App ID 精确匹配或合法尾部通配、独立 App ID prefix、权限不超过 profile allowlist、实际证书在授权列表内；App 主动收窄布尔权限可以接纳。授权证据随 signature.authorization 保存，install-gate 使用同一校验器重新核验；缺少该证据的旧签名摘要须重新运行 signing-check，不能手填通过标记。临时描述文件及提取材料处理后回收，不生成或更新证书。签名检查不证明已安装或真实业务已验。

可选严格真机容量汇总使用 `npm run ci:ios-app -- install-gate --input "$IOS_INSTALL_INPUT" --output "$IOS_INSTALL_REPORT"`，默认人工业务交付无需运行。install-input JSON 的 ci/candidate/signature 为对应文件路径，devices 为两份 `{receipt, observation, capture}` 原始真机材料路径数组（含 1 万/10 万条）。ci 必须是现有结果目录的 ci-result.json，入口重新对账其计划、实际原报告及同源码完整候选；候选工作区不干净、签名过期、缺设备/指标、Debug、模拟器、错误候选及稳定性失败均拒绝。1 万条硬指标必须通过，10 万条仅性能超目标可观测；原始材料和逐项判定保留到 install-report.json。也可先 `plan install-gate`，在该结果目录显式放置 install-input.json 后运行 macos 组；不将它追加到普通 final 以自动索取手机/证书。该可选入口未执行不阻断默认交付；手机业务验收、安装及系统专项按设备选择规则判定，协议测试不代跑。ios-delivery.test.mjs 覆盖空采集/合法零覆盖、性能专项分流、规模来源/窗口及落盘原因；ios-signing.test.mjs 用合成授权和受控 codesign/security/plutil 验证共享授权规则、真实 CLI 提取/拒绝接线和临时文件回收，Linux/macOS 均由普通工具回归自动发现。受控工具不证明真实签名或安装通过；失败锁原因链由 ios-verification.test.mjs 的 T15 用例核验。

日常定位仍先使用上面的 `debug check --file/--name`、原生单用例或小场景，不为取得新登记回执重复测试。需要有固定范围与正式报告的集中检查时，在仓库根目录执行：

```bash
npm run ci:ios-app -- check
npm run ci:ios-app -- list
npm run ci:ios-app -- plan change --base "$(git rev-parse HEAD^)"
# 使用 plan 输出的 directory；只执行其中实际存在的组，先 Linux/通用检查，再按必要性执行 macOS。
npm run ci:ios-app -- run --results "$IOS_CI_RESULTS" --group linux
npm run ci:ios-app -- run --results "$IOS_CI_RESULTS" --group macos
npm run ci:ios-app -- result --results "$IOS_CI_RESULTS"
```

`IOS_CI_RESULTS` 是本次 `plan` 输出的 `directory`（`.local/ios/tmp/ai-agent/ios-ci-*`），不是旧运行目录。固定或单套件范围如 `plan scripts`、`plan dependency-audit`、本地环境验证 `plan simulator-boot` 不要求 base；`change` 必须使用可核实的完整 SHA，head 默认且必须等于当前检出提交。规划按 `git diff --no-renames` 同时检查重命名旧、新路径，并包含本地未提交和新文件；已删除路径仍参与影响选择。范围未知时明确拒绝，不猜空变更、不强制扩大为全量。普通说明文档和旧端变更仅运行 App 适用的基础检查；作为程序或执行规则输入的 README、DESIGN、测试规范及 CI 配置按登记保留相关门禁。App 单测及纯数据/组合函数变化优先保留工程或必要原生集成，不因命中业务路径而额外启动所有 UI 场景。启动入口 `index.html`、`main.ts` 和 `stores/bootstrap.ts` 追加原生 SQLite 与原页面首屏专项；`App.vue` 在保留这组启动检查的同时，按共享根组件的缓存、路由出口、全局撤销与通知职责选择跨页 UI 专项，覆盖明细编辑返回和报表下钻返回，不降为仅首屏检查，也不自动改成完整 touch；通用组合框及全局状态组件按实际消费者覆盖相关页面，商品/名称输入控件限于录入和个人配置，字典筛选控件限于明细与报表，不因名称含 Dictionary 而附带字典维护专项。对应 `.spec.ts` 仍只走工程检查。新增共享入口、业务消费者或独立场景时须维护影响路径；自动选择不替代影响分析或页面呈现验收。

机器计划 `ci-plan.json` 绑定执行位置 execution、源码内容、提交、登记、变更范围、必跑套件、localRequired/deferred 与命中理由；执行前后及总对账重新规划，拒绝删减必跑项、旧版本、参数变化或执行中修改源码。执行器复用原命令、受管模拟器和证据锁，同一 macOS 组复用其新建的独立设备，结束时关闭自己的会话。每套件保存运行/失败/完成回执和原报告副本与摘要，不能覆盖已有运行或失败现场；组清理失败也使整体未完成。跨主机只核验携带的原报告，不读取另一台机器的绝对沙盒路径。远端每组按 attempt 独立归档，重跑失败作业沿用原计划制品名；汇总仅采用每组最新 attempt，最新失败/缺失/错误计划不能回退旧绿色。未重跑的组保留同计划有效报告；job 本身失败或取消仍使整体未完成，历史归档不覆盖。

`result` 逐项对账必跑与实际，生成 `ci-result.json/md`：缺项、失败、取消、额外套件、错误环境/版本/范围、原报告缺失或被篡改均不能通过。原生实际用例、App 单测数量和脚本回归摘要须与原报告对应。由 [报告校验器](../../scripts/lib/ios-test-reports.mjs) 按 mode 核对工程/资源、原生构建/安装/初始化及相应测试、恢复或回读的必需阶段和原日志；原生构建须有实际成功信号，缺少阶段不能靠重新计算摘要补足。受控测试夹具的外层命令起点不得晚于内层测量起点，结果制备耗时不能倒置包围关系；真实外层晚启动仍须拒绝。脚本调试、完整入口和 CI 共用 TAP 执行与校验：必须有实际通过用例，失败、取消、TODO、空执行及计数不完整均拒绝；Linux 仅允许套件登记 `scriptSkips.linux` 中明确列出的 macOS 专用测试，逐项 SKIP 名称和数量必须对应，重复、未登记及错误平台跳过均拒绝，macOS 不允许跳过。独立脚本 runner 清除继承的 Node 测试上下文，输出上限 16 MiB，超出或执行失败不能取得成功回执。单组通过不代表整体完成；只有 `final` 全部必需项及组清理通过才输出完整候选标记。 取消、超时与补偿清理共用[受管进程机制](../architecture/architecture-decisions.md#受管进程与取消清理)，主失败和清理异常均须保留。

本节工具回归使用 `node --test scripts/tests/ios-ci.test.mjs`，日常以 `--test-name-pattern` 定点运行。覆盖边界如下：

- 对账与选测：必需阶段、启动/共享组件分流、TODO 与平台 SKIP、attempt 隔离、审计受阻；被过滤的运行不作为整套成功证据。
- 进程归属：真实子进程的超时/取消、嵌套进程组、外层先强杀、取消后补偿组、登记前后中断及关闭标记写失败；同时核验跨调用隔离、其他任务保护、迟到回调和快照失败。
- 取消判据：就绪信号后触发 abort，从 abort 前建立独立单调 3.5 秒截止，命令终态和 PID 退出共用截止；预先撤销不得启动。屏蔽本次取消监听的正常/短宽限反例必须得到 `TEST_CANCEL_DEADLINE`，含收尾总时长早于既有 10 秒执行超时；超时后强杀本例进程组再等待收尾，不能把补偿当作取消通过。
- 预算隔离：生产默认 10 秒清理宽限与执行预算独立。测试只可通过内部 `cleanupGraceMs` 缩短清理宽限至 0–10000ms，无 CLI/环境覆盖；不得按全局毫秒值替换执行计时器。慢预检须实际走到就绪及取消分支。
- 慢快照：注入 200ms 延迟，正式预算内应正常取消；100ms 清理宽限必须同时保留取消主因、进程树超时和聚合清理失败。外层先强杀用 500ms 清理宽限容纳实际快照，仍早于内层 10 秒；就绪等待和 abort 后收尾各有独立 3.5 秒截止，不将 Darwin 冷启动误塞进 100ms 成功条件。

只定位外层超时可用 `node --test --test-name-pattern 'CI 真实内外层' --test-skip-pattern 'outer-SIGTERM|outer-SIGINT|outer-force|inner-' scripts/tests/ios-ci.test.mjs`。此类回归不构建 App 或启动模拟器，PR 执行登记的常规工具组；命令内失败与清理的实现见[受管进程机制](../architecture/architecture-decisions.md#受管进程与取消清理)。

依赖审计复用 [OSV querybatch](https://google.github.io/osv.dev/post-v1-querybatch/)，仅收集 `app/package-lock.json` 的 npm 直接/传递/开发/可选依赖及 Xcode 提交的 `Package.resolved` 中 Swift URL+版本（无版本时使用锁定 revision）。锁损坏、空集合、不支持项、网络/HTTP/格式错误、返回缺项、循环分页或超出预算均保留未通过，已知漏洞直接阻断该套件；不自动升级依赖、接受风险或添加豁免。审计报告列出全部受检锁项、时间和发现；不证明操作系统、未锁定外部制品或所有原生代码无漏洞。依赖输入变化自动加入 PR 与 `change`，`final` 必跑，也可单独按需执行；默认分支每天 UTC 21:17（北京时间次日 05:17）只执行 dependency-audit，可能排队延后。日审计独立显示，不覆盖 PR 结果、不无条件冻结无关 PR；最终候选须有匹配当前锁文件的有效审计。已知漏洞失败，网络或服务故障保留受阻；不自动升级或无限重试。

[远端工作流](../../.github/workflows/offline-ios.yml)在 PR opened/synchronize/reopened/ready_for_review/edited 时自动按变更触发，不设路径过滤，以保证仅文档 PR 仍有通用门禁；edited 包含更换目标分支后的重新规划。同一 PR 新运行取消旧运行，取消不能通过。普通分支 push 和普通标签不启动常规流水线；定时仅依赖审计，手动或专用标签只接受 scripts/common/change/dependency-audit。旧 app/final/recovery/scale 请求不再触发远端，远端执行与对账入口也会拒绝本地或模拟器计划，不能通过手填计划绕过。计划生成 Linux/macOS 分组矩阵；各组读取同一计划并归档原报告，总结果 job 合并并对账，失败/取消 job 不能被报告绿色遮蔽。命令尚未生成套件报告就失败时，仍归档 ios-check-* 的 check.log/result.json 及 native-* 的阶段日志、app-tests.json，保留实际 TAP 失败原因供局部定位，不只保存外层错误路径。macOS Apple 工具链按[环境配置](../architecture/environment-configuration.md#离线-app-原生测试配置)显式固定并在依赖安装前只读核验，不使用镜像浮动默认 Xcode。通用/脚本组沿用 10 分钟，工程/SDK 构建组及本地原生组沿用 45 分钟外层预算；本地组执行也从前置检查累计同一预算，各阶段及单用例上限继续独立生效。普通请求标签为 `ios-ci/<scripts|common|dependency-audit>/<唯一名称>`；`change` 标签须写明起点：`ios-ci/change/<完整 base SHA>/<唯一名称>`。例如仅请求脚本回归：

```bash
IOS_CI_TAG="ios-ci/scripts/$(date +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD)"
git tag "$IOS_CI_TAG" HEAD
git push origin "refs/tags/$IOS_CI_TAG"
```

非审计请求的规划、执行和汇总作业均先用 `npm --prefix app ci --ignore-scripts` 准备同一锁定解析器，再生成或复核计划；规划前的请求识别复用 `requestedScope`，不在工作流另写触发规则。仅在执行作业安装解析器会使干净检出的 AST 投影与计划不一致，必须修复准备顺序，不能放宽旧计划拒绝或刷新固定摘要。定时、手动和专用标签的 `dependency-audit` 三类入口均保持只读锁文件，不安装依赖。工作流顺序、各触发入口及缺失解析器后的跨进程计划一致性由 `ios-ci.test.mjs` 回归。 容量封存/归档的工具回归对所有原生命令使用替身，显式限定并在退出时恢复平台属性，Linux 同样执行全部正反例，不跳过生产守卫。十万条夹具组成单测只对其隔离数据库设置 64 MiB 页缓存并回读确认，保留实际记录数、约束、事务与 30 秒预算；不改共享夹具或性能测量入口，也不作为 D07 设备性能证据。

标签固定被测 SHA，不删除或重写既有请求标签。工作流位于默认分支后，也可在 Actions → offline-ios → Run workflow 选择分支及 `verification`（默认 `scripts`）；选择 `change` 时提供 `base_revision`。计划默认本地执行；prepare 强制远端，显式本地模拟器计划不能进入远端 run/result。相关本地专项须在开发阶段完成，数据库升级、备份恢复、数据隔离等不可全部延期；合并前核对匹配源码/依赖/工具链/夹具及范围的本地证据。源码、登记、执行位置或相关输入变化使旧计划/证据失效；旧失败和完整失败锁仍保留，不能由新常规成功解除。普通测试命令不会创建标签或等待远端；受管推送入口只为已有 PR 发送轻量回执刷新，不触发模拟器；远端计费、额度、排队或平台故障单独保留受阻/待验，不阻塞已有本地证据支持的开发与提交；发布回执失败时保留待发布状态，不能凭旧绿色合并，也不自动重跑或扩大范围。原有完整失败锁、缓存隔离和阶段/整轮超时继续生效，受阻不等于通过。

最终候选稳定后在本地集中执行一次 `plan final`，不因提交、推送再本地全跑；远端常规受阻保留失败或待验，本地必需验证可继续；最终原生和真机验收不得由远端常规绿色代替。完整失败先回到相关局部修复，没有新证据不重复完整验收。指定 iPhone 的签名安装与打开就绪由 AI 核验，业务验收接受用户实际反馈，性能容量默认使用模拟器；缺少本次交付所需结果时不宣布交付通过，不追加默认真机量化要求。

`simulator-boot` 是纯环境专项：进程清理器、登记/启动管道或 App 命令控制器（含共享完整入口 Shell）实现变更时，本地 change 选择该专项，PR 只选工具回归并列出本地待验专项，模拟器冷启动必须作为 macOS 首项，在工具回归负载之前完成；仅改对应单测不触发真实模拟器启动。它只通过受管 `debug create --boot --after-boot close` 新建、启动并关闭本轮设备，不编译或运行 App；不接受旧会话启动回执，也不能替代原生 SQLite、页面或完整候选验收。计划、实际环境回执及关闭状态仍由统一入口对账，本地专项失败阻断对应本地验收，不能被远端常规结果覆盖；原生启动预算不延长。局部先运行 ios-ci.test.mjs 的“CI 清理直接”“CI 慢快照”“CI 启动环境专项”，再按影响覆盖既有嵌套取消/补偿场景；真实环境专项在本机独立模拟器通过统一入口核验，不能用原生工具替身或单条命令契约替代。

本地受管生命周期使用 `debug create --boot --after-boot suspend|close`：纯启动专项选 `close`，后续原生业务选 `suspend` 并复用同一 UUID/缓存；已有会话直接按归属复用。启动须证明初始 Shutdown、匹配设备的完成终态及生命周期收尾，具体[工具路由与取证机制](../architecture/architecture-decisions.md#模拟器工具路由与生命周期)由架构维护。暂停/关闭共用既有 120 秒管理预算，关闭失败保留现场，不重建或延长预算。远端常规检查只核验已固定的 Xcode/SDK，不创建启动环境、不运行设备专项。

PR 与手动请求使用不同汇总名称：PR 固定为 **CI common result**，只表示远端常规检查通过，不能表示本地模拟器、真机或完整候选已通过；本地待验清单在 JSON/Markdown 标记 not-verified-here。供分支规则选择；其他请求为 `CI suite <profile> result`，不以某个专项的成功覆盖 PR 门禁。`result` 无论 plan/checks 成败都启动，`require-jobs` 与报告对账同时要求 plan、checks 为 success；failure、cancelled、skipped、空值和缺失状态均不通过。远端 result 缺少作业状态不得退回本地模式；计划或制品缺失也使汇总失败。各作业统一检出 PR 实际 head，关闭凭据持久化，不用 `pull_request_target` 执行 PR 代码，也不接入证书/真实账本。分支规则要求 `CI common result` 与 `Local evidence result`（当前来源均为 GitHub Actions），不要求可能不适用的矩阵组或手动专项。常规汇总也核验 PR 回执作业，不能用 failure、cancelled、skipped 或缺失状态通过。首次接入目标尚非默认分支时不 dispatch 未部署的可信工作流，须核验当次 PR 的只读回执作业；先验证普通 PR 中只读回执消费，再部署可信基线工作流并核验正反例，最后启用新增必需检查，避免门禁尚未产生结果就锁住所有 PR。默认开发分支使用 codex/offline-ios-app，main 保留旧 Web 历史，后续功能 PR 均指向 iOS 主线；默认分支切换与规则启用是一次性的已授权配置，日常本地测试不修改仓库设置。

普通工具回归按 `scripts/tests/ios-*.test.mjs` 自动发现，局部和完整入口共用同一叶子执行器与文件集合；新增文件同时使输入证据失效，不接入旧端测试。新增 UI 用例须同时接入现有选择器与单例/场景登记；未接入的 Swift UI 测试会被 check 拒绝。原生交互专项的源码通配路径排除 `**/*.spec.ts`；仅改 textScale、appearance 或 useKeyboardViewport 单测时只选 secrets/app-common，实现或混合变更仍选原生交互，分流回归位于 ios-ci.test.mjs 的 `T14 单测变更`。新增/调整套件须同步登记与影响路径、原执行器和报告语义，并先执行 `npm run ci:ios-app -- check` 及 ios-ci.test.mjs 中受影响的定向用例（`--test-name-pattern`）；共享协议受影响时再扩大范围。涉及原生编排且低层无法覆盖的变化才补相关独立模拟器局部场景。本地/远端分流及拒绝通过 ios-ci.test.mjs 的“本地按变更与远端”“真实远端入口”覆盖；PR 分流、真实 prepare/result/require-jobs 入口与失败/取消/跳过拒绝可局部运行 `node --test --test-name-pattern 'PR 计划|PR prepare|CI common result|CI 工作流' scripts/tests/ios-ci.test.mjs`；验证共同祖先范围、head 绑定、延期专项、手动结果隔离与始终汇总，不运行 App 完整验收。完整规模 CLI 协议夹具同时提供受控 xcode-select/xcodebuild/xcrun，显式清空继承的 DEVELOPER_DIR 后仍须通过，不依赖 Linux/macOS 宿主是否安装 Xcode，也不扩大平台跳过清单。本地 CLI 夹具显式清除托管宿主的作业状态，并设置本地上下文；另用 GITHUB_ACTIONS=true 运行“CI 正式 CLI”与“PR prepare”局部回归，确认本地模拟与真正远端的缺状态拒绝不相互污染。该回归经既有 `script-tests`、App common 及远端 CI 同源消费，覆盖改名双向路径、范围隔离、计划篡改、失败/缺失/空报告、跨目录对账、失败锁保护与依赖审计故障，不用受控执行器测试冒充 App 页面或远端验收。

非原生局部结果位于 `ios-check-*`，原生局部结果位于会话 `run-*`：保存实际选择/执行范围、输入摘要、状态、耗时、日志和适用回读，成功输出 `EVIDENCE=`；局部结果不更新完整验收状态。回归按以下入口选择：

| 入口 | 主要判据 |
| --- | --- |
| [ios-debug.test.mjs](../../scripts/tests/ios-debug.test.mjs) | 选择/前置、受管设备拒绝、夹具与真实回读、命令锁及脚本快照 |
| [ios-verification.test.mjs](../../scripts/tests/ios-verification.test.mjs) | 精确失败目标、来源/环境/时间、A→B→A 历史锁、多份修复、阶段与整轮预算、缓存恢复、首败取消及完整入口许可 |
| [ios-cache.test.mjs](../../scripts/tests/ios-cache.test.mjs) | 分层命中/失效、安装与数据基线、沙盒迁移和替换中断恢复 |
| [ios-measurement.test.mjs](../../scripts/tests/ios-measurement.test.mjs) | 封存、真实信号、局部汇总及新失败屏障 |

上述工具回归不冒充页面实测。受管 CLI 分支仅在登记允许的平台执行，Linux SKIP 与 macOS 必跑按同一精确名单核验。累计预算夹具须绑定真实父子 PID；局部 CLI 清理托管作业变量，远端拒绝反例显式保留 `GITHUB_ACTIONS=true`；两侧使用锁定解析器及真实规划，避免被无关的计划失效提前截断。

## 业务专项验证

### 收支保存与编辑

收支写入先运行 `debug check --check app-tests --file src/data/entries/entryService.spec.ts`；表单错误/冲突接入运行 `debug check --check app-tests --file src/components/entrySubmission.spec.ts`，失败可用 `--name` 仅选择对应用例。`testOfflineEntryWrites` 共用 [entryScenarios](../../app/test-support/entryScenarios.ts)，在原生 SQLite 验证精确量价、引用、幂等、旧编辑回放冲突、时钟回拨后重试、最终回执故障回滚、撤销和旧版升级。v3→v4 覆盖 205 条跨批次快照检索键回填、数据步骤故障时 DDL/数据/履历回滚、用户配置保护及数据步骤/算法摘要篡改拒绝。丢失确认场景丢弃原提交返回值、关闭并重开连接后使用原操作 ID 重试；实际 App 进程重启后回读另由 Release 触摸用例 test15 验证，不把连接重开写成进程杀停证据。

收支 UI 用例的设备准备沿用[设备恢复与重启](#设备恢复与重启)，业务前置与组合范围见下文。

键盘前置失败时先运行 `debug run --session "$IOS_DEBUG_SESSION" --scenario keyboard-ready`；该场景仅运行原键盘前置，复用只读字典夹具及 SQLite 回读，不连带记账，也不能登记为业务 CI 套件或代替其通过证据。原 60 秒单用例和 180 秒测试启动预算保持。底栏通过正式 Link 名称定位（“明细”对应“收支明细”，“报表”对应“收支报表”），沿用末项优先，过滤无效或屏外 frame 后核对可触摸状态；不绑定 WebKit 暂留的旧首项，不先枚举全页面 Any 节点，也不以截图后备绕过底栏不可操作状态。普通点按先按精确标签查询 Button、Switch、Link，均不存在时才查询通用节点；继续核对有效 frame 和可触摸状态，不通过放宽用例预算弥补 AX 全树枚举开销。持久文字存在性先查询原生 StaticText，再查询原有精确/前缀 AX 节点，仅缺失时截图 OCR；保留原文字判据、包含匹配后备和条件等待预算，避免每个已存在文字都重复整屏识别。首次键盘可能出现系统滑行输入引导，底层键盘节点不代表可操作；前置只在截图命中已确认的 “Speed up your typing” 引导时点按其 “Continue”，并确认引导消失，再核对按键、空搜索值和可触摸的“完成”及收起结果。不泛化处理其他弹窗，不修改系统偏好、不关闭空闲等待，也不以延长预算或重复运行代替定位。 收起键盘优先检查首个可触摸的“完成”匹配；首项为旧节点时仍筛选当前可触摸候选；所有候选先核对存在、有效非零 frame 与屏幕相交，再读取 isHittable，保持 3 秒条件等待和键盘消失断言，避免正常路径全量遍历 AX。

收入备注聚焦或原生输入窗口交接故障先用 `debug run --session "$IOS_DEBUG_SESSION" --scenario income-note`：只执行数值键盘聚焦/两次收起及原收入备注编辑，不重放此前保存、重启或草稿检查。 备注触摸锚定输入框上部可见内容，确认完整键盘就绪后输入，收起前后分别核对精确值；shellState.spec.ts 对输入框和备注框复现完整键盘→68px 工具栏→完整键盘→视口恢复（含小数像素），要求过渡不失焦、不截断首字符、不提前恢复滚动，真正收起后仍结束焦点并取消卸载任务；保存成功提示不能代替 SQLite 回读。受管空账本夹具预置一笔未编辑收入，回读必须证明备注精确更新为 `T6 edited`、版本 1→2，目标其他业务字段、字典、模板、历史账目和数据集身份保持，检索派生列须按新备注正确重建；夹具时间与原页面一致精确到分钟。预置来源不能证明收入保存或收支组合通过。该场景不作为业务 CI 套件，不解除完整组合失败锁；原 `entry-cycle` 及公开 test16 仍保留全部业务前置。新交接用例接入原收支专项与完整报告，日常只选局部，不自动重跑前六项。每个用例仍为 60 秒，不拆走备注聚焦来延长原编辑预算。

需要复验连续保存后的同一界面会话时，使用 `--scenario income-note-after-save`：仅选原 `test16IncomeBSaveContinue` → `test16IncomeContinueEdit`，不插入额外的键盘交接用例，也不重放其余五项。夹具仅准备收入输入草稿及支出 77 草稿，正式收入必须经原“保存并继续”创建，再经原备注路径编辑；回读必须得到唯一一笔 1000 元收入、完整备注、版本 2，且原支出草稿、业务时间、其他来源、字典、模板、数据集及派生检索列正确。此局部场景同样不能冒充完整收支专项或解除其失败锁，原单例 60 秒上限及输入精确值断言不变。

原页面触摸组合使用 `debug run --session "$IOS_DEBUG_SESSION" --scenario entry-cycle`：包含键盘就绪、支出的保存并终止/重启/编辑回读，以及收入的配置/连续保存与另一类型草稿/备注编辑；八项（含只聚焦/收起、不改金额的输入窗口交接回归）在同一安装及自动化会话连续执行，各用例仍为 60 秒，test15 结束与 test16 开始之间不额外重置；test15 结束须关闭编辑抽屉，不能让模态层挡住下一条导航。单独定位仍可用 `--case DictionaryUITests/DictionaryTouchTests/test15ExpenseWriteReopen` 或 `test16IncomeContinueEdit`。每次运行结束终止 App，只读 SQLite 回验金额、量价、名称快照和版本；entry-cycle 必须同时保留两笔结果，单收入场景还须确认没有误提交支出草稿。夹具只准备字典及过往名称，不替代待验收的页面提交。完整原生入口包含写入探针，完整触摸入口在字典/末页场景后追加独立收支夹具并运行同一八步组合，CI 复用该入口；公开的 test15 回读入口自动包含保存与重启前置，test16 编辑入口自动包含收入配置与连续保存前置，中间步骤不单独开放；完整报告必须包含这些步骤的实际通过记录。键盘前置复用原页面截图文字定位执行原生点按，断言完整键盘包含按键、搜索仍为空并正常收起；不额外输入/退格或提交搜索，相关行为由查询和表单专项验证。收支保存核对原页持续结果卡、精确金额及可用撤销入口，再按场景重启/编辑并回读 SQLite；收支结果卡共用 expectSavedSummary，以三处精确原生文本节点核验，允许正常位于折叠线下，不先用屏幕 OCR 等待；不把五秒成功提示当作保存完成的唯一信号。收入保存并继续的提示原文、五秒关闭边界、退场节点回收及持续结果卡由 entrySubmission.spec.ts 的实际组件回归核对，XCUITest 仍保留金额清空、保留渠道及支出草稿的断言。单用例绿色不能代表组合通过。日常局部通过后不自动全跑，模拟器保存/重开耗时只作开发观测，容量默认使用独立模拟器专项，真机量化仅在另行要求时验证。

### 草稿、偏好与模板

草稿、偏好与模板变更先以 `debug check --check app-tests --file src/data/personal/personalState.spec.ts` 验证 SQL/事务/兼容，草稿调度和偏好竞态分别选择 `src/composables/useLedgerDraft.spec.ts`、`src/stores/preferences.spec.ts`，表单提交冻结复用 entrySubmission 回归。useLedgerDraft 的支出/收入参数化用例覆盖旧慢写失败后直接续写最新快照；连续失败按防抖已到期/尚未到期、续写期间有/无新输入组合验证。失败接管落盘时取消既有防抖，每轮最多一次失败续写；连续失败后推进计时器不得自动产生第三次写入，最新输入及失败提示保持，后续前后台落盘成功后才清除提示。定位遗留防抖时可在该文件使用 `--name '防抖到期=false'`。同组还覆盖清除/切换数据集后迟到失败不复活草稿。`testOfflinePersonalState` 共用 [personalScenarios](../../app/test-support/personalScenarios.ts)，在真实 SQLite 桥验证双草稿重开/过期/非法旧值与失败重试、偏好消费/重置、模板白名单/同名更新/改名合并/失效回退/来源删除、排队旧数据集拒绝，以及 v4→v5 故障回滚与仅补缺省；不能用这些内部场景代替实际页面操作。

草稿、偏好与模板页面局部入口为 `--scenario template-cycle`（键盘前置及 test17–21）和 `--scenario draft-relaunch`（键盘前置及 test22–25），组合 `personal-cycle` 连续执行全部。单个依赖用例显式补前置：test18 带 test17，test20 带 test17/19，test24 带 test22/23，test25 带 test22/23/24；其余只跑目标及必要键盘前置。模板页首动作被空基线的“到期清理已延期：尚无时钟观测基线。”遮挡时，通过原“关闭提示”操作关闭这条已知通知并确认消失，不隐藏其他错误、不改页面或夹具时钟来绕过。test19 可单独执行 `--case DictionaryUITests/DictionaryTouchTests/test19DisableTemplateUnit`；单位停用先复用原“搜索单位”控件输入“日常份”、收起键盘，再操作管理行与原确认框，不依赖未筛选列表的首屏或滚动记忆。含 test19 的局部夹具额外准备 21 个 PageUnit 背景单位，使目标落在首屏外；这些背景项保持启用，回读拒绝未停用目标、误停用背景项或改动来源账目。完整流程复用前一分页阶段的长列表。检索/键盘辅助同时由既有末页用例消费，保持其分页与启用筛选断言。均使用本轮空沙盒的独立 t7 合成字典与有效来源，不预写被验收的模板、偏好或草稿；页面执行同名加入、选择/失效提示/移除、双类型输入、真实 Home/终止重启、主题和偏好重置。结束后只读回验对应范围的草稿/偏好/模板、来源账目金额/备注/版本及无额外入账。完整 touch 在收支写入组后准备同一 t7 来源并执行 test17–25，CI 调用相同入口；首次字典阶段显式排除这些依赖不同夹具的用例。新增脚本反例确保未执行、草稿串写或来源被改写均不能通过。上述局部场景不携带调整/回收站验收，也不补标手机安装或人工业务验收。设置摘要按完整按钮可访问名称核对，标签和值可能合并；明细优先按按钮/标题定位，OCR 仅作后备。模板成功以子操作层关闭及 SQLite 版本/内容回读核验，不依赖短暂提示；移除核对目标消失并保留其他模板，不把“移除一项”等同于整个列表为空。

金额替换定位先用 `--case DictionaryUITests/DictionaryTouchTests/test22PrepareDualDrafts`，通过后需要验证重启链时再跑既有 `--scenario draft-relaunch`，复用本轮独立模拟器和分层缓存，不重复模板或完整 touch。金额/数量字段共用 replaceEntryField：先读取原值，只点按一次输入框右端内侧，同时聚焦与光标置尾；再按既有 3 秒窗口确认原生键盘存在且含按键，通过 app.typeText 向当前原生键盘一次发送退格串与新值，不在清空后重新依赖输入框 AX 节点的焦点标记。禁止先居中点按、再在键盘重排后用可能过时的 AX 坐标二次点按；通过系统“完成”结束编辑后，以原有精确值断言核对完整新值，保留 3 秒上限，失败时记录实际值和类型，不重放输入；空框占位值退格安全，不把占位值当作实际旧金额。不依赖“全选”菜单，不用 JS 或改库代替输入。test22 分别经支出 0→77、收入 1234.56→222 覆盖空输入、零值和小数完整替换，再真实 Home/终止 App；test24/25 保留两类草稿重启恢复及偏好重置后不丢失断言。SQLite 回读须同时得到当前数据集的支出 77 和收入 222，且来源账目不变。金额步骤守卫和支出/收入参数化的单类型、旧金额拼接、跨数据集拒绝回归位于 ios-debug.test.mjs，先用 Node 24 的 `node --test --test-name-pattern T7 scripts/tests/ios-debug.test.mjs`；其中直接 SQL 仅用于检查器正反例，不作为页面证明。CI script-tests 与完整触摸调用同一回归和 test22–25，不增加自动重试或延长单例预算。

### 退款报销与回收站

调整/生命周期变更先运行 `debug check --check app-tests --file src/data/entries/lifecycleService.spec.ts`：Node 与原生共用 lifecycleScenarios 的 5 组调整/生命周期、失败回滚、时钟与取消、批次上限、v5→v6 升级场景；平台事件合并另由 `src/platform/cleanupLifecycle.spec.ts` 验证。`testOfflineAdjustmentLifecycle` 在真实 SQLite 桥执行相同场景。自动清理每批合计最多 100 行、每个前台轮次最多 5 批；先清关联调整再清来源，任何中断均从剩余对象继续。时钟无基线/回退/漂移/跨启动长间隔只延期本轮，不循环重试；状态和最小断点与删除同事务，不能用失败批次冒充已删除进度。

清理收尾故障可先选 `--file src/data/entries/lifecycleService.spec.ts --name 最终状态`；需要联动回归时，按影响选择该文件的 6 项回归及 `src/platform/cleanupLifecycle.spec.ts` 的 14 项事件回归。共享 `cleanupFinalizationScenario` 注入最终成功状态写失败、失败状态再写失败及首批删除失败，验证已提交数量、通知、原因链、维护断点和后续恢复；原有批次故障另验证部分完成提示。原因链仅保留内存，不写入维护 JSON。原生局部入口为 `debug run --session "$IOS_DEBUG_SESSION" --case NativeTests/NativeSqliteTests/testOfflineCleanupFinalization`，只运行新增收尾场景，不隐式携带调整/生命周期的 5 组；完整原生和 CI 自动发现同一测试，日志摘要保留其完成信号。平台回归分别维护 DOM 可见性和原生状态，覆盖两种激活顺序及后台迟到就绪：`--file src/platform/cleanupLifecycle.spec.ts --name 反向乱序` 定位 DOM 可见先到但原生仍后台的两个分支，两路确认前均为零次，原生激活后恰好一次，重复事件不重试。整文件还覆盖原生激活先到、冷启动读到后台、迟到初态不得覆盖后来前台/后台事件、读取/订阅失败、DOM 隐藏通知迟到、取消期间再退后台及重复事件；两路均可执行且账本就绪才能启动。新增 `debug run --session "$IOS_DEBUG_SESSION" --case NativeTests/NativeSqliteTests/testOfflineCleanupForegroundState` 只读原生初态并对照 UIKit 当前状态，验证桥方法和正常冷启动；事件排列由上述平台回归证明，不以只读探针冒充全部生命周期实操。完整原生与 CI 发现该独立测试并保留完成信号。最终状态落盘失败不能吞掉已提交删除的刷新；提示须区分零提交、部分完成、取消和状态写失败，不宣称全部原数据保留。本轮不重试删除，只尽力补写一次失败状态；再次失败保留批次断点及两次原因，后续前台重检。只改变调度、收尾与既有提示数据时，以事件回归和原生单场景为最低充分范围，未改页面的历史触摸证据继续按范围沿用，不重复完整验收。

原生通知与草稿窗口分别验证：`LedgerLifecycleCoordinator` 对 App/Scene 同态通知去重，每次真实前后台迁移都通知 JS；旧窗口尚未释放或申请窗口失败均不得抑制后台通知。后台通知附带递增 generation，草稿完成回执携带同一代次；仅当前代次完成可释放复用窗口，旧完成、旧到期回调及句柄复用不能关闭新窗口，同态通知也不能重新申请已结束/到期窗口。`debug check --check app-tests --file src/platform/draftLifecycle.spec.ts` 通过真实 useLedgerDraft 的支出/收入参数化慢写、双次失败与快速两轮后台入口，验证在途合并、最新输入保持、重复/旧代次和遗留防抖不产生第三次写入，下一真实轮次才可恢复。按影响选择原 `src/composables/useLedgerDraft.spec.ts` 的 21 项调度回归及清理事件回归；不修改草稿已有有界续写策略。原生局部入口为 `debug run --session "$IOS_DEBUG_SESSION" --case NativeTests/NativeSqliteTests/testNativeLifecycleDraftWindow`：在独立模拟器运行生产协调器，使用私有 NotificationCenter 和可控窗口确定复现快切/慢写，核对 App/Scene 去重、两次后台通知、窗口复用、旧回执/到期回调拒绝、无预算仍通知和停止后的回收，并通过实际桥验证无关代次完成的幂等忽略。这是原生受控技术场景，不冒充实际系统到期时长或完整页面触摸；完整原生和 CI 自动发现同一方法并保留完成信号，不另重复运行整套验收。

调整/回收站页面使用 `--scenario lifecycle-cycle`（键盘前置及 test26–30），覆盖退款保存、累计/实付保护、来源冻结/恢复、明确连同删除的取消/确认及启动到期清理；需要定位时使用单用例，test27/test28 各补 test26，test29 补 test26/28，`cleanup-relaunch` 独立验证 test30。复用原明细、调整表单、回收站与危险确认，不增加测试业务入口；夹具只准备有效来源和到期/未到期合成样本，禁止预写被验收的调整、冻结和永久删除结果。结束后只读 SQLite 回验原额/收入、有效调整与状态/版本、关联删除、到期范围、完整性及外键。动态合并文案可按截图包含文本定位，金额仍由实际库核验；表单关闭须核对该表单控件消失，不能误匹配仍保留的同名上下文按钮。CI 原生入口包含相同探针，完整 touch 在草稿/偏好/模板组后追加同一生命周期夹具/用例/回读，首次字典阶段排除这些生命周期用例；局部已通过的步骤不因其他步骤定位失败而反复全跑；明细查询按其独立场景及受影响范围选择。

### 明细查询与搜索

明细查询变更先选 `debug check --check app-tests --file src/data/entries/ledgerQuery.spec.ts`：Node/原生共用 ledgerQueryScenarios，覆盖多字段筛选、中文/Unicode 规范化、历史快照、字面百分号/下划线/反斜线/引号、按 Unicode 码点计数的 200 字符常驻搜索/收入精确名称及路由往返（中文、补充平面字符及 201 字符拒绝）、编辑后检索键更新、同时间跨日排序、20/20/5 分页、增删恢复、错误/跨数据集游标及实际查询索引。v6→v7 通过 205 行跨批回填、故障整体回滚、金额/版本/偏好保持、数据步骤摘要篡改和旧版拒绝新结构验证兼容；旧迁移不改写。搜索输入与取消先选 `debug check --check app-tests --file src/components/GlobalLedgerSearch.spec.ts`：真实 LedgerView + CachedPageView + memory router 验证清除全部条件、外部替换及 KeepAlive 离页取消，返回后正常查询；组件事件验证中文/补充平面字符 200 码点的输入、粘贴、选区替换、201 拒绝、IME 最终提交、同值上下文与正常回显、停用后迟到输入及显式 Enter/清空。IME 防抖时序可单选 `--name 'IME|KeepAlive 无活动'`：在合法输入后的 100ms 开始预编辑，分别取消至原值或提交第 201 码点，预编辑期间不发查询，结束后合法值只提交一次；对照已等待 300ms 完成提交的值，两种结束均不得重查。连续取消、成功提交与后续输入只取最新值；组合期间执行清除全部筛选、清空搜索、外部不同值/同值/无关键词条件替换和真实 KeepAlive 离页，迟到结束/最终 input 不得复活旧查询，后续正常输入仍可用。无活动状态注入的 KeepAlive 也须取消组合续发意图。DOM 点击触发导航时应等待 router.afterEach（含重复导航）再记录基线，不以固定 nextTick 次数冒充导航完成。JSDOM 事件回归不替代下述 WKWebView 实际键盘/剪贴板。请求竞态选 `src/composables/useIncrementalLedgerQuery.spec.ts`，位置恢复选 `src/composables/ledgerNavigationMemory.spec.ts`，路由兼容选 `src/domain/ledgerQuery.spec.ts`。按影响回归收支和生命周期服务；不为查询改动重复草稿、字典页面或完整验收。原生单入口 `debug run --session "$IOS_DEBUG_SESSION" --case NativeTests/NativeSqliteTests/testOfflineLedgerQuery` 执行同一 3 组共享场景。

游标恢复与累计快照先选 `debug check --check app-tests --file src/composables/useIncrementalLedgerQuery.spec.ts --name '跨午夜|游标|空分页'`，覆盖失效游标只自动重建一次、按已加载深度从首批读取并替换整份快照、成功后只用新游标；部分读取失败不发布半份结果，后续“重试”或“加载更多”仍从首批恢复，多页刷新自身再次跨午夜停止自动续发并保留可重试错误。普通条件错误、取消和过时响应不得触发当前条件重建。作用域销毁须先标记实例永久失活并撤销外层代次，再取消内层请求；恢复前、结果发布和各读取入口均检查存活/代次，增量与恢复的每页读取返回后检查取消信号。销毁回归单选 `debug check --check app-tests --file src/composables/useIncrementalLedgerQuery.spec.ts --name 销毁`：必须命中错误已发布但恢复尚未启动的时间窗；对照提前取消后迟到成功/游标错误、恢复第 1/2 页途中取消，以及销毁后 replace/more/refresh/retry。断言信号已中止、无新增读取或下一页、旧快照不变且加载锁释放；取消回调重入也不能重新启动读取。定位通过后运行该文件，原页面接入只选 `src/components/GlobalLedgerSearch.spec.ts --name '真实明细|真实 KeepAlive'`，核对活跃实例的失败重试与缓存返回保持可用，不重复无关页面或完整验收。请求成功快照与累计列表一致，空分页后的刷新失败保留原列表；仅成功读到真实空结果才切空态。SQL 日期边界单选 `src/data/entries/ledgerQuery.spec.ts --name 上海跨午夜`，验证上海 23:59:59→00:00:01 的 TODAY/THIS_MONTH 旧游标拒绝和新首批读取；原页面 DOM 接入选 `src/components/GlobalLedgerSearch.spec.ts --name 真实明细`，验证列表不被误隐藏、原重试按钮可用且不重发旧游标。定位通过后只跑受影响测试文件和类型/随包构建、源资源门禁；未改页面呈现或原生桥时沿用匹配的原生页面证据，不重复完整验收，不把 DOM 故障注入记为原生实操。

明细原页面局部场景为 `--scenario query-cycle`（键盘前置及 test31–33）；定位时分别选择 `test31LedgerPagingSearch`、`test32LedgerFilterReset` 或 `test33LedgerEditReturn`，均仅带键盘前置，不携带其他业务验收。专用 t9 夹具准备 24 笔合成记录（今天 23 笔，另一天 1 笔），有长名称及可选历史渠道，不预写编辑结果。先核对首批 20 和加载更多后的 23，再搜索长名称；底部导航使用现有可访问名称“收支明细”定位，不能仅依赖显示短文案“明细”；筛选抽屉组合日期/收入/资金渠道并核对空态与清除基线；编辑底部收入备注后保留加载深度，普通导航返回仍能查看原对象及已提交备注。脚本在停止 App 后只读核对全部 t9 记录金额、版本及唯一预期备注变更、检索键、完整性和外键，拒绝未编辑或额外改写。首次字典完整段排除 test31–35，后续单独准备/执行/回读明细组；CI 调用同一入口并保留日志。失败立即缩至目标用例，修复后仅补受影响部分，不重复已过场景。明细路由/位置回归与报表跨页下钻是不同证明范围，后者须执行下述报表下钻/返回场景，分别记录实际证据。

局部键盘前置 test00DebugKeyboardReady 仅在原明细搜索建立完整原生键盘，确认原输入为空并通过“完成”收起后返回“记一笔”；不输入、退格或提交搜索，不绕行字典新增；各业务用例自行导航，不依赖前置留下的页面。搜索输入边界只跑 `--scenario query-input`（键盘前置及 test34/35），失败立即缩至 `test34LedgerUnicodeInput` 或 `test35LedgerUnicodePaste`，不携带 test31–33。Release WKWebView 分别以原生键盘输入 200 个补充平面码点、输入第 201 个字符，及系统剪贴板/编辑菜单粘贴 200 个混合码点、拒绝 201 码点粘贴；核对完整输入值和超限后原值。与 query-cycle 共用 t9 夹具及只读回验，输入用例不允许任何账目修改。首次运行复用本轮独立模拟器；真实键盘/粘贴缺口通过后不重复 query-cycle 或完整 touch。脚本局部回归使用 Node 24 的 `node --test --test-name-pattern T9 scripts/tests/ios-debug.test.mjs` 验证单用例/场景选择、完整入口隔离与只读夹具；`debug check --check script-tests` 不支持文件/名称筛选，仅确需该完整脚本检查证据时使用。CI 的 App 测试自动发现该组件回归，完整 touch 的明细专段明确包含 test34/35。 仅修改组合事件调度且普通输入/粘贴、页面结构及原生桥未变化时，以上述 DOM/真实路由时序回归、类型/随包构建和资源门禁验证，沿用范围匹配的普通 WKWebView 键盘/粘贴证据；DOM 时序证据不冒充原生输入法实操；确需原生定位时仅补对应单场景，不重复无关完整验收。

### 导出、完整备份与清空

数据管理先选 `src/data/management/dataManagement.spec.ts`：真实 Node SQLite 核验 39 列 CSV、公式/转义/精确量价、分批一致性、完整清单、旧备份升级、不重铺 seed、数据集切换与摘要慢任务排空；关闭/重开失败后保留句柄及所有权，每次请求有界恢复，后续普通读取和维护重试均可成功，显式 open 后不重复建连接。CSV 使用实际生产 SQL 的 EXPLAIN QUERY PLAN 和 SQLite VM 指令计数，检查索引范围、每批最多 200 个键/正文、已耗尽流不重复读取，以及混合类型同时间分页无遗漏或重复；1000→2000 条扫描指令增长须小于 2.5 倍，不能只用输出行数替代扫描量断言。分页与扫描量夹具复用一笔真实保存的完整行，在单个事务内复制；401 条同时间数据仍核对全部 ID 的稳定顺序、无遗漏/重复、导出期间写入隔离及按块调用，不串行执行 401 次无关保存，也不延长原 5 秒用例预算。受控 v8→v9 验证索引迁移失败回滚、重试及用户配置/数据集保留。可用同一入口的 `--name 'CSV 实际'`、`--name '关闭|重开'` 缩至相应用例。文件替身只证明协调，不证明 iOS 加密或系统文件交互。导出任务、严格草稿、前台资格及缓存切换分别消费 exports、useLedgerDraft、backupLifecycle、bootstrap 的定向回归。核心数据库/写入服务变化再扩大到受影响的数据库和业务测试。

原生单用例 `NativeTests/NativeSqliteTests/testDataFileSecurityAndSwitchRecovery` 验证实际认证加密、多帧/错误密码/篡改/截断/恶意参数/空间不足/路径拒绝、切换提交点及清理中断恢复、7 份轮换、原子退役后递归删除中断续作、旧残缺副本隔离及健康主库就绪、清空隔离区和外部副本保留；故障由测试内依赖注入触发，不为生产 App 添加开关。`testOfflineDataManagement` 通过真实 SQLite 与同一服务验证 CSV、原生备份往返、两类草稿/偏好/对象数量、新数据集、每日有无变更/同日及跨日水位和受控 v5 备份恢复及 v8→v9 普通升级，共 10 组检查。两者只操作本轮随机库，不能清空正式探针宿主或其他会话数据；模拟器不证明实体文件保护、最终 Release 容量或签名。

页面专项 `--scenario data-cycle` 执行 test44–50（含分别计时的 test45DataBackupCancel/Save）：原设置导出 CSV、原生文件取消后重存加密备份、错误密码拒绝、原表单增加备份后差异、预览取消与确认恢复、清空取消/确认/重启、再从外部副本恢复。原生面板默认本机 Documents，保存以文件名控件、选择以本机文件提供器就绪为判据（各最多 20 秒），不假定首个导航栏或重启后的历史位置；这段准备仍计入原 60 秒单例上限，不另启动系统“文件”App。输入类场景再复用独立 test00DebugKeyboardReady，不将冷键盘准备挤入文件用例；创建后取消与重新保存分两项继续同一预览能力，不重做加密。`data-backup` 仅创建/取消/保存；`data-restore` 组合备份/拒绝/预览/确认；`data-clear` 组合备份/清空/外部恢复；`data-restore-clear` 只补备份、预览取消/恢复、清空和外部恢复，适用于 CSV/错误密码已有有效局部证据后的剩余链路。单选确认恢复必须携带备份及预览前置，单选清空后恢复必须携带备份/清空前置，选择器列出实际执行项；沿用单例 60 秒，不以参数顺序替代 XCTest 方法名顺序。通过原生键盘、原生文件面板及危险对话框操作，不注入 JS/不直接写恢复终态。合法恢复/清空会更换 datasetId：准备夹具后、启动测试前，先持久登记受管数据操作意图，绑定会话、设备、包、基线、来源数据集、夹具路径/摘要和实际选定用例。正常结束停止 App 后，完整回读匹配本会话来源的恢复或清空终态才登记换库回执；取消或整轮超时不追加越过预算的清理命令，而保留意图。下一次复用在安装、沙盒迁移和夹具重置前，先按原意图独立核验实际账本及真实外部副本；来源未变可安全解除意图，已换库仅接受获选用例允许的完整终态，先持久化回执再消费意图。回执写入后中断可幂等续作；意图/夹具/租约缺失、身份不符、额外数据或未知中间态均拒绝，不卸载或冷重置绕过。下轮迁移/重置仍核验来源和目标数据集及库摘要，登记后被改写的终态仍拒绝，重置完成才删除回执。失败锁不随意图或回执恢复清除，构建/安装/测试和整轮时间预算保持不变。专用夹具只准备合成来源、模板、草稿、偏好和回收站；本轮受管容器的 Documents 保存真实外部文件，停止 App 后核验 BOM/封装魔数、对象及精确值、关联/外键、新旧 datasetId、差异删除、清空后的空账本/内部快照范围，以及外部副本仍可恢复。换库中断回归分两层：ios-cache.test.mjs 用真实 SQLite、夹具摘要和文件回读验证终态/身份/迁移及回执落盘中断；ios-verification.test.mjs 的 T12 受控 CLI 在换库提交就绪信号后发送 SIGTERM，或仅推进单调整轮时钟，验证旧轮不再调用 settle-data、下一轮 resume-data 先于 restore/arm-data。后者使用工具替身，不编译或启动模拟器；仅因 CLI 原生入口要求 macOS 在 Linux 登记精确平台跳过，macOS 脚本套件必须执行。缺少真实保存文件即失败；准备拒绝重复覆盖夹具。文件位置与设备是否联网无关，日常只选本机位置，不将测试副本写入个人 iCloud。

清空终态使用同一安装正式初始化后的空账本参照，逐项比对默认字典全部字段和偏好的完整键值，不能只数 8 条字典。局部准备从受管空基线捕获参照，登记意图时还须与已校验的基线副本一致；完整触摸在任何业务夹具前通过 `capture-data-defaults` 保存参照，后续准备沿用，拒绝重复覆盖及来源数据集不符，不从已修改的偏好猜默认值，也不在 Python 复制 seed。恢复回读读取全部草稿，要求全部归属当前 datasetId、类型集合与来源一致，再核对字段。页面回读与 settle-data/resume-data 共用同一检查器；拒绝时不登记或覆盖换库回执、不消费意图、不改数据库、基线、外部文件和安装登记，保留失败锁。定向回归覆盖残留字典修改、额外偏好、跨数据集草稿，以及无回执/已有回执两种状态和异常修正后的正常续作；默认参照篡改、完整流程前置捕获及 CI 工具分流同属 T12 脚本回归，由现有 scripts/scripts-macos 自动发现，不新增远端触发条件。

统一登记 `ui-data-management` 与上述同一场景；原生源码、共享设置/弹层及数据管理入口变化选中相应专项，不自动触发远端。最终完整 touch 在多维报表后单独准备/执行/回读数据管理组，最初字典段排除 test44–50；报告必须包含 `touch-data` 和回读阶段。先用 Node 24 的 `node --test --test-name-pattern T12 scripts/tests/ios-debug.test.mjs scripts/tests/ios-cache.test.mjs scripts/tests/ios-verification.test.mjs scripts/tests/ios-ci.test.mjs` 检查选择依赖、夹具隔离、取消/超时后换库续作及缺失阶段拒绝，再按问题选择一个页面用例；初始化或系统面板定位失败不重复完整触摸、不重建模拟器。

### 内部快照与启动失败恢复

内部快照及故障文件保全见[恢复架构](../architecture/architecture-decisions.md#内部快照与启动失败恢复)，升级兼容与冻结规则见[已交付数据兼容](../architecture/architecture-decisions.md#已交付数据兼容)，用户入口与出包操作见[README](../../README.md#版本与候选出包)。数据层局部入口沿用 `src/data/management/dataManagement.spec.ts` / `src/data/ledgerDatabase.spec.ts`，检查旧版快照在副本中校验、空库拒绝、数据集 remap、关闭失败、取消回执迟到后的标记释放、重试、已初始化空库拒绝和原数据保护；`src/components/DataManagementActions.spec.ts` 覆盖正常/启动失败共用面板、确认前不替换、密码清除、取消/失败结果记录及销毁期间迟到能力清理；恢复失败后关闭失效确认，迟到点击不覆盖失败终态，重新选择校验后可成功恢复。版本/冻结和归档回归由 `scripts/tests/ios-release.test.mjs` 自动发现，版本漂移、旧算法变更、双门禁缺失/失败/取消/跳过及制品篡改必须拒绝。双门禁覆盖真实 CheckRun 与 StatusContext 混合输入，重复、未知和未完成状态均拒绝；归档生成/验证共用实际文件集合，绑定大小、权限、逐文件及 App 整体摘要，额外文件、缺失、链接和伪造清单不能通过。出包脚本不自行填写人工验收，也不能刷新旧证据。

原生文件专项单选 `NativeTests/NativeSqliteTests/testLedgerRecoveryFiles`，核对只读列表、来源 manifest 不改写、选择钉住、热日志保全、缺失主库、原子提交前后中断续作、空间/路径拒绝、单组保全保护及清空时保全副本一并删除；原 `testDataFileSecurityAndSwitchRecovery` 保留加密和健康换库/轮换回归。两种新增页面各自只选 `DictionaryUITests/DictionaryTouchTests/test54InternalSnapshotRecovery`、`test55StartupSnapshotRecovery`，不携带键盘或外部文件选择前置。前者从原“我的 → 最近数据管理结果 → 恢复内部快照”进入；后者在本轮明确归属的已停止 App 内注入损坏主库，核对“账本暂不可用 → 恢复账本”。两者选择指定历史快照，查看 3 笔账目/1 笔调整/2 份草稿，先取消确认再恢复，回到原导航并核对“备份已恢复”。保留截图检查原设置行、抽屉、确认层及触摸目标。

恢复专项的按变更规则覆盖共享抽屉/确认层/状态、键盘与弹层控制、样式及自身 Swift 测试入口；Swift 局部差异仍只选择受影响用例，可信基线无法解析新增用例时保守保留。

新增页面复用既有 data-64 / data-65 夹具与换库意图协议：从受管空基线准备合成业务和完整来源副本，源 manifest 的字节与摘要写入执行前夹具；data-65 只在 `arm-data` 成功后向已核验沙盒注入故障，不改变原报告。回读须显示新数据集、完整对象/偏好/双草稿保持，来源 DB 与 manifest 摘要不变；启动恢复还检查原始故障字节实际留在 RecoveryRescue。未换库、错误归属、对象差异、来源漂移或保全缺失拒绝登记终态，不消费意图；已有失败锁和基线规则继续生效。完整 touch 单独执行两组恢复及各自真实回读，普通 PR 只在本地按变更命中，不启动远端模拟器。

出包局部入口为 `node --test scripts/tests/ios-release.test.mjs`，由常规工具套件自动发现。机制依据见[版本准备与占号](../architecture/architecture-decisions.md#版本准备与占号)，操作见[出包入口](../../README.md#版本与候选出包)。检查按结果判定：

- 版本准备：隔离验证修复/功能更新、同轮与下一轮、普通构建、合法旧配置、非法输入、部分同步中断和并发；消费方一致，合法重试不跳号。
- 占号保护：同时覆盖候选和正式归档、跨分支冲突及合法历史；冲突必须在写入前拒绝，配置与旧制品字节保持，不能由某个合法目录掩盖另一个冲突。
- 候选与归档：干净源码和真实签名校验有效，正式 promote 核对生产内容、人工反馈与 PR 双门禁，归档同一包且不可覆盖；失败、取消、未完成、过期或错误授权均不得发布成功。App 与实际 IPA 分别核验，合成工具回归不证明真实出包、安装或业务通过。

版本准备若改变生产配置，按[设备选择](#离线-app-设备选择)验收该候选；脚本或规范改动不因此触发手机操作。付费签名、有数据覆盖升级、独立新装及未执行的性能专项保持真实未验证状态，是否阻断按本次约定范围判断；历史版本通过不自动转移到新版本。

### 总览与时间报表

总览/时间统计变更先跑 `debug check --check app-tests --file src/data/reports/reportQuery.spec.ts`：Node 与原生共用 reportScenarios，冻结旧 ReportHttpIntegrationTest 的 250/100/30/70/180 以及比较额 30/130、变化率 500.00/38.46；验证五种粒度、补零/累计、相同已过天数、闰日/上海午夜/跨年、400/401 桶、超单笔上限/文本大数、受控真实 SQLite 溢出、零基期/覆盖缺口/损坏元信息/未来原因、冻结/撤销/删除恢复、同一次队列读隔离并发写入及 v6→v7 后统计兼容。月份/季度/年份使用日历边界，UTC 民用日期的日数差不受设备时区影响；history_start 只消费既有可信元信息，不由最早账目反推完整历史。旧 Web/PG 保持停止，以冻结的同口径输入/预期对照，不为验收启动旧日常库。

报表请求快照与真实路由分别选 `src/composables/useReportData.spec.ts`、`src/domain/reportQuery.spec.ts` 和 `src/views/ReportView.spec.ts`，覆盖晚响应、失败旧快照/禁止下钻/原重试、释放取消、200 码点往返、清除/替换/离页防抖、净支出时间下钻与范围/粒度/指标/搜索/位置返回、用户新滚动保护和账目变更刷新。总览快照连同实际 startDate/endDate 原子发布，下钻固定为该 CUSTOM 范围，返回报表保留原日期条件，相对范围按返回时日期重新读取；跨午夜、周/月/年切换不能用点击时的新日期替换已展示合计的范围。SQL 回归在读取排队期间推进时钟，核对边界与组成明细；DOM 经原总览指标进入明细并返回。五粒度均在三处金额仍相同的情况下挂起响应，再分别成功或拒绝/重试，核对旧时段保留、刷新/失败控件禁用及新时段成功发布，迟到快照也不能覆盖其日期边界。共享过滤提取后局部回归 `src/data/entries/ledgerQuery.spec.ts`，仅在共享查询影响需要时扩大明细回归，不因报表接入重复全部明细验收。原生单入口为 `debug run --session "$IOS_DEBUG_SESSION" --case NativeTests/NativeSqliteTests/testOfflineCoreReports`，执行同一五组 SQL/日历/精度/生命周期/升级场景，包含随机数据库和保护快照回收；不是容量性能验收。

总览/时间报表页面入口为 `--scenario report-cycle`（启动准备、总览、时间报表准备、两组时间粒度、编辑返回及比较，编辑仍携带原输入前置），也可单选 test36ReportOverview、test37ReportTimeGrains、test38ReportDrillReturn、test39ReportComparison、test37ReportTimeGrainsQuarterYear。只读总览/粒度/比较不携带明细搜索键盘前置；编辑及其他输入类场景的前置保持。单选总览显式带启动准备，避免冷启动和日期操作挤占同一项预算；单选任一粒度组、编辑或比较会显式带上 test00PrepareReportApp 和 test36ReportTimePreparation：前者优先等待原底栏“收支报表”链接后点按，冷 AX 时才使用既有“报表”文字截图后备，并强制核对真实维度控件存在且 enabled，不依赖可能被既有提示遮挡的页首标题；后者在原页面完成固定日期/渠道筛选、时间趋势和结余指标选择；后续用例复用已应用的同一绝对范围，避免重复操作日期控件，编辑再选净支出，比较再打开原弹窗，均须真实通过且保持同一次安装/会话。XCTest 采用方法名词典序，总览 test36ReportOverview 必须先于时间准备 test36ReportTimePreparation，再到 test37 两组粒度，最后才是 test38 编辑和 test39 比较；不以 CLI 参数顺序代替实际顺序。`--scenario report-overview-grains` 仅组合启动、总览、时间准备及两组粒度，共 5 项，用于组合前置或粒度断言变更后的最低充分原生复验，不携带编辑/比较或键盘前置；`report-grains` 适合已不涉及总览前置的独立粒度定位。

复用本轮独立模拟器；[报表触摸夹具](../../app/test-support/reportTouchFixture.json)是 Python 准备、XCUITest 资源与 SQL 回归共用的唯一日期来源：业务时间固定为 2026-11-18T04:00:00.000Z，范围为 2026-11-01 至 2026-11-18。原生测试通过既有“指定日期”和起止日期控件应用 CUSTOM 范围，选择实际输入而非同名标签组；控件已显示夹具指定年月时直接选日，否则通过原生滚轮选择绝对年/月，不按执行日期翻月循环，也不再取 Date() 或“本月”；日、周、月、季、年标签均从同一资源读取，测试资源只进入 UI 测试包。夹具准备 1000.00 收入、15.00 支出和 3.00 退款，以独立 UUID 资金渠道“报表现金”经原筛选抽屉隔离其他阶段样本，不清空其他数据、不预写报表结果或编辑终态。原页面核对总览五项金额，使用 staticTexts 的精确带符号标签 +¥1,000、-¥15、+¥3、-¥12、+¥988；编辑返回核对 -¥13，均不使用通用 Any 文本或 OCR 金额后备，以免正负号导致误拦。逐个切日/周/月/季/年，分别断言范围合计、所选时段当期及累计三处结余均为 988.00；日/周/月为 test37ReportTimeGrains，季/年为 test37ReportTimeGrainsQuarterYear，`report-grains` 只组合上述两项准备与两组粒度断言，分别受原有 60 秒用例预算约束；季/年方法排在 test38 改金额之前，避免组合运行读取已编辑终态；不放宽每项 60 秒预算；当前项检查原生 select 的 value；随后必须等“查看时段”精确匹配共享绝对范围按上海日历裁剪后的桶标签，同时确认时段选择器和该桶下钻按钮均 enabled，才断言三处原生可访问金额。只改选择器值、刷新中的旧金额或失败保留快照均不能放行；不得放宽等待预算或向生产页注入测试标记。净支出时间点下钻看到来源与调整两笔，原编辑表单将实付改为 16.00 后返回应刷新为正净支出 13.00，并保留原趋势上下文；沿用趋势原有正金额展示，不套用总览的流出负号。WebKit 将范围标题与金额合为“范围合计 ¥13”节点，当期和累计分别为“¥13”节点，须同时核对这一条范围节点、两条独立读数以及原时段/可用下钻，不能以任意一处金额匹配放行；对比弹窗明确提示历史不完整。App 停止后只读回验两笔来源账目及调整的金额/状态/版本，test38 未执行时不得出现编辑结果，执行后必须且仅有约定修改，拒绝错误退款或重复准备。本地 CI 原生入口自动发现单场景，完整 touch 明确排除首次字典段的时间报表用例及其准备项，再单独准备/执行/回读时间报表组；脚本选择/夹具先用 `node --test --test-name-pattern T10 scripts/tests/ios-debug.test.mjs` 和 Shell 语法检查；影响同时涉及草稿、生命周期或明细时再扩大到 `'T[789]|T10'`。跨午夜回归在测试进程边界冻结 Python 夹具的准备/回读时钟，并在真实 SQLite 统计中将查询时钟推进至午夜后，覆盖普通日界、月界和年界；必须保持两笔来源及退款的同一业务日期、五种时段标签和三处 988.00。回读须拒绝仅日期漂移但金额/版本不变的反例，原生筛选不得回退为相对范围。排序回归按实际词典序检查局部场景及 CI 完整 touch 的同一前置链，旧准备名称作为拒绝反例；就绪守卫回归拒绝移除时段或 enabled 检查；金额定位回归拒绝改回 Any/OCR、去掉总览符号或跳过精确金额节点调用，也拒绝将趋势净支出改成负号、遗漏范围节点或放宽两条独立读数；启动守卫拒绝跳过真实导航等待或省略维度控件存在、enabled 断言；日期定位回归拒绝选回同名标签及无条件跳过绝对年月选择。原生触摸先选择 Button/Link 及有效 frame，再读取 isHittable，避免冷启动的同名 Any 占位节点使 XCTest 在截图定位后备之前直接失败；报表原生 select 按 Button 和精确 value 定位，不在启动时无条件输出整个 AX 树。失败立即缩至目标用例，不重复已通过项或完整验收；多维报表按本规范的多维专项独立验证，不混入时间粒度结果。模拟器证明随包本地统计与原交互，不声称执行 iPhone 蜂窝飞行模式；最终候选的签名安装与人工业务操作按设备选择规则执行，性能容量默认按模拟器专项判定。

App 保留两条远端工作流：[offline-ios](../../.github/workflows/offline-ios.yml)复用本地执行入口，负责 PR 按变更的常规检查、按需常规请求和定时依赖审计；[local-evidence](../../.github/workflows/local-evidence.yml)使用可信基线核验本地签名回执并发布 `Local evidence result`，不执行 PR 代码。两者均不启动模拟器，触发、范围及完成条件统一见[验证策略](#统一套件按需-ci-与最终验收)，历史运行不代表当前候选通过。旧 Web/服务端流水线已移除，离线 App 的工程、原生、资源及失败锁门禁保留。实际候选的手机签名安装与打开就绪由 AI 检查，业务验收默认接受用户实际反馈，性能容量默认使用模拟器专项；默认开发与交付不要求可选严格真机容量汇总。设备选择统一维护完成判据，模拟器报告不冒充真机实测，common 绿色也不补标手机安装或业务通过。

## 变更维护与验证

### 离线 App

下表适用于 `app/` 及其离线验证工具；具体用例和命令沿用本文对应专项，CI 影响路径、生成清单及证据失效规则统一见[验证策略](#统一套件按需-ci-与最终验收)。新增普通测试由现有入口发现；新增专项或共享能力变更须同步登记真实消费方及分流回归。[退役门禁](../../scripts/tests/ios-retirement.test.mjs)由工具回归自动发现，拒绝旧运行目录、根发布命令和网络契约复活；只检查受控输入，不读取或清理忽略的旧私密资料。

| 变更 | 同步维护 | 验证重点与入口 |
| --- | --- | --- |
| 页面、主题与共享组件 | DESIGN 页面/组件登记、主题 token、路由与真实消费页，保留原布局和交互 | 先组件/页面局部回归；键盘、候选、滚动和原生返回按影响选本地模拟器，设备边界见[页面复测](#离线-app-设备选择) |
| 默认字典、用户偏好与草稿 | seed/默认值版本、原生 SQLite 落点、数据集归属、合法值；升级按版本规则保留用户修改 | 首次初始化、旧版升级、重置、双类型草稿、失败重试及跨重启；沿用[草稿、偏好与模板](#草稿偏好与模板)和原生数据库专项 |
| 日常模板与字典治理 | 稳定 ID、本地唯一键、字段白名单、来源与失效回退，合并及停用后的引用保护 | 同名更新、回填复验、失效字段、移除不删来源及数据集隔离；先业务/SQL 回归，按影响补原生触摸 |
| schema、SQL 与迁移 | 编号迁移、结构与履历摘要、受控旧版夹具；历史迁移保持不变，失败不删库重建 | 真实查询计划及扫描量、升级事务回滚、默认项与用户修改保护；先 Node SQLite，桥接/文件边界再选原生 SQLite 专项 |
| 收支、调整、报表与分页 | 精确十进制、Asia/Shanghai 时间范围、过滤/索引、幂等及过时请求保护 | 按对应业务专项覆盖正常与拒绝、编辑返回、累计和分页；容量变更显式选规模入口，不用小夹具推断真机性能 |
| 前后台任务、导出、备份恢复与清空 | 有界任务/重试、取消边界、文件补偿、快照轮换及换库后的数据集隔离 | 中断续作、重复执行、原数据保护与真实落盘；使用[生命周期](#退款报销与回收站)及[数据管理专项](#导出完整备份与清空)；系统文件面板等按设备选择规则补验 |
| 原生工程、配置与验证工具 | 随包资源、锁依赖、配置加载、缓存输入、阶段预算、归属清理及失败锁 | 按影响选工程检查、未签名 SDK 编译或脚本定向回归；受管启动实现按变更规则选择纯环境专项，不默认完整验收 |

## 页面复测方式与选择

页面复测检查实际运行的界面与操作；类型、lint、单测、契约和构建不能代替页面验收。视口、主题与呈现判据见 [DESIGN](../../DESIGN.md#8-responsive-behavior)。

### 离线 App 设备选择

| 改动或验证目标 | 首选环境与扩大条件 |
| --- | --- |
| 文档、CI/验证脚本、金额/日期计算、SQL 与请求/草稿状态逻辑 | 文档静态检查或对应 Node/Vitest 局部回归，不默认编译 App 或启动设备；原生桥、文件策略或真实触摸存在覆盖缺口时，再补下列对应检查 |
| 原生 SQLite/桥接/文件协调，日常页面、键盘、选择器、滚动、导航与前后台交互 | 复用本轮独立 iPhone 模拟器，选对应 hosted XCTest、XCUITest 单用例/小场景或原生直接操作；冷初始化、覆盖升级与中断恢复保留真实冷路径，不用夹具恢复代替 |
| 性能、容量、数据库兼容、安全及其他技术专项 | 默认使用现有最低充分自动检查和独立模拟器，性能容量沿用[模拟器判据](#ios-交互与容量复核)；模拟器无法证明的实体系统行为如非本次目标，明确未实测，不自动追加真机阻断条件 |
| App 生产代码、原生工程、随包资源和运行依赖变化 | 先完成本地适用检查，构建/安装冻结的 Release 验收候选，用户反馈本次受影响业务通过后才能推送；远端核验签名记录，不连接手机 |
| 真机业务功能及最终手机版本交付 | AI 核验对应候选的签名、安装及打开就绪；用户反馈实际验收范围与结果，AI 如实登记，不重复代做整套业务测试；正式归档采用已验收的同一包 |
| 仅真机复现的故障、明确要求的系统授权/文件保护或硬件行为专项 | 先说明模拟器缺口和具体操作，再按该任务范围验证；业务操作默认仍由用户执行，不因共享组件变化或一般性能需求扩大真机范围 |

支持声明为仅 iPhone、最低 iOS 27.0，不支持 iPad、Mac 或 visionOS；工程没有将可安装机型限定为 iPhone 14 Pro Max，也没有对所有满足系统要求的机型逐一实测。当前日常模拟器基准为 iPhone 14 Pro Max / iOS 27.0，人工真机业务基准为用户的 iPhone 14 Pro Max / iOS 27.2.1；变更系统或设备时记录实际范围，不自动扩展成全机型兼容结论。

App 生产内容变化后，推送与合并须同时满足适用自动检查和当前候选的人工真机验收；本地提交可保存待验工作。触发范围包括生产源码与类型契约、原生工程、随包资源及运行依赖。纯测试、未随包加载的说明文档、独立测试 scheme、开发工具及仅开发依赖变化豁免；随包资源不能仅凭测试文件名或 Markdown 后缀豁免。

新增、删除、混合及跨目录改名按实际生产输入判断；解析失败拒绝放行，无法证明仅影响测试的共享工程或无法排除的资源加载保守要求验收。本地与可信远端共用同一分类器，不能由 PR 自称豁免。Git 输入、资源引用与解析机制见[生产输入分类](../architecture/architecture-decisions.md#生产输入分类与人工验收分流)。分流回归为 [ios-manual-acceptance.test.mjs](../../scripts/tests/ios-manual-acceptance.test.mjs)，本地/远端接线由 [ios-ci.test.mjs](../../scripts/tests/ios-ci.test.mjs) 覆盖；普通工具套件自动发现，不启动设备。

人工记录绑定生产输入、候选源码、安装包摘要、版本/build、设备摘要、机型/系统、实际安装时间、验收时间及范围。AI 仅在收到用户明确反馈后登记；反馈原文留在本地，远端只接收摘要及签名元数据。安装前持久化机器待验状态，安装成功仍等待人工反馈；失败或中断不能退回旧通过，登记落盘未完成保留写锁屏障。缺失、失败、待验、取消、错候选和非法签名都拒绝。只改测试/文档/工具时可为当前 head/base 重新签发交付绑定，原人工记录不改写；生产输入变化必须重新验收。可信工作流重新计算 PR 输入并核对原候选源码归属，不接受 PR 自称“无需验收”。

候选、安装、登记和正式归档的命令顺序见 [README](../../README.md#版本与候选出包)。`Local evidence result` 同时核验本地专项及必要的人工结论，`CI common result` 保持远端常规检查。用户反馈通过即认可所述范围，无需用户另生成自动化报告；安装启动成功不等于业务通过，人工通过也不能覆盖自动检查失败。远端只能核验受信签名者对实际人工反馈的登记，不能独立证明人在手机上执行了操作。`ios-manual-acceptance.test.mjs` 与 ios-ci.test.mjs 的真实 hook/远端 CLI 回归覆盖分流、复用、漏验和拒绝路径，均由常规工具套件自动发现。

现有 NativeTests 与 DictionaryUITests 入口只接受受管模拟器，不能把真机 UUID 填入模拟器测试命令。`final` 输出工程与模拟器完整候选结论，不自动连接手机。默认交付无需运行可选的 `install-gate` 严格真机容量汇总，也不需要补其旧真机性能材料；该入口、历史报告和真实未测项保留原义。归档的未验证清单只是当时实测范围，不等于当前交付必需清单；后续人工验收引用该候选，不修改其原始报告或失败锁。

### 方式选择

页面业务与键盘/选择器优先使用已有 XCUITest 单用例或小场景，原生数据库/桥接使用 hosted XCTest；两者均在受管独立模拟器运行。桌面直接操作模拟器用于实际呈现、触摸与自动化未覆盖的观察；不以截图或坐标点击成功代替业务终态。必要时使用原生可访问性控件或实际触摸，不能向生产页面注入测试结果。

### 执行与证据

核对本次源码、构建、设备 UUID/runtime、数据集和实际用例。准备夹具不等于执行业务；保存核对持久化与重复提交，页面返回核对上下文及过时结果保护。失败缩至对应单例或阶段，保留原报告、截图和失败锁；没有新证据不重复完整验收。模拟器结果按其实际范围判定，不表述为真机文件保护、VoiceOver、手机性能或真实签名安装通过。

### 模拟器连接与复测

创建、复用、暂停和关闭只沿[原生局部调试](#原生局部调试与完整验收)的显式会话入口，不接管用户其他设备；本轮设备及缓存保留规则由该节维护。直接操作时保持 Mac 解锁，确认目标窗口与 UUID；需要完整软键盘时关闭模拟器硬件键盘连接，再实际点按输入框确认完整键盘出现。中文组合输入不能以英文结果代替。

### 真机连接与自动化

当前设备范围及完成判据由[设备选择](#离线-app-设备选择)维护；实际系统升级记录新的版本范围，历史结果保留原范围，不改写容量报告复用。若另行执行严格 device 容量报告，先同步其设备/系统校验器。签名安装和打开就绪由 AI 检查，后续业务由用户验收；只接收实际反馈，不从等待时间推定通过。

仅在[设备选择](#离线-app-设备选择)命中必要真机任务或安装交付候选时使用。由用户在 Xcode 选择自己的 Team，完成设备解锁、开发者模式、信任及签名所需系统授权；不在聊天或命令中输入账号密码。AI 记录候选版本/build 或制品摘要、实际设备/系统、签名及安装结果，确认 App 可以正常打开到可用页面后交给用户。用户可在对话反馈验收范围、通过或问题；版本不明确时先核对，未测范围不补标通过。日常 NativeTests/DictionaryUITests 的模拟器隔离守卫继续保留，编译不算安装通过。

签名入口使用真实 `codesign --extract-certificates=<prefix>` 读取公有证书；提取失败保留有界工具诊断，不产出成功回执，临时授权文件仍回收。`scripts/tests/ios-signing.test.mjs` 的命令替身必须拒绝分离前缀；真实签名候选另经该 CLI 核验，合成授权不证明真实签名。

#### 真机操作收尾

安装、启动就绪核验、界面查看、排障及其他真机操作结束后，AI 必须关闭本轮目标真机的 Device Hub 预览；交给用户业务验收前也须完成，避免屏幕共享连接持续保留。业务验收仍由用户在手机上完成。安装命令负责安装与启动，预览收尾由操作者实际执行并核对，不是脚本自动关闭能力。

1. 目标真机正在预览时，选择其窗口“更多操作（…）→ Stop Screen Sharing”。只处理本轮目标真机，保留其他任务的设备和模拟器状态；预览原本已关闭时直接保持关闭。
2. 确认目标窗口恢复为 `View Screen` 或等效的未共享状态，再报告预览已关闭。手机上的 App、数据和设备配对保留，用户继续在手机上操作。
3. 失败或可控中断也执行同样收尾；若因工具不可用、Mac 锁定等原因无法关闭或确认，应明确报告预览收尾未完成及原因，不将安装或启动成功当作关闭证明。

### 焦点与动效

页面、抽屉和确认层的打开、关闭、取消及失败应恢复正确焦点；快速反向开关、键盘遮挡、减少动态效果及草稿/滚动保持按真实影响验证，不能仅凭静态 CSS 推断帧率或触摸可达。

## 环境与服务保护

App 开发与验证不启动 Java、PG、Docker 或旧 Web 服务。只操作当前仓库、本轮归属设备、合成账本及子进程，不终止已有服务或其他任务。`.local/web/` 与 server/.local/web 的旧数据库、凭据、备份和发布证据仍保留，App 不加载、不清空它们；真实 App 数据同样不得被测试夹具替换。对外部服务或真实设备的操作须有对应授权。
