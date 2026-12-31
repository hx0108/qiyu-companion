# 产品文档中心

[项目首页](../../README.md) · [产品决策](decisions.md) · [界面图集](../screenshots/README.md) · [版本状态](../../development/CURRENT_PRODUCT_STATUS.md) · [工程文档](../README.md)

想了解栖语的核心体验，可以先看[一个角色怎样接续上次的对话](decisions.md#主动提起与主动查询)，再看[同一个角色怎样进入剧场](decisions.md#停止之后)。下表将每项需求、技术方案和可复核的行为放在一起。

## 产品与实现

| 范围 | 产品需求 | 技术方案 | 对应实现或验证 |
| --- | --- | --- | --- |
| 国内邮箱站 | [栖语 V1.3](cn/栖语PRD_v1.3.md) | [技术设计 V1](cn/栖语技术设计文档_v1.md) | [API 契约](../../contracts/openapi.yaml) |
| 国内角色创建 | [创建与试聊 V3](roles/PRD.md) | [技术实现](roles/技术实现方案.md) · [开发对接](roles/开发对接.md) | [试聊、确认与撤回](../../apps/api/test/role-creation-http.test.js) |
| 国内长期记忆 | [记忆 V4.1](memory/栖语记忆系统%20V4.1%20产品需求文档.md) | [技术实施](memory/栖语记忆系统%20V4.1%20技术实施方案.md) | [使用限制与清除](../../apps/api/test/memory-v41-controls.test.js) |
| 国内剧场 | [三部故事与存档](theatre/国内版_PRD.md) | [剧情演绎](theatre/国内版_技术实施方案.md) | [开局、停止与分支](../../apps/api/test/story-v2.test.js) |
| 沙特站 | [中东版 v0.3](sa/栖语海外版_中东优先_PRD_v0.3.md) | [技术实施](sa/栖语海外版_中东优先_技术实施方案_v0.3.md) | [双语站工程](../../markets/me-sa/README.md) |
| 沙特剧场 | [星图与书店](theatre/中东版_PRD.md) | [双语剧情演绎](theatre/中东版_技术实施方案.md) | [路径与结局](../../markets/me-sa/test/story-graph.test.mjs) |
| 国内数据分析 | [行为与订阅埋点](analytics/栖语用户行为与订阅埋点方案.md) | [D30 计算](../../apps/api/scripts/run-continuity-d30-report.js) | [实验回放](../../apps/api/test/continuity-d30-report.test.js) |

## 怎样读版本号

- **国内版**的主 PRD 记录产品定位和早期假设。多角色、记忆和剧场各自演进。查具体交互时，先看该专项文档开头的更新说明。
- **沙特版**的 v0.3 记录早期文字体验范围。后续剧场入口、语言方向和存档规则见沙特剧场文档。国内记忆方案不直接适用。
- **版本状态**区分发布包、仓库候选和体验工程。文档中的目标值、收费设计和验收门槛不可当作用户结果。[验证记录](../verification-2026-12-31.md)列出本机与 CI 覆盖范围。

## 设计依据与研究

| 想了解的问题 | 资料 |
| --- | --- |
| 最初如何判断能否实现长期陪伴？ | [可行性分析](cn/栖语可行性分析_v1.md) · [六项能力实施方案](cn/栖语陪伴_六项能力实施方案_v1.0.md) |
| 单角色相处如何扩展到多人互动？ | [三角色与互动玩法方案](roles/栖语三角色与互动玩法产品设计及实施方案_v0.1.md) · [小客厅截图](../screenshots/cn/room.png) |
| 两个市场怎样组织导航和视觉层级？ | [设计规范](../design/DESIGN.md) · [中英阿界面对照](../screenshots/README.md) |
| 如何安排后续用户研究？ | [研究执行方案](../research/03_真实用户验证执行包.md) · [空白记录模板](../research/03A_U0筛选与研究数据模板.csv) |

<details>
<summary>历史版本 · 记忆 V3.1、V4.0 与中东版 v0.1、v0.2</summary>

| 专项 | 版本 | 产品 | 工程 |
| --- | --- | --- | --- |
| 国内记忆 | V3.1 | [需求](memory/archive/栖语记忆系统%20V3.1%20产品需求文档.md) | [技术方案](memory/archive/栖语记忆系统%20V3.1%20技术实施方案.md) |
| 国内记忆 | V4.0 | [需求](memory/archive/栖语记忆系统%20V4.0%20产品需求文档.md) | [技术方案](memory/archive/栖语记忆系统%20V4.0%20技术实施方案.md) |
| 中东版 | v0.1 | [需求](sa/archive/栖语海外版_中东优先_PRD_v0.1.md) | [技术方案](sa/archive/栖语海外版_中东优先_技术实施方案_v0.1.md) |
| 中东版 | v0.2 | [需求](sa/archive/栖语海外版_中东优先_PRD_v0.2.md) | [技术方案](sa/archive/栖语海外版_中东优先_技术实施方案_v0.2.md) |

</details>
