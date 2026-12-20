# 开发资料索引

这里按模块保存需求、决定、原型和验收记录。归档正文保持原样，记录只适用于当时的范围和版本，不能据此恢复已退役功能或判定新版本通过验收

当前功能以[离线账本的业务范围](../architecture/architecture-decisions.md#离线账本的业务范围)和用户后续确认为准，已交付版本及限制见[项目说明](../../README.md#当前交付与验证边界)

## 业务决定与历史证据

| 要追溯的内容 | 材料 | 适用边界 |
| --- | --- | --- |
| 原始需求范围和编号 | [初始需求](initial-development/requirement.md)和[确认记录](initial-development/requirement-closure.md) | 仅解释旧业务基线，联网、账号和管理端已退役 |
| 初始开发与验收 | [初始资料目录](initial-development/README.md)、[原型页面](initial-development/prototypes/)、[历史截图](initial-development/screenshot/) | 页面、样式、交互脚本和[原型检查](#运行初始原型检查)在同一目录 |
| iPhone 离线范围和选择依据 | [离线改造计划](offline-ios-app/plan.md#s1决策事项与推进边界) | D01 至 D07 记录设备、签名、旧数据、备份、容量等当时决定，验收记录只覆盖对应版本 |
| 选型时的备选路线 | [整理前原文](https://github.com/fulin-peng-ydxs/ai-my-bill/blob/6419b93961274002543661db6fd3a7df307aebd3/agent-works/offline-ios-app/pre-development-technical-guide.md) · [归档整理版](offline-ios-app/pre-development-technical-guide.md) | 核对离线计划中的 SHA-256 时使用整理前原文。归档整理版调整了标题和引用，适合本地查阅 |

## 交付与验收记录

| 版本 | 当时的验证范围 |
| --- | --- |
| 0.2.2/build6 | 免费签名 Release 包覆盖安装至 iPhone 14 Pro Max / iOS 27.2.1，用户确认图标、白天顶部背景和三种主题切换通过。维护发布所选本地检查和 [PR #42](https://github.com/fulin-peng-ydxs/ai-my-bill/pull/42) 双门禁通过，PR 已合并。交付沿用同一验收包，未重跑上一版的完整专项 |
| 0.2.1/build5 | 原生 SQLite、完整页面触摸、1 万条完整容量验收和 10 万条完整扩展观测均纳入 `final`，满足当时的模拟器性能判据。在隔离的 iPhone 14 Pro Max / iOS 27.0 模拟器上验证了有数据覆盖升级和独立新装，覆盖数据保留、继续写入、新装默认配置及收支持久化回读 |

## 运行初始原型检查

初始开发资料中的旧命令使用迁移前的目录。在[项目根目录](../../README.md#离线-ios-app-开发入口)使用项目指定的 Node 版本运行以下命令

```bash
node agent-works/development-process/initial-development/prototypes/design-contract.test.mjs
node agent-works/development-process/initial-development/prototypes/responsive-contract.test.mjs
node agent-works/development-process/initial-development/prototypes/business-contract.test.mjs
```

三项检查分别验证原型的设计、响应式布局和业务交互。输出 `OK` 仅表示对应的历史原型检查通过。部分配套截图只保存在本机，Git 检出不包含这些图片

## 查阅冻结版本

已归档正文保留迁移前的目录层级写法。本地打开时，指向项目根目录、架构、验证指南或源码的相对链接可能失效。要沿原链接查证，请从[迁移前仓库快照](https://github.com/fulin-peng-ydxs/ai-my-bill/tree/c99178ac717b77c002d251f70b798600531e1c54/agent-works)或下列固定版本进入

- 初始开发的[资料目录](https://github.com/fulin-peng-ydxs/ai-my-bill/blob/c99178ac717b77c002d251f70b798600531e1c54/agent-works/initial-development/README.md)、[需求](https://github.com/fulin-peng-ydxs/ai-my-bill/blob/c99178ac717b77c002d251f70b798600531e1c54/agent-works/initial-development/requirement.md)、[实施计划](https://github.com/fulin-peng-ydxs/ai-my-bill/blob/c99178ac717b77c002d251f70b798600531e1c54/agent-works/initial-development/plan.md)和[测试报告](https://github.com/fulin-peng-ydxs/ai-my-bill/blob/c99178ac717b77c002d251f70b798600531e1c54/agent-works/initial-development/test-report.md)
- 离线改造的[决定、实施计划与验收记录](https://github.com/fulin-peng-ydxs/ai-my-bill/blob/c99178ac717b77c002d251f70b798600531e1c54/agent-works/offline-ios-app/plan.md)

旧服务设计见[退役前架构](https://github.com/fulin-peng-ydxs/ai-my-bill/tree/d152ea615d3c5e25df6dfbd250b342ef4ab790ed/agent-works/architecture)

历史个人路径、其他项目资料和本机临时证据可能不可用，不按这些路径启动服务或读取私有数据。查当前工程请从[项目导航](../../README.md#代码入口与文档导航)进入
