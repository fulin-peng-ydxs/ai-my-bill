# 开发资料索引

这里按模块保留当时的决定、原型和验收证据。查当前行为用[离线账本的业务范围](../architecture/architecture-decisions.md#离线账本的业务范围)，查已交付版本用[交付与验证边界](../../README.md#当前交付与验证边界)

## 业务决定与历史证据

| 要追溯的内容 | 材料 | 适用边界 |
| --- | --- | --- |
| 原始需求范围和编号 | [初始需求](initial-development/requirement.md)和[确认记录](initial-development/requirement-closure.md) | 仅解释旧业务基线，联网、账号和管理端已退役 |
| 初始开发与验收 | [初始资料目录](initial-development/README.md)、[原型页面](initial-development/prototypes/)、[历史截图](initial-development/screenshot/) | 原型交互脚本和检查脚本仍在[原脚本目录](../initial-development/prototypes/)，历史检查只验证原型 |
| iPhone 离线范围和选择依据 | [离线改造计划](offline-ios-app/plan.md#s1决策事项与推进边界) | D01 至 D07 记录设备、签名、旧数据、备份、容量等当时决定，验收记录只覆盖对应版本 |
| 选型时的备选路线 | [前置技术指引](offline-ios-app/pre-development-technical-guide.md) | 原文及摘要对应归档整理前的版本，跨项目参考资料无需在本机准备 |

## 查阅冻结版本

标记为已归档的正文不再更新

目录调整前的跨目录链接按[迁移前仓库快照](https://github.com/fulin-peng-ydxs/ai-my-bill/tree/c99178ac717b77c002d251f70b798600531e1c54/agent-works)解析

- 打开[初始资料](https://github.com/fulin-peng-ydxs/ai-my-bill/blob/c99178ac717b77c002d251f70b798600531e1c54/agent-works/initial-development/README.md)查旧需求和验收记录
- 打开[离线计划](https://github.com/fulin-peng-ydxs/ai-my-bill/blob/c99178ac717b77c002d251f70b798600531e1c54/agent-works/offline-ios-app/plan.md)沿当时的代码和文档路径查证

旧服务设计见[退役前架构](https://github.com/fulin-peng-ydxs/ai-my-bill/tree/d152ea615d3c5e25df6dfbd250b342ef4ab790ed/agent-works/architecture)

历史个人路径、其他项目资料和本机临时证据可能不可用，不按这些路径启动服务或读取私有数据。查当前工程请从[项目导航](../../README.md#代码入口与文档导航)进入
