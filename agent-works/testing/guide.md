# 开发验证规范

从改动类型选择检查，再按提交、安装或交付目标补齐必要步骤。命令默认在仓库根目录执行

- **专项**指针对某项能力的一组检查，例如原生数据库或页面触摸
- **原件**包括执行时留下的计划、日志、报告及回读结果。**封存**记录这些材料与实际输入的对应关系，用于核对来源和完整性
- **门禁**是推送、合并或归档前必须满足的条件。某次执行失败后，相关旧成功不能继续证明通过，恢复资格见[失败处理](#失败处理与复验资格)

参考：[项目与工具链入口](../../README.md#离线-ios-app-开发入口) · [CI 与验证工具机制](../architecture/ci-verification.md) · [环境及私密配置](../architecture/environment-configuration.md) · [系统与数据契约](../architecture/architecture-decisions.md) · [发布机制](../architecture/release-architecture.md)

页面改动同时读取 [DESIGN 响应式契约](../../DESIGN.md#8-响应式行为)

先按改动选检查，再按当前动作补要求。使用设备前看[设备选择](#离线-app-设备选择)，生成或借用本地材料前看[产物保留](#本地产物保留与自动清理)

| 任务 | 查阅顺序 |
| --- | --- |
| 定位与复验 | [工程入口](#工程检查) → [局部调试](#原生局部调试与完整验收) → [业务专项](#业务专项验证)或[交互与容量](#ios-交互与容量复核) |
| 已有失败或原件 | [复验资格](#失败处理与复验资格) → [补验材料](#结果复用与补验材料) → [结果汇总](#结果汇总与发布消费) |
| 推送与交付 | [提交与推送](#本地提交推送和合并) → [发布范围](#发布范围选择) → [归档条件](#结果汇总与发布消费) |

## 验证选择与完成条件

按下表选择本项目入口，维护项见[变更维护与验证](#变更维护与验证)。工程、页面、签名安装和人工业务验收分别判断

| 改动或目的 | 首选检查 | 需要扩大时 |
| --- | --- | --- |
| 金额、日期、SQL、迁移及业务状态 | 对应领域/真实 Node SQLite 测试 | 原生桥、事务/文件生命周期再选原生 SQLite；不因 SQL 改动默认运行触摸套件 |
| Vue 请求、搜索、草稿、偏好及取消 | 对应组件、store/composable 的 Vitest | 键盘、选择器、滚动或触摸命中变化再选 UI 单例 |
| Swift、桥接、文件与外壳 | 对应 hosted XCTest | 原生呈现/实际触摸再选 XCUITest；升级中断使用成对场景 |
| 验证脚本、选测、缓存及报告协议 | 对应 scripts/tests/ios-*.test.mjs 的定向回归 | 实际构建、安装、驱动或生命周期行为改变才补相关受管模拟器场景 |
| 页面、样式与响应式 | 契约/组件检查及受影响状态的实际页面观察 | 按[设备选择](#离线-app-设备选择)区分视口初筛与完整矩阵 |
| 纯文档 | 事实/有效要求审查、documents 引用/锚点及指南契约检查 | [DESIGN](../../DESIGN.md) 另选 `design-contract`；随包或被代码加载的 Markdown 保留 App 检查，不按后缀豁免 |
| 发布候选 | 按[发布范围选择](#发布范围选择)确定本地检查，另核对人工验收和双门禁 | 真机量化保持可选 |

本地与远端共用登记、规划及结果校验。远端仅运行常规和可信元数据核验，不启动模拟器；平台受阻时本地独立工作可继续，合并及交付仍须取得实际门禁成功

| 当前动作 | 增加的要求 |
| --- | --- |
| 开发定位 | 改动对应的最低层测试，失败即回到单例/单场景；不因定位启动完整验收 |
| 提交与 PR | 按[提交、推送和合并](#本地提交推送和合并)执行轻检查、深核与推送快验；远端常规及可信本地结果双门禁，生产变化另绑定用户真机反馈 |
| 安装与打开 | 核验包、授权、目标设备及正常打开；沿用已验收候选，不因此重跑容量或页面全套 |
| 维护版归档 | 核验最近交付后的改动、有效所选结果、原包及验收、签名和合并双门禁；缺什么补什么 |
| 首次交付或集中复核 | 按[发布范围选择](#发布范围选择)显式执行或汇总完整范围 |

### 交互状态验证矩阵

修改表单、操作入口或反馈时，按[表单状态与校验时机](../../DESIGN.md#表单状态与校验时机)逐行检查适用场景。每个场景同时验证应出现的内容、不应出现的内容和业务副作用

复用[组件状态断言](../../app/test-support/formStateAssertions.ts)，检查真实可见错误、无障碍标记、浮层、按钮和写入调用，不能只匹配一条文案或只测校验函数

| 场景 | 页面和控件 | 反向检查与副作用 |
| --- | --- | --- |
| 初始或默认 | 默认值正确，无效操作置灰 | 无字段报错、错误提示或误写，空表不报计算超限 |
| 部分填写 | 清理可用，未满足条件时保存禁用 | 半个小数不报错，不牵连未编辑项，只允许正常草稿写入 |
| 非法输入 | 明确超限立即提示，格式问题在失焦后提示 | 核对错误文案、字段和无障碍描述的对应关系。多项约束同时失效时检查提示优先级，点击、回车或直接提交均不写账 |
| 有效输入 | 相关错误消失，有效操作启用 | 无关字段和其他草稿不改变 |
| 执行中 | 显示真实进度并锁定互斥入口 | 连点、重复提交只调用一次 |
| 成功 | 结果可见，按规则重置或保留字段 | 无旧错误，通知 2 秒后关闭，撤销入口按业务独立保留 |
| 失败 | 保留输入，显示对应字段或区域错误，按条件可重试 | 不发成功事件，操作失败不误标字段，冲突后保留输入按最新条件重验。悬浮提示关闭不带走字段错误，同文案重发重新计时 |
| 清理 | 恢复本轮默认，清除旧提示和本类草稿 | 清理重新禁用，其他类型数据不变 |
| 手动改回 | 按业务等价值恢复未修改状态 | 不提交重复修改，不产生残留空草稿 |
| 离开与返回 | 按[页面恢复规则](../../DESIGN.md#53-页面缓存与恢复)保留输入或确认放弃 | 不重放旧通知，不串记录或模板 |
| 后台与恢复 | 检查草稿落盘、恢复中锁定、恢复后重新计算 | 不覆盖输入，不跨数据集，不将半成品写成正式账目 |
| 浅色和深色 | 检查禁用、可用、错误的实际显示与焦点 | 禁用不高亮，主题切换不改变业务状态 |

数值字段按 [DESIGN 排版规则](../../DESIGN.md#32-文字层级)核对输入、失焦、回填和只读展示。覆盖整数、含中间零的小数、末尾零、未完成小数及超精度尾零，核对自动实付与手改、旧草稿换商品、失败重试、明细数量和报表说明

用[数值测试](../../app/src/domain/money.spec.ts)、[收支表单](../../app/src/components/entrySubmission.spec.ts)和[调整表单](../../app/src/components/actionStates.spec.ts)验证页面与写入副作用，另查保存和导出仍保留约定精度

日常开发按上表的验证选择使用领域、组件和实际页面检查。涉及原生生命周期或触摸交互时按相应专项补验，推送前的人工真机验收仍按设备选择执行

## 任务时限与耗时分类

任务总时限适用于每轮用户请求；业务耗时、功能结果和系统期限分别判断。执行前按下表确认边界，执行中保留实际分类及告警；失败后的复验资格见[失败处理](#失败处理与复验资格)

| 判据 | 执行与处理 |
| --- | --- |
| Agent 任务时限 | 每轮用户请求由 Agent 从开始执行时自行计时，默认最多 2 小时，包含定位、修改、工具及 CI 等待；子命令、重试或阶段切换不重新计时。到点停止继续工作，保留现场并报告阶段耗时、原因及未完成项；不以脚本统一截止时间代替 Agent 控制 |
| 业务耗时 | 既定响应、启动及性能耗时目标继续测量，超标记录为 `business-timeout` / `observed-over-target`，不终止后续程序；保持实际值和未达标结论，任务结束统一汇报告警，不将超时写成达标 |
| 功能结果 | 错误数据、内存/资源非耗时判据失败、实际断言失败、缺报告、未就绪、取消及不完整终态仍不能通过；耗时告警不能替代成功结果，也不解除相关失败锁 |
| 系统期限 | 网络请求、OS 后台窗口、预期中断准备 120 秒及取消清理按各自安全协议处理；设备收尾与独立暂停/关闭的期限区别见[设备生命周期](../architecture/ci-verification.md#机制进程与设备生命周期)。这些期限不充当 Agent 总时限，无法取得结果仍记失败或未完成 |
| 清理 | 取消及失败保留既有有界补偿，主因与清理异常分别保留；不重新开始验证或以收尾为名续跑任务 |

新结果区分功能错误、业务耗时告警、系统期限、取消、基础设施及清理失败。先按类别定位，只补失败目标及受影响依赖；旧失败不会因取消整轮程序计时而变为成功。告警保留在本次阶段/观测及命令结果中，Agent 结束时汇总真实告警，故障注入回归不算实际业务超时

计时观察与错误分类复用[执行策略](../../scripts/lib/ios-execution-policy.mjs)；普通构建、测试和源码核对不设置统一自动终止器

## 环境与服务保护

App 验证只操作本仓库、本轮设备/进程及合成账本，不终止 stock 或其他服务，不启动旧 Java/PG/Docker/Web

`.local/ios` 与 `.local/web`、server/.local/web 隔离；旧私密数据库、凭据、备份和发布材料及真实 App 数据不加载、不清空、不被夹具替换。工具回归导入 Python 使用 -B，专门的字节码反例只在隔离目录

## 页面复测方式与选择

按下表决定是否需要设备。实际页面观察、触摸自动化和用户业务验收分别取证

### 离线 App 设备选择

| 范围 | 选择及完成条件 |
| --- | --- |
| 日常真机体验 | 用户只要求安装当前改动时使用[开发安装](../../README.md#日常真机安装)，不自动提交或分配版本。推送前仍须单独完成正式候选验收 |
| 日常业务、原生数据库、页面和容量 | 默认独立模拟器；业务用 XCUITest、数据库/桥接用 hosted XCTest，纯逻辑先 Node/Vitest |
| App 生产源码/类型契约、原生工程、随包资源及运行依赖变化 | 先完成[改动对应的自动检查](#验证选择与完成条件)，再构建并安装冻结 Release 候选；推送前必须取得该内容的人工真机业务通过，远端核验签名登记 |
| 纯测试、说明文档、独立测试 scheme、开发工具及仅开发依赖 | 不触发手机业务验收；随包 Markdown/资源不按后缀或测试名字豁免，混改/改名/未知加载按真实输入判定 |
| 真机独有故障或明确要求的系统授权/文件保护/硬件专项 | 先说明模拟器缺口与范围，再按授权验证；没有执行保持未验证，不自动扩大成全机型要求 |
| 最终手机版本 | AI 核对签名、安装与正常打开，用户完成受影响业务验收；归档已验收同一包、`release` 或显式 `final` 结果及真实双门禁 |

工程声明仅 iPhone、最低 iOS 27.0，未限制只能安装 14 Pro Max，也未逐机型验收。日常模拟器基准 14 Pro Max / iOS 27.0，人工真机基准为该型号 / iOS 27.2.1；升级后记实际范围，不改写历史材料

页面复测按影响选择，不能用布局初筛代替设备观察

1. 按 [DESIGN 视口契约](../../DESIGN.md#8-响应式行为)选择布局初筛宽度，断点变化检查两侧
2. 页面、样式或响应式改动须实际观察受影响页面和状态。首次适配、共享布局或相关响应式变化、最终复核须覆盖小/默认/大 iPhone 与横竖屏完整矩阵

人工反馈须明确对应候选和实际范围，AI 不代填、不从等待推定通过；安装失败/中断、待验或登记未完成不得退回旧通过。生产内容相同可复用原反馈并重签当前交付绑定，原记录不改；生产输入变化必须重新验收。机器核验签名、归属与记录完整性，不能独立证明人在手机上操作或业务覆盖充分；人工通过也不覆盖自动失败

具体分类/可信协议见[CI 专题](../architecture/ci-verification.md#机制执行输入与场景依赖)

开发工具安全更新仍须依赖审计和适用工程验证，不因此要求手机业务复验。限定覆盖能否复用人工反馈按 CI 专题的生产输入规则判断；未知、共享或运行内容变化不豁免

归档条件见[结果汇总与发布消费](#结果汇总与发布消费)。默认不要求可选 install-gate 或真机量化。当前交付和延期事项见[交付状态](../../README.md#当前交付与验证边界)，历史记录保留当时范围

### 执行与证据

桌面直接操作模拟器，观察呈现、触摸及自动化未覆盖的状态。不能向生产页注入结果

UI 原件的同安装/数据集归属、真实触摸信号及 SQL/文件回读，由[结果登记机制](../architecture/ci-verification.md#机制结果登记封存与失败屏障)核验；登记、汇总和发布共用该机制

### 模拟器连接与复测

沿[受管会话入口](#原生局部调试与完整验收)创建/复用/暂停/关闭，保持 Mac 解锁并核对窗口 UUID；需要完整软键盘时关闭模拟器硬件键盘连接，再实际聚焦确认。只操作本轮设备，全部工作结束用 `close` 关闭。暂停时保留设备和缓存

### 真机连接与自动化

真机只在[设备选择](#离线-app-设备选择)命中时使用；用户在 Xcode 完成 Team、开发者模式、信任/解锁及钥匙串授权，账号密码不进入聊天或命令。AI 记录真实签名、候选及设备，安装打开到可用页面后交用户反馈，版本不明先核对

编译不算安装，安装不算业务通过；NativeTests/DictionaryUITests 仍只接受受管模拟器

#### 真机操作收尾

安装、预览、排障或任何真机操作结束，以及交用户验收前，都关闭本轮目标 Device Hub 预览；这是操作者实际收尾，不是安装脚本自动能力

1. 目标正在预览时，在其“更多操作（…）→ Stop Screen Sharing”停止共享，其他设备/任务不动；已关闭则保持
2. 确认目标恢复 `View Screen` 或等效未共享状态后再报告完成。手机 App、数据及配对保留，由用户继续操作
3. 失败/可控中断同样收尾；工具不可用或 Mac 锁定无法核实时，明确报告未关闭/未确认，不能以安装成功代替

### 焦点与动效

按[焦点约定](../../DESIGN.md#431-焦点展开与选中)和[统一动效](../../DESIGN.md#47-统一动效) 在受影响的实际页面核对开关/取消/失败后的焦点、快速反转、键盘遮挡、减少动态、草稿和滚动保持；静态 CSS 不能证明帧率与触摸可达

## 本地产物保留与自动清理

先用 [`plan` 查看候选和保护原因](#检查与维护命令)。保留天数、数量、空间预算和预警值统一查[保留配置](../../config/ios-artifacts.json)，执行规则见[产物管理器](../../scripts/lib/ios-artifacts.mjs)

### 何时检查空间或回收

- **自动维护**在受管会话暂停或关闭、发布、安装和签名维护时触发。按上海自然日通常最多尝试一次，可用空间低于 `lowSpaceGiB` 时可在这些节点提前再维护
- **仅检查空间**适用于普通测试和构建。轻量检查不要求大构建空间，大构建同时满足 `minimumFreeGiB` 和预计新增量加 `reserveGiB`。提交、推送、状态查询、纯规划及远端执行不触发回收
- **保护本轮工作**包括输入、候选、会话和实际读取的构建缓存。只查源码时不占用大构建缓存，读取已编译包只保护对应缓存

[容量准入](../../scripts/lib/ios-artifacts.mjs)只读盘点，不生成删除计划，无关证据的引用关系不阻塞盘点

- **新增会话**时核对会话归属、回收状态、数量和设备数据容量，未登记的开放会话也计入。归属不明、回收未完成或计量失败时拒绝新增
- **出包及归档**时检查候选和正式制品根目录、合计占用及预计新增量。目录不安全或计量失败时停止。容量检查不逐项核对候选的登记身份或退役状态，通过后仍须按[发布流程](../../README.md#版本与候选出包)核验目标制品

### 判断哪些对象可以回收

| 对象与配置键 | 回收条件与保护范围 |
| --- | --- |
| 构建和依赖缓存 `cache` | 按 `idleDays` 判断闲置。超出 `limitGiB` 时从最久未使用的缓存开始回收到 `targetGiB`。正在借用的缓存受活动租约保护 |
| 模拟器 `session` | 达到 `maxCount` 或容量上限时不再新增，先复用本轮已有会话或核对后关闭闲置会话。闲置的受管设备经核验后才可关闭，未登记的历史设备不自动接管 |
| 日志和成功附件 `log` | 日志、截图及覆盖率合计占用预算。有效引用、原始证据和必要失败记录受保护 |
| 补充测试结果 `xcresult` | 成功目标须全部失效，混合有效、状态未知或仍受保护时保留。已修复的失败结果还须满足 `resolvedFailureDays` |
| 无引用候选 `candidate` | 普通候选按闲置期判断。失败的待处理候选达到 `failedDays` 后只回收可重建的大文件，保留失败记录和日志 |
| 有效证据与正式交付 | `evidenceWarningGiB` 和 `releaseWarningGiB` 分别预警证据、候选与正式包合计占用。预计触及 `releaseStopGiB` 时阻止新增，交由人工迁移或决定，不强删有效证据或原正式包 |
| 旧续签包 | 仅在同设备、同 App 有更晚的成功安装，旧签名已过期且无有效引用时回收 App 字节。保留原清单、签名和安装关联 |

每项回收前重新核对空间、完整引用、文件身份和租约。批次中途新增的保护也适用于后续对象。扫描不完整时保留受影响的对象

### 历史资料首次纳管

首次纳管会改变历史资料的回收资格。按[命令入口](#检查与维护命令)选择操作，只需盘点时停在第一步

1. **盘点**时用 `inventory` 生成本机私有清单，核对项目、协议、目录身份、原始年龄和占用。这一步不写纳管登记，不执行回收
2. **仅登记**时，确认获准纳管且需要保留的对象已有可靠保护，再执行 `initialize INVENTORY_JSON --catalog-only`。它先将新对象写入 `.local/ios/maintenance/artifacts.json`，保留原使用时间，再列出常规回收候选。本次不删除文件，但登记立即生效，后续自动维护或 `gc` 可能回收这些对象
3. **登记并回收**时，确认回收也已获准，再执行 `initialize INVENTORY_JSON`。它按常规范围生成全项目计划，可能包括清单外已纳管的对象。首次纳管不因低空间扩大本次删除范围，后续维护按[实时空间和保护状态](#检查与维护命令)重新判断

两种[初始化](../../scripts/lib/ios-artifact-initialization.mjs)都会在登记前重读占用和元数据，清单对象发生变化时停止。若登记后的规划失败或命令中断，先查实际登记和文件状态，不能假定写入已回滚

初始化不生成成功结果、不解除失败锁，也不接管未知目录和活跃会话。清单外的历史临时副本须单独核实引用、用途及占用。日常 `gc` 不自动接管未登记对象

### 报告压缩与中断恢复

本机 Mac 在自动维护时压缩已完成且无活动租约的受管报告。范围限于 Vitest、App 测试结果、覆盖率明细和摘要，含公共检查和 CI 副本

[报告筛选](../../scripts/lib/ios-report-storage.mjs)跳过有效推送快验仍绑定的文件。[压缩程序](../../scripts/lib/ios-report-storage.py)跳过小于 16 KiB 的新压缩任务、超过 16 MiB 或属性不合要求的文件。压缩无收益时保留原件

APFS 写时复制使重复内容共享磁盘块，各路径仍为独立普通文件

日志预算取报告逻辑大小与非零分配量的较小值，共享块按路径保守计入

迁移逐份核对原始字节摘要和修改时间，保留路径、回执、失败记录和原有校验。独立登记的附件先记录待切换身份。切换未完成时，`plan` 以 `report-replacement` 保护附件，所属日志目录一并保留

中断后先查原命令是否结束、登记和文件是否一致，再用 `compact` 续作。只有文件身份与摘要符合登记时才收尾，随后按原回收条件重新判断。[macOS 隔离回归](../../scripts/tests/ios-report-storage-platform.test.mjs)覆盖切换前后中断及压缩副本独立性

### 旧续签包的判断与恢复

续签收尾的材料来源、准备及重试统一见[续签收尾输入与操作](../../README.md#续签收尾输入与操作)。归档完成后释放临时副本和保护，后续诊断按上述保留策略管理

旧续签包与其他对象共用[受管回收预算](#回收限制与失败记录)，适用于自动维护、显式 `gc` 和续签收尾。`plan` 的 `renewals` 展示候选与保护状态，`last-cleanup.json` 的 `reclaimedRenewals` 记录回收结果

- 以同设备、同 App 的真实成功安装时间和制品摘要判断替代关系，普通新版本安装也计入。当前手机包即使过期也要保留。外部安装按[安装登记与设备核对](#安装登记与设备核对)处理，重放旧收尾不能回退当前登记
- 验收、交付、文档、制品来源和未完成续签的有效引用均受保护。归属未知、材料损坏或时序不明时保留。回收中断保留意图，由后续维护续作，原报告与失败锁不变
- `release:ios -- verify DIRECTORY` 对已回收维护包返回 `renewal-reclaimed`，该包已不完整，不能再安装。参见[签名维护收尾](../architecture/release-architecture.md#机制签名维护收尾)和[定向回归](../../scripts/tests/ios-artifact-initialization.test.mjs)

### 回收限制与失败记录

[回收执行器](../../scripts/lib/ios-artifacts.mjs)每批最多处理 20 个对象，共用 10 秒预算。空间不足时可提前回收未受保护的对象，保留天数不保证最低存放期

未知/未登记历史目录、账本、用户文件、外部备份、凭据/证书及旧端资料不自动接管。新目录由生产入口登记，借用租约与生产成功/失败独立，释放占用不能清除原失败；强杀遗留租约/锁先查归属，不自动夺锁。明确关闭的本会话及已删子缓存可幂等收尾，不扩展到其他文件

自动回收成功附件须证明全部目标失效；任何当前有效、混合有效、不可判定或显式交付引用继续保护。只删已登记可回收附件，原报告/日志/封存/失败锁不改；后来恢复旧源码不能凭已删附件恢复旧绿色。原报告及失败历史不因预算强制解除，整体目录仍可能增长

### 检查与维护命令

只读 `plan`、自动维护和显式 `gc` 使用[同一空间判定](../../scripts/lib/ios-artifacts.mjs)。可用空间严格低于[配置](../../config/ios-artifacts.json)的 `lowSpaceGiB` 时，`pressure` 为 `true`。计划只反映查询时的状态，执行时仍要复核空间、归属和保护状态

| 规划输出 | 如何判断 |
| --- | --- |
| `selected` | 当前条件下的回收候选。列表为空也可能只是未到闲置期限，不能据此认定制品安全 |
| `rows[].eligibleUnderPressure` | 同一时点若空间不足，该对象是否进入压力回收范围。即使当前 `pressure=false` 也要核对。标有 `pruneOnly` 的失败候选仅清理可重建的大文件 |
| `rows[].protected` 和 `protectionReasons` | 本轮是否受保护及原因。开发包的 `installation-record` 表示安装登记引用，`pending-installation` 表示存在未完成的安装记录。普通 `reference` 需追溯引用来源。活动租约、检查失败或临时保护均不能单独证明持续安全 |
| `renewals` | [旧续签包](#旧续签包的判断与恢复)单独核对替代安装、引用和有效期。低空间不放宽该规则 |

以下命令按目的单独使用。盘点时把 `INVENTORY_JSON` 设为本轮新的私有文件路径，避免覆盖旧清单。两种[初始化命令](#历史资料首次纳管)都会写入登记

```bash
npm run artifacts:ios -- plan    # 只读候选、保护原因与预警
npm run artifacts:ios -- compact # 本机单独压缩和去重，不执行回收
npm run artifacts:ios -- gc      # 显式受管清理，不能据此接管历史目录
# 初始化清单为本地私有 JSON；用 --silent 保持重定向输出为纯 JSON
npm --silent run artifacts:ios -- inventory > "$INVENTORY_JSON"
# 仅登记，本次不删除，后续维护可回收
npm run artifacts:ios -- initialize "$INVENTORY_JSON" --catalog-only
# 仅在获准登记并执行回收时使用
npm run artifacts:ios -- initialize "$INVENTORY_JSON"
```

查看输出中的 `warnings` 和上次维护记录 `.local/ios/maintenance/last-cleanup.json`。普通 App 和发布命令尚未统一显示预警，暂无桌面或手机通知。预警本身不导致失败，新增操作仍受空间硬限制

自动维护失败或未完成时保留原因与进度，进入当日冷却，次日或空间不足时可再次尝试。发布和历史初始化入口不提供模拟器关闭器。缺少关闭器或关闭失败时记录该会话的错误并保留登记，继续复查其他独立对象。全局引用扫描失败或提交退役意图时登记冲突则停止本轮普通对象回收

先核实执行状态和影响，解决阻塞后可显式用 `gc` 续作。保留主因和收尾异常，不能把执行失败改为成功。用[隔离回归](../../scripts/tests/ios-artifacts.test.mjs)验证规则，不用本机历史数据试清理

### 安装登记与设备核对

`installed-apps.json` 保存本机通过项目 `install` 或 `dev-install` 成功安装并启动，或 `retain-renewal` 完成实际安装/就绪材料核验后确认的设备/App 绑定

它不持续读取手机，无法自动感知 Xcode、Device Hub 等外部安装或系统还原。没有外部变更迹象、受管操作连续时可复用有效记录，无需为日常检查反复连接手机

开发安装的回执和未完成安装的保护记录保存在 `.local/ios/maintenance/`，不写入人工验收索引。当前开发包按安装登记保护。安装或启动中断时保留原登记与本次包，按下方步骤核对

[安装登记检查](../../scripts/lib/ios-renewal-cleanup.mjs)核对当前安装回执和开发包清单，未完成的开发安装另查包路径。登记异常导致保护范围不明时，`plan` 在 `warnings` 中告警，候选标记为 `installation-uncertain`，候选及旧续签包暂停回收。此状态不能证明手机当前使用哪个包

构建、安装及隔离回归见 [ios-release-platform.test.mjs](../../scripts/tests/ios-release-platform.test.mjs)

保护要求仍是：原正式交付包、手机实际正在使用的包及有效引用均不得回收，当前包过期也不解除保护。发现未登记安装或有具体迹象表明登记与手机不一致时，清理前按以下顺序核对：

1. 暂停显式 `gc`、两种历史初始化（含 `--catalog-only`），以及可能触发自动维护的 App/发布命令，保留相关本地签名包和原始安装材料。只读规划和制品完整性查询可继续；单凭旧登记、版本号相同或签名过期不能判定可删
2. 在 Xcode 或设备只读信息中确认目标设备及 Bundle、版本/build，并与本次实际安装使用的签名包、成功安装回执和就绪材料对应。可在已配对且解锁的设备上读取 App 信息；下列命令只查询，不安装或启动 App：

   ```bash
   xcrun devicectl --timeout 30 --json-output - device info apps \
     --device "$IPHONE_UDID" --bundle-id com.mybill.offline
   ```

   `IPHONE_UDID` 为本轮核对的实际设备标识。设备列表中的版本/build 只作辅助，不能据此反推出包的 `artifactHash`；无法连接、缺少原始签名包/回执或信息冲突时，保持未确认并保留所有可能相关的包
3. 若只是启动已有 App、未发生安装替换，且实际包与有效登记一致，可复用该登记。确有未登记安装时，先将当前包与本地制品的路径和摘要可靠对应，再按[规划输出](#检查与维护命令)核对保护。只读查询不会补写登记
4. 对受管候选，必须找到对应行，确认 `protected=true`、`eligibleUnderPressure=false` 且未被选中。追溯保护原因和原件，确认保护覆盖整个操作，不能只看当前候选列表或依赖即将释放的租约。原正式交付包须核对归档身份和保留规则，续签包另查 `renewals` 中的保护依据。应有记录缺失、引用失效、告警影响判断或无法证明持续保护时，继续暂停并保留相关包
5. 确认持续保护有效且操作已获授权后，按下表选择入口。覆盖安装会实际更换 App，操作后复核登记、回执和保护状态

| 实际材料 | 可用入口及影响 |
| --- | --- |
| 发布验收候选 | [候选安装](../../README.md#版本与候选出包)使用 `install DIRECTORY` 覆盖安装并启动，同时创建待验收记录 |
| 已有开发包（`worktree`） | `install` 拒绝开发包。`dev-build` 只出包，[开发安装](../../README.md#日常真机安装)的 `dev-install` 只能重新构建、覆盖安装并登记新包，不能指定旧目录或补录此前的外部安装 |
| 同源续签材料齐全 | 按[续签收尾](../../README.md#续签收尾输入与操作)用 `retain-renewal` 核验实际安装和就绪材料。不能用普通外部安装代替续签材料 |
| 只能确认旧包、无适用入口或未获覆盖安装授权 | 继续暂停可能回收相关包的操作，保留原件，不能为补登记自行重装 |

现有工具没有外部安装的一键补登记或暂停回收开关，暂停由执行者落实。[发布入口](../../scripts/ios-release.mjs)可能在操作前执行维护，对命令输入的临时保护不保证覆盖手机当前包。不得手改 `installed-apps.json`、替换旧回执或删除候选来消除冲突

所有真机核对结束仍按[真机操作收尾](#真机操作收尾)关闭预览；技术核对不代替人工业务验收

## 统一套件、按需 CI 与最终验收

套件与影响路径唯一登记在 [ios-ci.json](../../config/ios-ci.json)。选择、输入及结果机制见[CI 专题](../architecture/ci-verification.md)；实际名单以 `list/plan/status:local` 为准

新增普通测试由既有入口发现，不手写第二份套件表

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
| `release` | 本地维护发布：由最新实际交付确定 base，按改动选设备/领域专项及依赖/历史密钥审计；常规检查消费 PR 实际双门禁，不在本机重跑远端常规；不自动加入完整触摸、完整 SQLite 或两种容量 |
| `native-appearance` | 原生状态栏、WebView 与窗口主题的 hosted XCTest 单例；不代表完整账本验证 |
| `final` | 显式本地集中验收：工程、Release 构建、原生 SQLite/成对恢复、完整触摸、两种规模、依赖和历史密钥审计；固定最小项保持 |
| `recovery`、`scale-10000`、`scale-100000` | 本地显式专项，使用既有成对恢复或 Capacity 执行器 |
| `install-gate` | 可选的严格真机容量汇总，显式提供可信 Mac 的工程、签名及两种规模真机原件；默认交付不要求 |
| 单套件名 | 显式运行登记套件；远端只开放 scripts/common/change/dependency-audit |

### 发布范围选择

- **首次交付、没有合格交付基线、来源不可信或明确集中复核**时使用 `final`，按上表固定范围验收。重大平台或架构变动须评估是否需要集中复核，不能凭已有 PR 成功推断完整范围已通过
- **有可信基线的日常维护发布**先运行 `npm run ci:ios-app -- plan release`。base 只能来自最近已归档并交付的版本，不得用当前 HEAD 缩小范围。普通开发、PR 和安装不隐式升级为集中验收

外观、图标和纯版本元数据不命中完整 SQLite/容量；数据、真实运行依赖、未知原生变化保留相应检查。`maintenancePerformancePaths` 命中的查询、写入、报表、换库或迁移实现，以及无法证明为纯开发工具的运行依赖变化补 1 万条；10 万条留给显式容量、集中复核或明确扩展风险

签名候选已证明的 iPhone SDK 构建不在维护发布中再次安排，PR 自身的编译要求仍保留

### 日常选测与文档检查

日常按计划选择最低充分范围：App 测试专属改动选 App 单测，普通说明文档不启动设备；实际混改、共享或未知影响仍保留相关工程/专项。仅 UI Swift 用例变化不额外命中生产工程或 iPhone SDK 专项，但实际 UI 执行仍按缓存和依赖准备 App 资源、App 与 runner

平台无关的工具协议主要在 Linux 验证，macOS 的宿主用例独立维护；变更测试的未知平台影响按计划补充，不因普通实现改动重复所有公共文件

精确分流条件由 [CI 选测机制](../architecture/ci-verification.md#常规检查选测)维护，准备复用见[分层缓存](../architecture/ci-verification.md#机制测试隔离与分层准备)；策略尚未在可信基线生效时不得自行豁免

文档检查用 `plan documents`，[设计规范](../../DESIGN.md)另用 `plan design-contract`，按[执行计划](#执行计划)运行。它核对维护正文与本轮未归档 Markdown 的仓库引用/锚点、登记及三项指南/制品契约；不联网检查外部链接或读取私有制品

事实、有效约束和编排仍需审查，实现见 [ios-document-checks](../../scripts/lib/ios-document-checks.mjs)

### 执行计划

先满足[开发入口](../../README.md#离线-ios-app-开发入口)的锁定依赖前提；组合计划的每个组都准备同一锁定解析器，独立 dependency-audit 才豁免

准备失败先修依赖，不缩小范围；装配机制见 [CI 规划](../architecture/ci-verification.md#机制统一规划与可信远端)

```bash
npm run ci:ios-app -- check            # 校验配置合法性和固定完整范围下限
npm run ci:ios-app -- list             # 查询当前套件及能力
npm run ci:ios-app -- plan change --base "$(git rev-parse HEAD^)"
# 使用本次 plan 输出的 directory；只运行计划中实际存在的组
npm run ci:ios-app -- run --results "$IOS_CI_RESULTS" --group linux
npm run ci:ios-app -- run --results "$IOS_CI_RESULTS" --group macos
npm run ci:ios-app -- result --results "$IOS_CI_RESULTS"
# 本地执行组可追加 --session 复用本轮设备，结束 suspend
```

change 使用已核实完整 base SHA，head 为当前检出提交；本地规划同时包含未提交/新建/删除与改名双向路径。固定或单套件无需 base

远端手动 change 还须填写 base_revision；专用标签为 `ios-ci/<scripts|common|dependency-audit>/<唯一名称>` 或 `ios-ci/change/<完整base SHA>/<唯一名称>`，固定 SHA 后不重写。普通测试不会创建标签或等待远端

具体原生操作见[局部调试](#原生局部调试与完整验收)，已有结果的汇总见[结果消费](#结果汇总与发布消费)

## 工程检查

先满足[开发入口](../../README.md#离线-ios-app-开发入口)的 Node/Xcode 与锁定依赖前提；不安装或启动旧 Web、Java、PG。资源由脚本生成，不手工修改 dist、原生 public 或 SPM 生成文件

| 入口 | 覆盖与边界 |
| --- | --- |
| `npm run check:app` | 全部 App 单测及同次覆盖率、工具回归、类型、随包/探针构建、资源与设计门禁；不启动设备 |
| `npm run build:ios-app` | 未签名 iPhone Release 构建及资源检查；不证明签名或安装 |
| `npm run check:ios-app:simulator -- --from PATH` | 原生 SQLite、正式初始化/升级、字典及业务服务、文件和三阶段中断恢复；须满足下述完整入口资格 |
| `npm run check:ios-app:touch -- --from PATH` | Release App 完整原页面触摸及真实回读；各组独立准备，不替代手机业务验收 |
| `npm run debug:ios-app -- list` | 列出当前 check、原生用例及场景；实际选项以调度器输出为准 |

`build:ios-app` 和两个完整设备入口已含公共工程检查，同轮无需另跑 `check:app`。完整入口的 PATH 取自对应局部成功命令输出的 `EVIDENCE=`，资格见[失败处理与复验资格](#失败处理与复验资格)

原生导航、缓存、焦点与嵌套关闭由 simulator 入口的 `testOriginalShellNavigationAndOverlays` 检查，实际触摸、键盘与布局仍按[页面复测](#页面复测方式与选择)验证

设计契约由 [designContract.spec.ts](../../app/src/app/designContract.spec.ts)核对组件/页面登记与原布局基线，未作为机器目标的消费者仍按影响复核。授权样式退役须保持有效声明、媒体条件和优先级，不能刷新原始摘要扩大例外

资源静态门禁不证明所有动态间接路径不可达；正式存储仍须经原生集成验证

### 原生局部调试与完整验收

执行前先按[范围选择](#统一套件按需-ci-与最终验收)确定本次必要项，并遵守[任务时限与耗时分类](#任务时限与耗时分类)；本节依次说明执行、失败处理和结果材料。无需设备的最低层入口：

```bash
npm run debug:ios-app -- check --check app-tests --file src/domain/money.spec.ts
# --name 必须实际命中并通过，不接受零用例
npm run debug:ios-app -- check --check app-tests --file src/domain/money.spec.ts --name 'multiplies price and quantity'
npm run debug:ios-app -- check --check app-build
npm run debug:ios-app -- check --check probe-build
npm run debug:ios-app -- check --check resources --target source
npm run debug:ios-app -- check --check native-build --scheme App --configuration Debug
```

`script-tests` 实时保留测试进度，耗时异常或中断时从最后用例及原日志定位；仍须整组实际执行并通过报告对账

它不接受文件/名称筛选；局部工具回归直接使用 `node --test --test-name-pattern '实际用例名' scripts/tests/ios-xxx.test.mjs`

Vitest 争用资源时可为本次命令设置 `VITEST_MAX_WORKERS=2`，不改变验收判据或停止其他服务

需要设备时由 create 新建本轮独立 iPhone 14 Pro Max / iOS 27.0，将输出的绝对会话路径保存到 `IOS_DEBUG_SESSION`；不能填入用户已有设备或另一轮目录：

```bash
npm run debug:ios-app -- create
npm run debug:ios-app -- run --session "$IOS_DEBUG_SESSION" --case NativeTests/NativeSqliteTests/testRejectUnownedTestContexts
npm run debug:ios-app -- run --session "$IOS_DEBUG_SESSION" --scenario entry-cycle
npm run debug:ios-app -- suspend --session "$IOS_DEBUG_SESSION"
# 全部定位及复验结束后关闭；run 可恢复尚未关闭的会话
npm run debug:ios-app -- close --session "$IOS_DEBUG_SESSION"
```

- `--case` 使用 list 输出的完整 target/class/method；`--scenario` 用于多步骤链路，选择器自动带必要前置并列出实际项。未知或不能独立执行的步骤不手工拆开，XCTest 按方法名词典序执行，不按参数顺序推定
- 仅共享键盘准备变化时，执行既有 `ui-dictionary-2` 参考组，再按计划补受影响业务组；准备失败仍阻断依赖链路，不替代业务或回读通过
- 初始化失败先核对本轮 result/timings 及启动、App stdout/stderr、账本就绪和停止日志，保留设备与有效构建/安装，只重做失败层。不得仅因超时 close/create、删除 DerivedData 或重新编译；实际包变化/损坏或设备丢失须有证据
- 初始准备与 UI 预启动不计入冷启动性能；局部及完整 UI 入口均在同一测试启动窗口内预启动 App，首个业务用例仍须满足原功能断言，耗时按[任务时限与耗时分类](#任务时限与耗时分类)记录。就绪须证明 WebContent 已绘制、控件和完整键盘可用；前台、SQLite 就绪或输入辅助栏不能替代
- 输入不重放，不关闭空闲等待。精确值用新的无障碍（AX）查询在同一单调 3 秒窗口内读取，迟到或卡住不得延长等待。截图/OCR 可辅助可见文字定位，不能替代金额精确回读或无障碍验收
- UI 结果须有实际触摸完成信号、同安装/数据集的夹具与 SQL/文件回读、完整成功终态；不能从失败运行摘取绿色。夹具只准备必要前置，不预写待验业务终态；回归须覆盖实际使用的完整与局部准备入口。适用数据集、版本、金额、关联、默认配置及派生搜索键须保持正确，额外写入拒绝通过
- 输入替换使用原生键盘并精确回读，不依赖系统编辑菜单必然出现。进程取消回归先用真实就绪信号建立待清理窗口，执行预算与清理宽限分别验证，不把启动调度速度当作清理能力；生产权限错误和安全期限不豁免

#### 完整触摸隔离检查

完整触摸入口的隔离清单拒绝负例须明确以守卫失败及预期退出 65 结束，并核对未写入业务。该负例之后固定重启同一受管设备、保留 UUID/账本/清单，再准备正例，不套用局部免重启例外。普通失败返回 65 不算隔离负例通过

#### 完整运行与触摸续验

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

完整触摸仅复用已完成测试及 SQL/文件回读的连续阶段前缀；`--resume-from` 须指向同会话已结束的失败运行，阶段依赖、源码快照、封存及后续失败按[检查点机制](../architecture/ci-verification.md#触摸检查点与准备修复)核验

无检查点、回读未完成、取消/清理未完成、材料改变或未知数据集均不追认；恢复失败保留现场与补偿材料。明细分页限定本场景资金渠道，保留前序账目及原日期；完整与局部夹具分别校验，续验仅恢复后续所需上下文，不删除前序样本或从页面反推预期

阶段回归见 [ios-touch-checkpoints.test.mjs](../../scripts/tests/ios-touch-checkpoints.test.mjs) 与 [ios-touch-inputs.test.mjs](../../scripts/tests/ios-touch-inputs.test.mjs)

#### 失败处理与复验资格

| 条件 | 必须满足的边界 |
| --- | --- |
| 首次完整运行 | 当前输入及适用环境的受管局部成功回执，实际命中、原日志、封存及外层成功均可核验；先校验再生成资源 |
| 完整失败、取消、未完成或同输入新局部失败 | 对每个相关目标取得晚于其最近失败的真实成功；旧成功、无关用例、取消、缓存命中或改跑其他完整套件不能解除 |
| 多项修复 | `--from` 可重复传入 1–32 份，按目标和时间独立覆盖；本地 CI macos 完整组默认 App 测试前置保留，另可追加最多 31 份。不为合成一份回执重跑已修项 |
| 完整复验 | 每个输入/故障事件只允许初验加一次局部修复解锁的复验；再次失败须改相关输入后局部验证。触摸续验按权威发布的最后完成阶段归属故障事件；同一阶段失败不重置次数，只有实际完成后续阶段才形成新事件。源码往返及与失败阶段无关的变化保留历史次数，通过后无新故障拒绝重跑 |
| 缓存与公共检查 | 只复用输入、环境、实际输出及来源一致的成功。失败层须真实重做；缓存恢复不清除完整失败锁、次数或跨套件限制，后续通过 `--from` 保留真实修复来源 |
| 业务结果汇总 | 局部 UI 可汇总实际目标，但必须同宿主/工具链、会话/设备和业务基线，满足封存、双信号及后续失败屏障。原生局部不替代完整 SQLite，容量单例不替代完整规模 |

命令锁遗留先核对 owner PID 与后代确已退出，再处理精确锁；不清空共享目录或夺其他任务锁。执行期间输入改变不能认定当前版本通过。原始报告、工作区状态、失败锁和固定摘要不改写，关闭设备也不删除这些材料。关闭会话不影响完整封存结果的只读复核；实际续验与账本恢复仍要求开放且归属匹配的受管会话

#### 设备恢复与重启

局部 UI 的恢复条件由 [needsSimulatorRecovery](../../scripts/lib/ios-debug.mjs)统一判断：

- 最近相关测试失败/未完成，或已经实际发起 App 启动但初始化失败/未完成时，下一轮重启同一受管设备。后来的构建、安装及准备失败不能遮住历史；成功测试可解除恢复需求。未发起启动或已进入夹具后的拒绝不新增需求，但仍追溯更早故障
- 免再次重启仅适用于最新的同会话/设备 Release UI 失败：未取消、已实际重启、失败只在首次 App/XCTest 启动及基线恢复前的 stop-reset；恢复、停止及成功启动终态日志必须完整、有序且归属一致。已有启动、测试、基线恢复记录，或材料损坏、时间异常、取消时不适用
- 此例外只复用设备准备，不生成测试成功或清除失败锁。stop-reset 尚未触及夹具的故障，可由同会话/设备/环境中更晚、实际执行停止子步骤的成功初始化解除该阶段；即使账本准备缓存复用，也不声称重新初始化数据库。用例和回读仍须通过，不能仅凭缺少基线字段放行

用本轮日志和必要的有界进程采样区分 XCUITest、WebKit 与 SQLite 卡点；Device Hub 显示连接只在有本轮关联证据时隔离，不推断所有超时同因。旧制品仅辅助定位

具体恢复拒绝样例由 [ios-debug.test.mjs](../../scripts/tests/ios-debug.test.mjs)维护，定位后只补实际缺项

#### 结果复用与补验材料

历史材料先按[只读消费与历史兼容](../architecture/ci-verification.md#只读消费与历史兼容)核对。较严格预算下的旧成功仅限已审定封装等价且仍满足当前业务及性能判据时复用

历史局部来源先按实际请求或套件目标核对，不因无关历史的批量比较超限重跑页面；同输入缓存只复用已核验的源码关系，成功、失败及取消终态仍重读原件

摘要核验报 `IOS_DEPENDENCY_ANALYSIS_BUDGET` 时先处理静态分析的资源不足，只重做摘要核对，不据此重跑设备测试；没有取得有效核验结论时仍保持未通过

保存回读应显式覆盖检查点保留的输入日期，不以执行当天筛选替代原始日期断言。局部修复应保留续验来源的安装与数据集；若调试入口需要冷重装，使用另一受管会话。来源会话已发生受管重装时，须先核验当前安装、基线及修复结果的归属，备份当前合成现场，再恢复检查点对应的精确安装与合成快照；不适用于未知账本，不以修改摘要或放宽续验检查代替恢复

业务结果引用实际安装成功时按[安装来源](../architecture/ci-verification.md#完整结果接入与历史来源)核对。保留原安装时间。较新的安装失败须实际修复，不因附带用例失效重装，也不用缓存命中证明修复

完整 hosted XCTest 只证明 App/Debug 安装。UI runner、准备、启动及业务回读分别补对应原件，见[阶段判据](../architecture/ci-verification.md#完整结果接入与历史来源)

完整原生主 XCTest 内含 SQL 与文件回读断言，核验全部必需用例的原日志后，其主测试阶段同时证明 App/Debug 回读；UI 的外部回读仍须独立核验，不由原生成功替代

公共来源用 `--common-from`；原生/UI 局部成功已有真实编译阶段时，提供该原始结果目录，也可用 `debug check` 定向补失败阶段，无需另跑独立编译。编译只证明相应目标，不替代单测、恢复或业务验收

输入、缓存命中、封存、外层终态及失败解除统一按[编译证明](../architecture/ci-verification.md#编译证明与-swift-选测)和[公共复用](../architecture/ci-verification.md#机制公共检查复用)核验；登记损坏不得删状态或改报告放行

单个登记 UI 场景使用仅含该套件的参考计划执行下方 `register`，将 `--from` 替换为完整通过的受管 `debug run` 原件目录。不得拼接局部用例

完整 `check:ios-app:simulator` 使用 `--common-from` 成功后如未登记，提供含 `native-sqlite` 和同一公共前置的同输入本地 CI 参考计划，不为补登记重复执行

两类登记均按[完整结果接入](../architecture/ci-verification.md#完整结果接入与历史来源)核验原件及后续失败。缺关联或核验失败保持未登记，登记不产生完整候选

```bash
npm run ci:ios-app -- register --results "$IOS_NEW_RESULTS" \
  --input "$IOS_REFERENCE_CI" --from "$IOS_COMPLETE_NATIVE_RESULT"
```

设备编译失败可用 `node scripts/ios-app.mjs ios-build --common-from RUN_DIRECTORY` 复用有效公共检查，成功后将新工程结果作为 `--from`。工程前置重验设备构建与资源原日志，只证明实际阶段，不证明安装或业务；不能用模拟器构建替代设备构建

旧 UI 准备故障按[准备阶段证明](../architecture/ci-verification.md#触摸检查点与准备修复)补验：`native-build` 只证明对应 UI Release 编译，初始化/启动须有当前有效输入的受管 UI 成功原件

只处理本套件业务来源会话/设备的准备缺项，不为准备层重跑业务组合；替换设备须具备自身完整业务及准备成功，不能用另一设备成功解除旧业务失败

安装承接的拒绝边界由 [ios-delivery.test.mjs](../../scripts/tests/ios-delivery.test.mjs)回归，较新安装失败仍须实际修复，不为补安装登记重复已通过业务

精确 App 用例失败可使用失败后通过的 common 或携带有效公共原件的 ios-build 作为前置，目标须在其已核验 Vitest 原报告中明确通过；摘要只有组成功而缺少该用例时，仍需补对应的精确 App 检查

## 业务专项验证

以下是选择入口与验收边界；具体用例、合成数值与故障注入由链接的测试及共享场景维护。业务口径以[系统架构](../architecture/architecture-decisions.md)及领域契约为准，不把测试夹具变成另一套业务定义

### 字典治理、初始化与生命周期的最小入口

文件选择沿用 `debug check --check app-tests --file <下表路径>`，可追加已存在的 `--name`；原生使用 `debug run --session "$IOS_DEBUG_SESSION" --case NativeTests/NativeSqliteTests/<方法>`

场景和必要前置以 list 输出为准，不为单项故障默认重跑业务组合

| 变更或故障 | 最低层入口 | 需要桥接/原生行为时 |
| --- | --- | --- |
| 字典 CRUD、合并、引用及模板冲突 | [dictionaryService.spec.ts](../../app/src/data/dictionaries/dictionaryService.spec.ts) | testOfflineDictionaryGovernance；只定位时选 [scenarios.json](../../app/native-tests/scenarios.json) 的对应字典场景 |
| 默认项、用户修改保护及升级 | 上述字典文件中的升级测试、[ledgerDatabase.spec.ts](../../app/src/data/ledgerDatabase.spec.ts)，业务升级另选所属数据层文件 | 字典 `upgrade` 场景；正式升级中断用原有三阶段成对场景，不能只执行半流程 |
| 字典末页刷新、失败重试及过时补读 | [DictionaryDetailView.spec.ts](../../app/src/views/me/dictionaries/DictionaryDetailView.spec.ts) | 字典桥接页面选 testOfflineDictionaryPages；真实末页触摸再选 paging-merge / paging-disable |
| 清理收尾落盘失败及部分提交 | [lifecycleService.spec.ts](../../app/src/data/entries/lifecycleService.spec.ts) 的“最终状态”等对应测试 | testOfflineCleanupFinalization，不附带无关调整触摸链 |
| DOM/原生前后台资格和乱序 | [cleanupLifecycle.spec.ts](../../app/src/platform/cleanupLifecycle.spec.ts) | testOfflineCleanupForegroundState |
| 草稿后台窗口、同态去重及旧回执/到期回调 | [draftLifecycle.spec.ts](../../app/src/platform/draftLifecycle.spec.ts) | testNativeLifecycleDraftWindow；表单慢写另选 useLedgerDraft.spec.ts |

### 收支保存与编辑

先选 [entryService.spec.ts](../../app/src/data/entries/entryService.spec.ts) 与 [entrySubmission.spec.ts](../../app/src/components/entrySubmission.spec.ts)，原生用例 testOfflineEntryWrites 复用 [entryScenarios](../../app/test-support/entryScenarios.ts)

验证精确量价、引用/快照、原操作 ID 幂等重试、旧编辑冲突、回执丢失及写失败回滚、撤销、升级和用户配置保护；连接重开不能冒充 App 进程重启

页面选 `entry-cycle` 连续覆盖支出保存/终止重启/编辑及收入保存并继续/备注编辑与另一类型草稿保护；共享同安装及自动化会话，步骤间不额外重置。只定位备注分别选 `income-note` 或必须先保存的 `income-note-after-save`；它们不能代替收支组合或解除完整组合锁

`keyboard-ready` 只建立空搜索键盘、不写业务或偏好，不能作为业务套件通过。仅处理已识别的系统键盘引导，不泛化关闭弹窗

保存以持久结果、精确金额、撤销可用及停止后的 SQLite 回读为准；连续保存不丢另一类型草稿，编辑只改变约定对象/字段并正确更新版本及搜索键。截图和短暂成功提示不代替持久化

### 草稿、偏好与模板

先选 [personalState.spec.ts](../../app/src/data/personal/personalState.spec.ts)、[useLedgerDraft.spec.ts](../../app/src/composables/useLedgerDraft.spec.ts) 和 [preferences.spec.ts](../../app/src/stores/preferences.spec.ts)；原生 testOfflinePersonalState 复用 [personalScenarios](../../app/test-support/personalScenarios.ts)

双类型草稿须保护最新输入，每轮失败续写有界，旧防抖不能额外写入；连续失败可重试，清除/换数据集后迟到任务不能复活。偏好保存/重置保护归属，模板只回填白名单、失效字段回退后复验，移除不误删其他模板或来源

页面按影响选 `template-cycle`、`draft-relaunch` 或组合 `personal-cycle`；金额替换可单选 test22PrepareDualDrafts，再按需要补重启链。实际输入须完整替换，不能用 JS/改库代替；只读核对双草稿、模板/偏好及来源账目未被额外改写

具体前置由选择器带入，不重复无关模板或调整场景

### 退款报销与回收站

先选 [lifecycleService.spec.ts](../../app/src/data/entries/lifecycleService.spec.ts) 及 [cleanupLifecycle.spec.ts](../../app/src/platform/cleanupLifecycle.spec.ts)，原生选 testOfflineAdjustmentLifecycle；页面选 `lifecycle-cycle` 或 list 中对应小场景

累计退款/报销、幂等、原支出删除/恢复、关联永久删除及过期清理须联动正确

清理验证前台资格、DOM/原生乱序、时钟保护、有界批次及中断续作；最终状态落盘失败仍刷新已提交结果，部分失败进度真实，主失败与补偿原因保留。同态通知不增加草稿重试，旧回执/到期回调不能结束新后台窗口。生命周期数值与时钟口径引用系统机制，不在此另定义

### 明细查询与搜索

先选 [ledgerQuery.spec.ts](../../app/src/data/entries/ledgerQuery.spec.ts)、[useIncrementalLedgerQuery.spec.ts](../../app/src/composables/useIncrementalLedgerQuery.spec.ts) 和 [GlobalLedgerSearch.spec.ts](../../app/src/components/GlobalLedgerSearch.spec.ts)；原生 testOfflineLedgerQuery

核对组合条件、20 笔稳定游标分页、跨午夜有界重建、空页/刷新失败保留适用列表、编辑返回深度及滚动位置，旧响应和销毁/取消重入不启动读取或覆盖结果

页面 `query-cycle` 覆盖查询/筛选/编辑返回；`query-input` 只覆盖真实输入与粘贴的 200 个 Unicode 码点及第 201 个拒绝，不能以 DOM 组合事件回归冒充原生键盘/剪贴板实测

输入及精确回读前均须确认真实焦点与键盘就绪；超限字符必须实际发送，不能把未送达当作拒绝。清除、条件替换和离页取消旧防抖；输入法取消或超限回退只恢复一次未提交合法搜索，已提交值不重发。仅调度逻辑变更可复用范围匹配的原生结果

### 导出、完整备份与清空

先选 [dataManagement.spec.ts](../../app/src/data/management/dataManagement.spec.ts) 及导出/草稿/前台/换库的实际消费者；原生选 testOfflineDataManagement、testDataFileSecurityAndSwitchRecovery

CSV 的筛选、精度、转义和公式防护须正确，真实查询计划命中导出索引；扫描量翻倍增长小于 2.5 倍，不能只查输出行数。备份须密码认证加密、完整且可升级，错误密码/篡改/截断拒绝；快照触发、七份轮换和残缺副本隔离不能阻塞健康主库

页面按风险选 `data-cycle`、`data-backup`、`data-restore`、`data-clear` 或 `data-restore-clear`，选择器携带备份/预览等必要前置。创建与恢复使用经真实系统输入并确认完整交付的一致合成口令；只回读长度，不输出口令

保存提示或文件头不能代替外部文件的认证、恢复和业务回读。原生文件面板就绪耗时计入本次观测，未就绪不得记为通过；不另开系统文件 App，不写个人 iCloud，不预写恢复或清空终态

换库须事先登记归属意图，取消/超时保留后在下一轮重置前核验真实终态；未知中间态、缺来源/外部文件或错数据集停止，不能卸载绕过。恢复核对全部对象、关系、偏好及草稿归属；清空逐项对照正式初始化的默认字典全字段与完整偏好，不能只计数

由 [testLedgerRecoveryFiles](../../app/ios/App/NativeTests/NativeSqliteTests.swift) 核对清空同时移除原始故障保全副本，另核对用户已保存的外部备份保留。校验失败不登记/覆盖回执、不消费意图、不改原数据，失败锁保留

具体协议见[结果与隔离机制](../architecture/ci-verification.md#机制测试隔离与分层准备)

### 内部快照与启动失败恢复

按[恢复机制](../architecture/architecture-decisions.md#机制备份快照与数据集切换)选 [ledgerDatabase.spec.ts](../../app/src/data/ledgerDatabase.spec.ts)、[dataManagement.spec.ts](../../app/src/data/management/dataManagement.spec.ts) 和 [DataManagementActions.spec.ts](../../app/src/components/DataManagementActions.spec.ts)；原生文件用例 testLedgerRecoveryFiles，页面分别选 test54InternalSnapshotRecovery / test55StartupSnapshotRecovery，不携带键盘或外部文件前置

正常/启动失败入口共用校验、预览、取消与确认恢复；失败后旧确认失效，重新校验可重试。预览计数按对应操作前夹具精确核对，完整流程保留前序样本，不能套用局部固定计数或从页面反推预期。恢复应产生新数据集，完整业务/偏好/双草稿保持，源快照及清单不改写；启动故障原字节须保全

故障只注入本轮已停止且归属核验的 App；未知终态不消费意图，原失败锁保留

### 总览与时间报表

先选 [reportQuery.spec.ts](../../app/src/data/reports/reportQuery.spec.ts)、[useReportData.spec.ts](../../app/src/composables/useReportData.spec.ts)、[ReportView.spec.ts](../../app/src/views/ReportView.spec.ts) 及 [dimensionReports.spec.ts](../../app/src/data/reports/dimensionReports.spec.ts)；原生分别选 testOfflineCoreReports / testOfflineDimensionReports

五种时间粒度的补零/累计、同比环比/历史覆盖、九类支出/五类收入、单位隔离和精确量价按[报表查询与聚合](../architecture/architecture-decisions.md#机制报表查询与聚合)验收

质量历史须检查实际生产 SQL 的查询计划与扫描工作量：命中历史索引、无重复候选扫描或临时排序；数据/候选商品翻倍 VM 指令增长小于 2.6 倍，增加窗外或无关噪声小于 1.1 倍。查询次数和小夹具不能代替扫描或容量证明

时间页面选 `report-cycle`；只定位总览/粒度可选 `report-overview-grains`、`report-grains` 或 list 中单例。报表及多维报表前置先复用本轮原生键盘就绪检查，再导航进入报表；不以其他运行曾出现键盘代替本轮准备

键盘前置等待真实搜索控件，仅通过原按钮关闭已确认的首次时钟基线提示，不自动忽略其他异常。资金渠道先点选真实可见的精确候选，未呈现时使用原搜索控件；两路均核对已应用的精确渠道及日期

日期和时段统一消费[绝对日期夹具](../../app/test-support/reportTouchFixture.json)，不取执行日/本月；先总览及日期准备，再两组粒度，编辑后再比较，不以参数顺序代替实际执行顺序

各粒度必须同时核对当前值、正确时段、可用下钻和合计/当期/累计精确金额，旧快照相同金额不得误过。总览流出与趋势净支出的符号按各自业务角色，不能混用；历史不足明确提示不可比较

多维页面选 `report-dimensions` 或对应支出/收入/质量小场景；`report-dimension-details` 只补频次、质量及五类收入，使用前须确认其他组已有当前有效结果。排行和下钻控件须实际可见、可触摸并核对真实组成条数及返回维度

所有下钻固定展示快照的绝对范围，返回保留条件/位置，过时响应及刷新失败不误启下钻。各组用独立夹具，停止后只读核对业务未被分析改写；不把多维结果混作时间粒度通过

## iOS 交互与容量复核

原生主题同步的局部入口为 `NativeTests/NativeSqliteTests/testIosStatusBarTheme`：核对系统明暗与 App 三种模式的组合、状态栏文字及原生背景与页面 token 一致，并确认手选主题不改写系统媒体查询

`ios-review` 核对六个个人页面及既有视口/方向下的名称、溢出、网络资源、原外壳、状态栏和文字大小通知；呈现按[响应式契约](../../DESIGN.md#8-响应式行为)实测

`ios-interaction` 覆盖横竖屏中文/数字键盘、保存可达/草稿保持及候选/原生日期；`ios-candidates` 只补后两项，保留真实前置。不能以英文输入替代中文组合输入，或仅凭 hittable 点击被固定栏遮挡的节点；横屏候选滚动须使用当前可见内容区，不能从屏外工具条发起手势

三例准备只捕获正式空基线，不预写草稿；单例通过原页面建立必要初值，不依赖前一例残留，组合中已有有效初值时直接复用。完成后业务未额外入账、字典/无关偏好未改、草稿属于原数据集。SQL 回读与每例真实触摸信号同时必需，封存、归属和外层终态完整；单例或组合均按实际选择校验

具体夹具/信号格式由 [ios_interaction.py](../../scripts/fixtures/ios_interaction.py)、[触摸用例](../../app/ios/App/UITests/DictionaryTouchTests.swift)及协议回归维护

### 模拟器容量与性能

容量使用 `scale-10000` / `scale-100000`，支持 -prepare/-native/-pages/-cold；-cold-01 至 -cold-05 仅作对应单例定位，不采常驻内存（RSS）、不拼接为完整规模

完整规模按准备→原生→页面→五次冷启动执行，独立 Capacity Bundle/Release 缓存，不替换普通 App；同轮源码/制品/设备/数据集及完整阶段、五份无重复样本、真实组合内存和外层成功共同证明完成。合法夹具复用不代替新测量，未知安装或旁路文件拒绝换库，提交前失败保留原库、提交后不回滚

| 项目 | 通过判据 |
| --- | --- |
| 原生/页面 | 经正式服务和实际页面等待本轮查询/渲染并回读精确值；服务耗时或旧快照不能冒充页面时间 |
| 冷启动 | 每例先停止 App，不预启动；五次独立样本，既有表单就绪业务判据从启动前独立采样。耗时超标按本表模拟器判据记录，Agent 任务时限及系统期限按[分类判据](#任务时限与耗时分类)处理，不另设程序级整轮截止 |
| 停止终态 | 正常退出或退出码 3 且明确 found nothing to terminate 才接纳已停止；其他退出/取消/超时及补偿异常保留失败 |
| 模拟器判据 | 按 [ios-simulator-performance.json](../../config/ios-simulator-performance.json)的可比环境和分规模上界重算，不自动接受当前数据为基线。两种规模的耗时超标均记 observed-over-target 并在任务结束告知；1 万条内存上界继续拦截，10 万条资源指标保留扩展观察；数据错误、崩溃、来源/隔离及报告缺失均拒绝 |
| 报告 | 原生/页面/冷启动及组合 RSS 指标齐全，样本和时间窗同源、有限、有序且位于实际阶段；源码/工具链/判据变化按输入规则失效，不向旧报告补字段或刷新摘要 |

夹具只在受管随机库构造，优化须保持原结构和约束；临时缓存须在成功或失败后恢复，并在业务测量前释放准备缓存页；收尾失败不能继续测量。保存超限时，从原日志的 `IOS_CAPACITY_SAVE_DIAGNOSTIC` 区分提交时未完成桥接、保存就绪和绘制收尾，诊断不替代正式耗时

模拟器原生服务 3 次、文件 1 次、页面当前各 1 次、冷启动 5 次，只作现有环境退化判定；自动化冷启动是保守上界，不套用真机绝对阈值或宣称 30 次统计精度。App 与唯一对应 WebContent 的 RSS 合计，不混其他任务；真实设备的文件保护、VoiceOver 和硬件行为未实测则保持未验证

严格真机容量验证（`device`）仅在另行要求时使用。NativeTests 和 DictionaryUITests 仍限模拟器运行。未执行真机量化不阻断默认开发、合并和交付

### 可选真机量化的材料与命令

可信 Mac 使用干净、真实签名的独立 Capacity Release 构建，在 iPhone 14 Pro Max / iOS 27.2.1 上采集同轮原件。设备或系统变化须先调整并验证校验口径，不改旧报告适配，不用模拟器材料替代

- 开启飞行模式，使用本机文件和同版本可重复生成的合成账本，记录日期跨度、关联对象和回收站比例
- 查询、筛选、保存和各类报表分别至少采样 30 次，取 P95，即 95% 样本不超过的耗时。冷启动、备份和恢复各测至少 5 次，取各自最大值。冷启动从进程退出状态开始，排除首次安装、结构升级和恢复
- 计时包含计算、持久化和结果呈现。备份与恢复还包含加解密、完整性检查、保护快照和最终回读，扣除人工输入密码或选择文件的等待时间
- 全程记录 App 与对应网页内容进程的合计常驻内存（RSS）峰值。按[真机判据](../../scripts/lib/ios-capacity.mjs)逐项核对目标，区分 1 万条常规指标与 10 万条扩展观测。超标须报告未达目标，不能因汇总允许告警就宣称达标

```bash
# 每种规模各有一次真实运行的来源回执、成功测试日志及端到端采集
node scripts/ios-capacity-report.mjs "$CAPACITY_RECEIPT" "$NATIVE_TEST_LOG" "$CAPACITY_REPORT" "$DEVICE_CAPTURE"
# 正式 App 的真实签名核验；不生成证书、不代做人工验收
npm run ci:ios-app -- signing-check --app "$SIGNED_APP" --candidate "$SIGNING_CANDIDATE_JSON" --output "$SIGNATURE_REPORT"
# 同源码 final、签名和两种规模原始材料的只读汇总
npm run ci:ios-app -- install-gate --input "$INSTALL_INPUT_JSON" --output "$INSTALL_REPORT"
```

变量均为本次私有材料路径，输出使用新路径，不覆盖旧报告。 此处 candidate 是严格签名/容量汇总的 CI 元数据，须核对字段与来源，不能直接假定 release:ios 的候选清单格式相同

输入契约如下；字段和格式校验分别见 [capacityReport](../../scripts/lib/ios-capacity.mjs)、[signing-check](../../scripts/ios-signing-check.mjs)及[安装汇总入口](../../scripts/ios-install-gate.mjs)

| 材料 | 必需来源与关联 |
| --- | --- |
| 容量来源回执与原始日志 | 同一次真实 Capacity 运行的 runId、源码/提交、制品、规模、设备及 Release/无调试器环境；日志须实际成功且只有一份原生观测 |
| DEVICE_CAPTURE | 原始页面/冷启动样本、逐项时间窗与组合内存，绑定上述运行及数据集；device 缺采集只能记 incomplete，不能以服务观测代替页面 |
| SIGNING_CANDIDATE_JSON | 与当前 CI sourceIdentity 一致的 `source`，以及 `configuration=Release`、`workingTree=false`、`debugger=false`、`appId`、`artifactHash`、`teamId`、`version`、`buildVersion`、`deviceId`；严格汇总另含 `capacityArtifactHash` 和 `measurementSourceHash`，正式 App 与容量包摘要分开 |
| INSTALL_INPUT_JSON | `ci`、`candidate`、`signature` 是上述同源码完整 final 的 ci-result.json、候选元数据及签名报告路径；`devices` 是两份规模材料 JSON 的路径数组，各文件内嵌原始 `receipt`、`observation`、`capture` 对象，不能直接替换成派生容量报告 |

signing-check 核对真实 App 字节、Bundle/版本/Team、证书/权限与描述文件设备授权及有效期；合成授权或仅编译不算通过

install-gate 重新对账 final 及原材料，要求两种规模同候选/设备/Team：两种规模耗时超标保留 observed-over-target 与告警，1 万条内存超标仍拒绝；缺项、混轮、Debug、错误签名/源码、稳定性及完整性错误均拒绝

该汇总不替代用户业务验收或正式 promote；付费签名及未执行的真机专项继续按真实状态记录

工具协议/隔离先选 [ios-capacity.test.mjs](../../scripts/tests/ios-capacity.test.mjs)、[ios-debug.test.mjs](../../scripts/tests/ios-debug.test.mjs)、[ios-measurement.test.mjs](../../scripts/tests/ios-measurement.test.mjs) 及对应 App 测试；只操作合成数据、使用原生命令替身并恢复平台注入，不能跳过守卫或改共享夹具/生产预算

初始化失败先分离准备与测试卡点，保留缓存，不重跑已过规模

## 提交与远端核验

### 本地提交、推送和合并

生产改动在候选前用[局部检查](#原生局部调试与完整验收)完成适用的自动验证。完整的 `verify:local` 还核对人工验收，安排在用户反馈登记后

先核对目标仓库、分支、基线和授权范围。只查本地状态用 `status:local`。配置公钥、发布回执或刷新核验、推送源码分别产生远端写入。授权只覆盖其中一项时，不推定其他操作也已获准

失败、中断或结果不明时先查[恢复步骤](#远端操作失败或中断)。下列命令按目的单独选择，不连续执行

```bash
npm run status:local
npm run verify:local
npm run push:local
```

#### 首次配置与 hook 核对

确认目标分支和远端登记权限后，在仓库根目录执行一次

```bash
npm run setup:local -- --base codex/offline-ios-app
```

首次设置需要 GitHub CLI 已登录并具有目标仓库变量读写权限。每位开发者使用独立钥匙串私钥，不能复制私钥。[setup](../../scripts/ios-local.mjs) 创建或复用本机身份，向仓库变量登记公钥，再安装本仓库受管 hooks，保留原 hooks，不改全局 Git

登记失败停止。安装中断时先核对公钥登记和本地激活状态，不能从一项成功推断另一项完成。密钥与仓库变量见[回执配置](../architecture/environment-configuration.md#ci-与本地回执配置)

按 [hook 安装器](../../scripts/lib/ios-local-hooks.mjs) 的登记只读核对本地激活状态

1. 用 `git rev-parse --path-format=absolute --git-common-dir` 定位 Git 公共目录，读取其下 `codex/local-gate.json`。核对 `base` 与目标分支一致，且没有未完成的 `hookActivation`
2. 在仓库根目录用 `git config --path --get core.hooksPath` 读取生效路径。解析为绝对路径后应与登记的 `hooksPath` 一致，并指向公共目录下真实的 `codex/hooks-*` 目录
3. 目录文件名集合和逐文件内容须与 `hooksState` 完全一致，每项均为可执行的普通文件。确认 `pre-commit`、`post-commit`、`pre-push` 分别转发到本仓库 `.githooks/` 下对应的可执行入口

缺项、路径不符或切换未完成时保留现场，先核对归属和中断原因，不覆盖外部改动。重新运行 `setup:local` 会写入远端，不能用作只读检查

#### 提交与推送各阶段

| 时点 | 执行动作 |
| --- | --- |
| 开发 | 单文件/单用例/小场景；保存文件、启动服务不自动全跑 |
| pre-commit | 轻量校验暂存配置的合法性及固定完整范围下限，串联原 hook，不启动原生专项；允许保存待验提交 |
| post-commit | 更新本提交待验清单，不运行测试/原生工具链，不把待验记通过 |
| status:local | 按本地已有的远端跟踪基线核对签名深核缓存及必要的人工验收记录。缓存缺失或失效时专项显示尚未核对，不判为漏测。不拉取基线、不扫描全部历史、不执行测试，也不检查 hook 激活或完整性 |
| verify:local | 显式核对并补缺失/失效专项；复用当前有效深核缓存，无缓存时只核对所需范围。UI 部分有效时分别列业务缺项与准备缺项，不自动重跑整套；核对必要人工验收后，工作区干净时准备推送快验，按需发布签名回执并刷新匹配的已有 PR 核验，不推送源码 |
| push:local | 仅在功能分支执行。先核对必需结果和人工验收，按需发布签名回执、准备快验，再实际推送有更新的源码分支。核验失败也可能发布失败回执，不能据此判定源码已推送。文档参与执行输入时仍按该范围重验，见[本地准备](../architecture/ci-verification.md#本地准备与签名回执) |
| pre-push | 核对当前提交/基线、目标、环境及准备材料有效性；缺失或失效立即拒绝并提示 push:local，不在 Git 连接内深扫或启动测试。仅本回执 notes-only 发布豁免自身引用，混合或错误远端不豁免 |
| PR/合并 | `CI common result` 与 `Local evidence result` 均须成功，分支保持最新；合并不自动重跑本地门禁。远端绿色不能替代设备或人工结论 |

`missingPreparation` 单独列出编译等前置缺口，不把它扩散为业务用例重测。`missingCases` 是当前缺少可消费证明，不表示从未测过；回查执行前登记、实际日志与终态后，才能判断历史执行及当前复用资格

首次创建 PR 或推送新提交由 PR 事件触发双门禁；同提交重新签发时，工具刷新 head/base 均匹配的已有 PR 元数据；已有 PR 仍指向旧提交时不刷新旧结果。仅在已获源码推送授权时推送新提交，由 `synchronize` 事件触发核验。请求受理不代表通过，合并前仍核验实际双门禁终态

#### 远端操作失败或中断

先只读核对目标仓库、分支、提交和基线，再查远端分支实际指向、已发布的签名回执、对应 PR 的核验请求及运行结果。`status:local` 只能说明本地缓存状态。没有新依据不重复操作，无法确认副作用时保留现场并报告待核实项

| 已核实的状态 | 可继续的操作 |
| --- | --- |
| 只获准查看状态 | 保持只读，不执行会登记公钥、发布回执、派发工作流或推送源码的命令 |
| 首次配置中断 | 按[首次配置与 hook 核对](#首次配置与-hook-核对)检查远端登记与本地激活情况，定位缺口后仅在原登记授权内恢复 |
| 仅核验或签发失败 | 在已获准发布回执和刷新核验的范围内，修复原因后用 `verify:local` 补缺。不能改用 `push:local` 推送源码 |
| 回执已发布，匹配提交的 PR 核验未启动 | 先排除已有排队或运行中的请求。确认需要补发且已获授权时，按[远端触发与对账](#远端触发与对账)只刷新核验，跟踪双门禁终态 |
| 源码推送中断 | 远端已是目标提交时直接核对后续状态。确实缺少提交且推送授权覆盖全部待发送内容时，排除故障后才用 `push:local`。远端分叉、基线或身份改变时重新核对和准备，不因非快进或修改提交自动强推 |

有效结果不重测。请求已受理但缓存尚未发布时，重试可能重复远端只读核验。纯说明或工具变更没有本地必需项时，不额外要求原生工具链或干净工作区。保留原件、签名记录和失败锁，见[缓存与刷新机制](../architecture/ci-verification.md#本地准备与签名回执)

### 远端触发与对账

核验可信工作流的依赖前置时，确认仅安装可信基线 App 锁文件中的依赖；不安装 PR 依赖、不执行依赖安装脚本或启动设备。解析器缺失先修准备顺序，不能缩小范围或刷新摘要放行

#### 常规检查与依赖审计

[offline-ios](../../.github/workflows/offline-ios.yml)在 PR opened/synchronize/reopened/ready_for_review/edited 时自动执行常规，包含更换目标分支后重新规划；同一 PR 新运行取消旧运行，取消不算通过

没有 PR 的普通分支 push 和普通标签不触发；手动及专用 ios-ci 标签只开放上述远端范围。完整、恢复和容量只在本地。依赖审计默认分支每天 UTC 21:17（北京时间次日 05:17）执行，也可显式请求；漏洞失败，网络/服务错误记受阻，不自动升级、接受风险、豁免或无限重试

审计使用独立 `audit` 组执行及归档；受阻时只重跑该组和汇总，不重跑已通过的 Linux/macOS。审计只核对锁定 npm/Swift 项，不保证操作系统或全部代码无漏洞

#### 可信核验与手动刷新

[local-evidence](../../.github/workflows/local-evidence.yml)从受保护基线只读核验 PR 本地及必要人工元数据并发布独立状态，不执行 PR 代码。可信基线与候选要求取并集，候选不能降低自身要求

更换基线或修改选择器后沿所有消费入口核对，未知/缺源/不能证明的影响保守保留；纯测试、说明与无关依赖不因此扩大原生或 UI。机器策略变化在远端基线生效前保留待验

可信基线尚不识别新增套件类型或结果协议时，先通过工具能力 PR 更新读取/执行能力及回归，暂不激活新登记；能力合入后再启用登记和选测，功能 PR 使用更新后的基线。不得让功能 PR 自己豁免旧基线要求或让未知类型静默通过

公开仓库的自动可信核验由仓库 `Settings → Actions → Policies` 中的定向事件策略允许：仅匹配 `.github/workflows/local-evidence.yml`，启用 `pull_request_target` 和保留的 `workflow_dispatch`，不改变其他工作流或令牌权限

创建/更新 PR 自动产生可信门禁；策略及触发故障须明确报告，不静默切换备用入口。手动入口用于同提交记录刷新或明确请求的故障恢复，只核验元数据、不重复本地测试；读取型 `Verify PR local receipt` 不能替代 `Local evidence result`

后续修改仓库安全策略仍须取得授权，配置机制见 [GitHub 官方说明](https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution)

```bash
gh workflow run local-evidence.yml --ref codex/offline-ios-app -f pr_number="$PR_NUMBER"
```

选测与输入协议见[常规检查选测](../architecture/ci-verification.md#常规检查选测)及[执行输入](../architecture/ci-verification.md#机制执行输入与场景依赖)。本地执行命令见[计划执行](#执行计划)，结果按[对账与汇总](#结果汇总与发布消费)核验

## 发布验证

出包协议回归入口 [ios-release.test.mjs](../../scripts/tests/ios-release.test.mjs)，版本/签名机制见[发布专题](../architecture/release-architecture.md)，命令见 [README](../../README.md#版本与候选出包)

验证同轮/下一轮、占号冲突写入前拒绝、原配置/旧制品保持、中断/并发、真实双门禁及 release/final 原件关联；App/IPA 分别核验，归档文件集合及字节不可被篡改、补缺或覆盖

工具替身不证明真实签名/安装；安装兼容及容量专项按[安装兼容与容量验收](#安装兼容与容量验收)执行，未执行项保持未验证

发布协议夹具固定历史版本起点并同步所有版本消费方，不继承仓库当前发布轮；依赖选测的版本变更须相对实际输入构造真实差异，避免发布递增后测试失效

出包环境回归核对自动选择、显式路径及已有系统选择下的预检/子步骤一致性，以及失败退出后的环境隔离和原始失败保留；使用合成制品与受控外部命令，不要求重新签名、安装或运行模拟器

审计恢复回归须同时证明新完整执行能承接归属及时间可核对的已结束旧终态，较新失败/取消、未完成和错误归属仍阻断复用；历史成功的复用另按[审计输入与失败屏障](../architecture/ci-verification.md#机制统一规划与可信远端)核验

### 安装兼容与容量验收

原延期的有数据覆盖升级、独立新装及性能容量汇总均采用隔离模拟器验收，不要求另行真机验收。普通新生产候选的人工真机验收规则仍按[设备选择](#离线-app-设备选择)执行；付费签名的真实出包与授权核验不能由模拟器替代，继续单独保留待办

| 专项 | 操作与完成判据 |
| --- | --- |
| 有数据覆盖升级 | 使用可核实版本和来源的旧、新模拟器 App，同 Bundle 保留容器覆盖安装。升级前保存完整清单与可恢复副本；升级后及重开后核对账目及关联、用户修改的字典、模板、偏好、双类型草稿、回收站和内部快照，稳定 ID、精确值及归属保持，且能继续写入。不能用空账本覆盖或只改版本标签代替真实升级 |
| 独立新装 | 在无既有 App 数据的独立受管模拟器安装目标包，经正式启动路径初始化；核对默认字典、完整偏好、schema 与迁移记录、空账本和草稿状态，重开不重复初始化，并完成代表性收支保存和持久回读。不得卸载手机现有 App 来准备环境 |
| 性能容量与汇总 | 按[iOS 交互与容量复核](#ios-交互与容量复核)核验 1 万/10 万条完整模拟器报告、实际阶段、同源关联及既有失败屏障。复用当前有效原件，只补缺失或失效项；汇总不执行可选的严格 device install-gate，不把模拟器报告记作真机量化通过 |

记录实际包、设备、数据集与覆盖范围；范围变更本身不使未验证项通过。当前交付状态由 [README](../../README.md)维护，未执行的真机验证保持未验证。真实文件保护、硬件和付费签名等模拟器未覆盖能力不据此推定通过

## 结果汇总与发布消费

先按[发布范围选择](#发布范围选择)确定所需原件，再分别核对本地结果和归档资格

- **本地就绪**要求所选检查通过，相关新失败、取消或未完成须有其后开始的真实修复结果，见[公共失败屏障](../architecture/ci-verification.md#机制公共检查复用)。维护版 `releaseReady` 仅表示本地范围就绪。`remoteCommon` 列出远端责任，不计为本地已执行
- **归档**还须核对同一人工验收包、当前生产内容、签名、工具链及对应已合并 PR 的实际双门禁。归档时重验原件和后续失败，不能用 PR 旧成功解除本地失败。缺项单独补齐，不因归档重跑整组常规或连接手机。命令见 [README](../../README.md#版本与候选出包)

已有所选专项完整有效时，用 `assemble-release` 汇总维护版，或 `assemble-final` 汇总固定集中验收；每个套件须唯一来源。两者只核验与复制原件，保留实际时间、平台和组终态，不执行测试，不补写旧计划或用失败组回退到旧成功。失败先定位原件或未修复目标，仅补实际缺口

只有显式 `final` 完整通过才取得 `completeCandidate`

有状态组（如合并取消/确认/重开、收支组合、iOS 交互）须单次执行完整通过并真实回读；不能把多轮局部成功拼成通过。共享基线、数据集归属及外层终态继续检查。失败按目标隔离：无关完整专项失败不阻塞另一专项，相关新失败、取消或未完成仍拦旧成功；局部通过不抹掉原完整失败锁

历史公共前置及触摸检查点按[只读历史核验](../architecture/ci-verification.md#完整结果接入与历史来源)复用，不要求恢复已回收构建缓存；这不证明当前常规检查，也不能用于实际续验。已审定封装过渡仍须核对原冻结摘要、原件及后续失败，未知变化拒绝兼容

完整触摸后的 UI 专项失败须由其后实际开始并完整通过的同专项承接，按[结果屏障](../architecture/ci-verification.md#完整结果接入与历史来源)核验并保留来源；不改变旧完整触摸时间、范围或完整/恢复专项复验要求

```bash
# 变量来自各次实际输出的结果目录；COMMON_CI 为 common 范围，HISTORY_CI 为 secrets-history
npm run ci:ios-app -- assemble-final --results "$FINAL_DIRECTORY" \
  --from "$COMMON_CI" --from "$NATIVE_CI" --from "$TOUCH_CI" \
  --from "$SCALE_10000_CI" --from "$SCALE_100000_CI" --from "$HISTORY_CI"
```

维护发布也可逐组执行新计划；已有有效完整来源时使用下列汇总，不混入同名重复来源：

```bash
npm run ci:ios-app -- plan release
# 使用实际计划输出，执行缺失组或逐套件补验后汇总；下面变量均为实际结果目录
npm run ci:ios-app -- assemble-release --results "$RELEASE_CHECKS" \
  --from "$LOCAL_CASES_CI" --from "$LIFECYCLE_CI" --from "$AUDIT_CI" --from "$HISTORY_CI"
```

完整触摸可用已通过的同输入公共工程结果作为 `--from` 与 `--common-from`，避免重复公共检查；执行完成后登记原件，原生完整登记沿用原参考计划。登记、汇总和发布仍检查后续失败，不修改原报告或刷新执行摘要

```bash
npm run ci:ios-app -- register --results "$TOUCH_CI" \
  --input "$COMMON_CI" --from "$TOUCH_FULL_RESULT"
```

`native-sqlite` 完整流程已覆盖三阶段成对中断，和 recovery 同时命中时按固定语义归并。独立恢复失败/取消/未完成仍要求其后开始的完整原生验证；所有消费入口同判据，不因归并省略原失败。完整前置及复验限制继续适用

result 必须对账计划、实际套件/用例、阶段、原始日志、平台、源码、范围及同一 attempt，失败/取消/TODO/空执行/缺报告/非法跳过/篡改均拒绝；组收尾和外层终态也须成功。Linux 只接受登记的精确 macOS 专用 SKIP 名称及数量，macOS 不允许跳过

独立恢复、公共检查及局部目标的新失败不能被旧成功覆盖。套件报告未生成时仍保留入口/阶段日志；仅 final 全部必需项及清理成功才能称完整候选

App 覆盖率随同次全量测试采集，原件及当前源码清单、计数和映射必须完整；真实零覆盖保留，整轮无执行点不能伪装 100%，目前不设虚构百分比门槛。不同平台不共用结论。原始公共来源可在同计划同平台重读后复用，不共享设备业务阶段

## 变更维护与验证

套件登记/分流改变时，定向核对 ios-ci、ios-delivery、ios-retired-styles、ios-scope 和 ios-verification 的实际消费断言

进程协议回归覆盖正常/短宽限取消、监听失效必须失败、嵌套/补偿及外层先强杀、故障注入仅命中目标阶段、归属隔离与快照失败；就绪后取消，以独立单调截止避免等待执行超时冒充取消，主因和清理异常同时保留，生产预算不变。工具回归不证明真实模拟器或页面通过

Swift 用例选测调整运行 [ios-swift-selection.test.mjs](../../scripts/tests/ios-swift-selection.test.mjs)，并联查 ios-measurement 的结果复用与失败屏障回归：无关文本不得建立调用依赖，真实及未知影响不得漏选；选测变化不刷新执行摘要或原报告

机制见[场景依赖](../architecture/ci-verification.md#机制执行输入与场景依赖)

独立执行的虚拟时钟和受控进程夹具须隔离外部进程域；精确预算断言同时控制单调时钟和墙钟，触发超时时推进相应虚拟时间，不只缩短定时器。测试系统期限或父进程取消时显式注入对应上下文，普通子命令不继承已退役的整轮倒计时

生产子命令继续登记受管进程归属；执行环境相关改动须覆盖嵌套取消、补偿清理及真实宿主的放行器选择，不能只验证裸终端或 SDK 平台伪装场景

### 验证机制维护约束

本节统一约束结果复用、专项登记、选测和失败处理；代码机制见 [CI 专题](../architecture/ci-verification.md#机制执行输入与场景依赖)，不另建兼容清单或审批脚本

- **历史兼容只维护已有授权边界。** 不为让旧报告继续通过而新增历史版本分支、摘要别名或来源投影，不刷新固定摘要、改原报告或扩展接纳条件。当前输入不再满足时，只补本次必要检查；协议含义变化走明确的新协议。删除旧读取能力前核对仍有效的交付、报告和失败引用。确需改变本约束须显式说明规则变更，不能混入日常修复
- **套件按独立执行边界划分。** 只有平台、环境、资源、执行频率或恢复边界确实独立才新增套件；先说明现有入口不能承接的原因，复用相同前置和已有覆盖。不按功能数量拆套件，不用固定套件数量上限代替必要性判断
- **范围变化同时证明不漏验、不扩散。** 新增或修改影响路径、共享依赖及失效条件时，补“应命中、应失效”和“无关不命中、仍可复用”的回归；保留相关新失败、基线、归属、原件和双门禁；普通开发、PR、安装和维护归档不隐式升级为 `final`

| 事项 | 自动检查可以拦截 | 需要审查的项目条件 |
| --- | --- | --- |
| 历史兼容 | 当前局部协议只接纳精确输入；已有历史材料、失败及来源校验；对应正反例退化 | 是否新增了历史分支、别名或扩大旧例外，是否误改固定材料 |
| 套件登记 | 非法/重复/缺失登记、错误平台、实际目标遗漏及不完整报告 | 新套件是否必要，能否加入现有入口，是否重复前置或覆盖 |
| 选测与复用 | 已覆盖场景的命中/不命中、失效/复用及新失败回归，计划与结果对账、固定完整下限和可信基线要求 | 新需求的真实依赖、风险与完整复核必要性 |

修改验证机制的 PR 说明应给出改动依据、受影响与明确不受影响的范围、执行频率和预期额外成本，并关联定向回归。审查套件边界、执行成本及失败屏障的消费变化。这项说明限于机制变更，不要求普通业务 PR 新建过程文档

### 离线 App

| 变更 | 同步维护与验收重点 |
| --- | --- |
| 页面、主题、共享组件与响应式 | [页面登记](../../DESIGN.md#9-页面登记索引)与实际使用方；四态、可达、方向、键盘、焦点与动态效果。先组件/契约，呈现变化再实测受影响页面 |
| 默认字典、偏好、草稿与模板 | 稳定 ID、版本及本地契约；新装按当前 seed 初始化，存量升级仅由迁移补缺且保护用户值，具体边界见[初始化与升级规则](../architecture/architecture-decisions.md#机制原生数据连接与迁移)，验证恢复/重置/重试、失效回退及数据集隔离 |
| 金额、SQL、索引与迁移 | 精确十进制、上海日历及真实查询计划；旧结构/算法冻结、事务/履历回滚、重跑和配置保护。按桥接/文件风险补原生 |
| 保存、调整、生命周期与查询 | 幂等、冲突、撤销、累计、分页/取消/旧响应及上下游；通过真实入口回读终态 |
| 导出、备份、恢复和清空 | 格式与版本、密码/完整性、快照、文件补偿、数据集和取消；未知终态拒绝重置，不用卸载解决 |
| CI/测试/本机清理与发布脚本 | 登记、输入、失败屏障、平台、报告和资源归属；改消费协议重读原件，不补字段或刷新摘要追认旧成功 |
| Capacitor CLI 的归档依赖 | 先执行 [CLI 模板解包回归](../../scripts/tests/ios-capacitor-template.test.mjs)及依赖审计，再核对随包构建/原生同步；手机业务验收按生产输入判定，不由开发工具版本变化直接触发 |
| 新测试或专项 | 按[验证机制维护约束](#验证机制维护约束)判断新增必要性；优先领域单测，原生桥/文件边界再补 hosted XCTest，实际触摸/系统呈现再补 XCUITest，批量查询/写入风险补容量判据 |
