# 我的账单项目 AI 协作说明

## 适用范围与事实源

本文件约束整个仓库；子目录如新增 AGENTS.md，按就近且更具体规则执行

- 判断功能范围先读[离线账本的业务范围](agent-works/architecture/architecture-decisions.md#离线账本的业务范围)。追查旧决定时见[历史资料使用边界](README.md#业务依据与历史追溯)
- UI 任务读取 [DESIGN.md](DESIGN.md) 的相关契约。本地数据契约由 [ledgerContracts.d.ts](app/src/domain/ledgerContracts.d.ts) 与真实服务共同维护
- 当前实现机制见[文档导航](README.md#代码入口与文档导航)，变量与加载规则见[环境架构](agent-works/architecture/environment-configuration.md)
- [README](README.md)维护使用入口与文档职责；[CLAUDE](CLAUDE.md) 只链接本文件，不重复规则

## 代码与文档定位

目录职责见 [README 导航](README.md#代码入口与文档导航)。修改时遵守以下边界

- `app/native-tests`、`app/test-support`、原生 NativeTests 和 UITests 的测试资源不进入生产 App
- `.local`、`node_modules`、`app/dist`、`app/.native-test`、`app/ios/App/CapApp-SPM` 下的私密资料、依赖及生成物不提交。SPM 生成适配通过脚本维护，提交 Package.resolved 锁定依赖

未获用户明确要求，不新建或追加需求、计划、验收、自审或过程文档。获准保存的过程资料按[模块](agent-works/development-process/README.md)归入 `agent-works/development-process/{module-slug}/`，同一模块的独立变更再分 `{change-slug}/`

已归档正文保持原样

[项目入口](README.md)、[架构](agent-works/architecture/)、[设计规范](DESIGN.md)、[验证指南](agent-works/testing/guide.md)和[本地契约](app/src/domain/ledgerContracts.d.ts)随事实维护

生成、借用或清理本地产物前，读取[本地产物保留](agent-works/testing/guide.md#本地产物保留与自动清理)；历史纳管、安装登记及续签收尾也按该专题执行

本地运行资料按[环境配置](agent-works/architecture/environment-configuration.md)隔离：iOS 使用 `.local/ios/`，旧 `.local/web/` 与 `server/.local/web/` 只保留，不加载或清理；配置、数据库、日志、凭据及制品不得跨端共用，相对工作目录产生的 `.local` 同样分层

## 工程与业务硬约束

- Node.js 24 LTS、Vue 3、Vite、TypeScript、Pinia、Vue Router；Capacitor、原生 SQLite 与 Xcode。具体版本以仓库配置为准
- App 使用 Capacitor 与原生 SQLite，仅声明 iPhone、最低 iOS 27.0；随包运行，不配置远程入口，不用 Web/WASM/IndexedDB 替代原生账本。迁移保持原有页面布局、导航、组件与交互，围绕同一界面做必要 iPhone 适配
- 一期不引入 Redis、消息队列、微服务、地图服务、账户余额或转账能力
- 金额/数量用十进制精确类型，禁止二进制浮点处理业务金额；业务时间统一 Asia/Shanghai
- 本地错误由 [LocalError](app/src/domain/localError.ts) 定义，包含 code、message、字段错误、traceId 与 retryable；页面通过[错误归一化](app/src/api/errors.ts)消费
- 前后台任务的时钟保护、数据集及请求代次（generation）隔离见[生命周期机制](agent-works/architecture/architecture-decisions.md#机制调整回收站与前后台)
- 页面变更同步维护[页面登记](DESIGN.md#9-页面登记索引)、[组件清单](DESIGN.md#42-核心目标组件清单)及[响应式契约](DESIGN.md#8-响应式行为)；导出、恢复与清空按[数据管理机制](agent-works/architecture/architecture-decisions.md#机制备份快照与数据集切换)保持文件补偿及数据集隔离
- 表单、操作入口和反馈遵循[表单状态与校验时机](DESIGN.md#表单状态与校验时机)，按[交互状态验证矩阵](agent-works/testing/guide.md#交互状态验证矩阵)检查适用场景的可见结果、禁止出现的状态和写入副作用
- 生产包不得包含探针或测试写入口；本机签名与私密材料的位置见[环境配置](agent-works/architecture/environment-configuration.md)

## 开发与验证

运行、工具链及签名安装命令见 [README](README.md)

改动按[开发验证规范](agent-works/testing/guide.md)选择检查；任务时限与耗时告警按[任务时限与耗时分类](agent-works/testing/guide.md#任务时限与耗时分类)执行，失败处置与复验按[失败处理](agent-works/testing/guide.md#失败处理与复验资格)执行

开发先做局部验证，PR 核验必需专项。涉及远端写入时先核对[操作范围与授权](agent-works/testing/guide.md#本地提交推送和合并)，失败或中断按[恢复步骤](agent-works/testing/guide.md#远端操作失败或中断)处理

维护发布默认用 `release`，`final` 的适用条件见[发布范围选择](agent-works/testing/guide.md#发布范围选择)。归档须核验已合并 PR 的真实双门禁，不隐式构建、安装或重跑验收

按[补验材料](agent-works/testing/guide.md#结果复用与补验材料)和[发布消费](agent-works/testing/guide.md#结果汇总与发布消费)处理结果复用及相关新失败

历史兼容、专项新增和范围调整遵守[验证机制维护约束](agent-works/testing/guide.md#验证机制维护约束)

日常优先使用独立 iPhone 模拟器。生产改动推送前须取得对应候选的人工真机验收通过，由远端可信工作流核验；触发、豁免及结论复用统一按[设备选择](agent-works/testing/guide.md#离线-app-设备选择)执行

任何真机操作结束或交给用户业务验收前，执行[真机操作收尾](agent-works/testing/guide.md#真机操作收尾)；AI 负责签名、安装与打开就绪，用户负责业务验收
