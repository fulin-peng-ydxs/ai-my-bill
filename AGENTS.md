# 我的账单项目 AI 协作说明

## 适用范围与事实源

本文件约束整个仓库；子目录如新增 AGENTS.md，按就近且更具体规则执行。

- 业务以已确认需求及用户后续变更为准；归档不取消未被明确变更的业务约束。当前实现、契约与历史依据有冲突时回查确认来源，不以代码缺失删除需求；历史材料从[文档索引](agent-works/README.md#历史归档)定位。
- UI 任务读取 [DESIGN.md](DESIGN.md) 的相关契约。本地数据契约由 [ledgerContracts.d.ts](app/src/domain/ledgerContracts.d.ts) 与真实服务共同维护。
- 当前实现机制见[技术架构](agent-works/README.md#技术架构)，变量与加载规则见[环境架构](agent-works/architecture/environment-configuration.md)。
- [README](README.md)负责使用入口，[文档索引](agent-works/README.md)负责目录归属；CLAUDE只链接本文件，不重复规则。

## 代码与文档定位

| 位置 | 职责/修改边界 |
|---|---|
| app/src、app/ios | 离线 iPhone 页面、本地业务/数据管理、原生 SQLite 与 Xcode 工程；当前机制见总体架构 |
| app/native-tests、app/test-support、app/ios/App/NativeTests、app/ios/App/UITests | Node SQLite 辅助、共享数据场景、hosted XCTest 探针及外部 XCUITest；测试资源不进入生产 App |
| scripts、config/ios-ci.json、.github/workflows | 本地工具、套件登记、常规检查与可信回执 |
| agent-works | architecture 放当前技术事实，testing 放验证规范；归档及退役材料由文档索引定位 |
| .local、node_modules、app/dist、app/.native-test、app/ios/App/CapApp-SPM | 本机私密数据、依赖和生成产物，不提交；SPM 生成适配通过脚本维护，Package.resolved 提交锁定 |

文档职责由[文档索引](agent-works/README.md)维护。初始开发资料不追加后续任务；用户要求保存后续过程文档时，放所属模块的本次改动子目录。

未获用户明确要求，不新建或追加需求、计划、验收、自审或过程文档；这不影响 README、架构、DESIGN 和本地契约的事实维护。

生成、借用或清理本地产物前，读取[本地产物保留](agent-works/testing/guide.md#本地产物保留与自动清理)；历史纳管、安装登记及续签收尾也按该专题执行。

本地运行资料按[环境配置](agent-works/architecture/environment-configuration.md)隔离：iOS 使用 `.local/ios/`，旧 `.local/web/` 与 `server/.local/web/` 只保留，不加载或清理；配置、数据库、日志、凭据及制品不得跨端共用，相对工作目录产生的 `.local` 同样分层。

## 工程与业务硬约束

- Node.js 24 LTS、Vue 3、Vite、TypeScript、Pinia、Vue Router；Capacitor、原生 SQLite 与 Xcode。具体版本以仓库配置为准。
- App 使用 Capacitor 与原生 SQLite，仅声明 iPhone、最低 iOS 27.0；随包运行，不配置远程入口，不用 Web/WASM/IndexedDB 替代原生账本。迁移保持原有页面布局、导航、组件与交互，围绕同一界面做必要 iPhone 适配。
- 一期不引入 Redis、消息队列、微服务、地图服务、账户余额或转账能力。新增技术方案或未明确的业务规则先形成可评估选项。
- 金额/数量用十进制精确类型，禁止二进制浮点处理业务金额；业务时间统一 Asia/Shanghai。
- 本地错误包含 code、message、字段错误、traceId 与 retryable；页面不得展示 SQL、堆栈或凭据。数据/错误契约变更同步真实服务、类型及调用者。
- App 后台任务必须幂等并明确作用域。
- 页面变更按 DESIGN 维护页面、组件登记及响应式契约；导出、恢复与清空按[数据管理机制](agent-works/architecture/architecture-decisions.md#机制备份快照与数据集切换)保持文件补偿及数据集隔离。
- secret、签名私钥、备份密码和真实数据不进入 Git、安装包或日志；生产包不得包含探针或测试写入口。

## 开发与验证

运行、工具链及签名安装命令见 [README](README.md)。改动按[开发验证规范](agent-works/testing/guide.md)选择检查；任务时限、耗时告警和失败处置按其中的[分类判据](agent-works/testing/guide.md#原生局部调试与完整验收)执行。

日常优先使用独立 iPhone 模拟器。生产改动推送前须取得对应候选的人工真机验收通过，由远端可信工作流核验；触发、豁免及结论复用统一按[设备选择](agent-works/testing/guide.md#离线-app-设备选择)执行。

任何真机操作结束或交给用户业务验收前，执行[真机操作收尾](agent-works/testing/guide.md#真机操作收尾)；AI 负责签名、安装与打开就绪，用户负责业务验收。
