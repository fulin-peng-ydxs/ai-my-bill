# 项目文档索引

| 入口 | 用途 |
| --- | --- |
| [README](../README.md) | 离线 App 使用、安装、开发/发布命令与当前交付状态 |
| [AGENTS](../AGENTS.md) | 项目特有约束、目录边界及规则读取时机 |
| [DESIGN](../DESIGN.md) | 保留原页面的视觉、交互、组件与响应式契约 |
| [系统架构](architecture/architecture-decisions.md) | 模块关系、运行链路、本地账本与数据恢复机制 |
| [CI 与验证工具架构](architecture/ci-verification.md) | 规划、输入依赖、隔离缓存、可信结果与进程生命周期 |
| [版本与发布架构](architecture/release-architecture.md) | 版本分配、随包构建、签名候选与交付归档机制 |
| [环境配置](architecture/environment-configuration.md) | 工具链、测试配置、私密材料与证据位置 |
| [开发验证规范](testing/guide.md) | 局部验证、失败锁、模拟器与真机边界 |
| [CI 选测与维护](testing/guide.md#统一套件按需-ci-与最终验收) | 套件登记、触发/维护、公共检查复用、本地与远端双门禁及最终验收 |

## 技术架构

系统运行、验证工具和版本发布分别由上述专题维护；环境配置集中维护变量与加载规则，测试规范维护操作与验收判据。代码、迁移、锁文件及实际报告是事实依据。旧 Web、服务器部署与 OpenAPI 不再是当前工程入口。

## 历史归档

归档不取消未被明确变更的业务要求；历史通过不代表当前候选通过。原文中的旧命令和路径按当时版本解释，不对当前 App 执行；旧 `.local/<目录>` 资料已隔离到 `.local/web/`，后端原有资料保留于 server/.local/web，不为清理受控源码删除私密资料。

| 资料 | 保存内容 |
| --- | --- |
| [离线 App 开发计划](offline-ios-app/plan.md) | 原 T1—T17 改造与 0.1.0/build3 免费功能版交付；已归档，延期专项及必要历史保持原未验证状态 |
| [前置开发技术指引](offline-ios-app/pre-development-technical-guide.md) | 原样保存的改造评估；历史决定和执行状态由归档开发计划承接，不追加后续任务 |
| [初始开发资料](initial-development/README.md) | 历史需求、闭环、原型及验证原文 |
| [退役前源码与文档基线](https://github.com/fulin-peng-ydxs/ai-my-bill/tree/d152ea615d3c5e25df6dfbd250b342ef4ab790ed/) | 旧 Web、Java/PG、OpenAPI、部署案例、日志治理记录和归档相对链接的完整上下文；按此固定版本追溯，勿恢复当前服务 |

原技术指引中的历史绝对路径及归档原文中的退役相对路径保持不变。本仓库的退役路径从上述固定基线定位；外部 stock 项目等绝对路径按计划列明的来源解释，不能用本仓库同名文件替代。不为修链接改写原始指引或历史证据。凭据、证书私钥、真实账本及外部实例均不随源码退役删除。
