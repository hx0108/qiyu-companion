# 栖语开发与验证文档

[项目首页](../README.md) · [产品文档中心](product/README.md) · [关键决策](product/decisions.md) · [版本状态](../development/CURRENT_PRODUCT_STATUS.md) · [中英阿图集](screenshots/README.md)

[个人决策与失败复盘](product/retrospective.md) · [沙特策略评测](ai-evaluation/samarna.md) · [记忆排序反例](ai-evaluation/recall.md) · [月卡测算](business/month-card.md) · [操作实录](screenshots/README.md#操作实录)

## 按工作内容查找

| 工作内容 | 入口 | 适用范围 |
| --- | --- | --- |
| 看产品取舍 | [产品策略](strategy/README.md) · [角色与记忆](product/decisions.md) · [双语首屏](product/samarna.md) | 从目标场景、备选方案和代价，追溯到交互、实现与验收。 |
| 看效果与业务验证 | [AI 评测](ai-evaluation/README.md) · [用户研究与指标](research/README.md) · [商业化](business/README.md) | 区分模型历史样本、可复跑的本地测试与待验证的业务假设。 |
| 查需求、交互与验收条件 | [产品文档中心](product/README.md) · [设计规范](design/DESIGN.md) | 国内、沙特分开维护。各专项同时列出需求与实现。 |
| 跑本地演示 | [启动命令](../README.md#本机体验) · [邀请演示 Web](../apps/web/README.md) · [沙特站](../markets/me-sa/README.md) | 使用合成数据。邀请演示和国内邮箱入口各有独立前端。 |
| 接入国内服务 | [API](../apps/api/README.md) · [OpenAPI](../contracts/openapi.yaml) · [邮箱站](../development/.email-release/candidate/apps/web/app.js) · [运营台](../apps/ops/README.md) | 核对精确路由、资格和同意状态。 |
| 查看沙特站 | [双语 Web](../markets/me-sa/web/) · [服务](../markets/me-sa/src/) · [数据迁移](../markets/me-sa/db/) · [测试](../markets/me-sa/test/) | 英语与阿语使用不同阅读方向。沙特站独立处理授权和用量。 |
| 查看移动端 | [国内体验工程](../apps/harmonyos/README.md) · [Samarna 体验工程](../markets/me-sa/harmonyos/README.md) | HarmonyOS 源码与本地验证范围。 |
| 核对测试和画面 | [双站验证](verification-2026-12-31.md) · [界面覆盖](qa-state-coverage.md) · [截图摘要](screenshots/gallery.json) · [持续集成](../.github/workflows/ci.yml) | 区分程序正确性、合成数据、设备表现与真实用户结果。 |
| 准备数据库变更 | [PostgreSQL](../infra/postgres/README.md) · [部署](../deploy/README.md) · [运维](../development/OPERATIONS_RUNBOOK.md) | 先核实迁移历史。保留新增数据、撤回记录与用量账本。 |

## 研究与设计档案

- [研究执行方案](research/03_真实用户验证执行包.md)和[记录模板](research/03A_U0筛选与研究数据模板.csv)用于准备验证。[授权清单](research/00_执行说明与授权清单.md)、[委托材料](research/01_外部法律意见委托包.md)和[状态记录](research/04_外部验证状态台账.md)保留当时进度，不能代替签发意见或用户研究结果。
- [杏桃交互原型](../designs/qiyu-apricot-gradient/README.md)与[晨光相簿](../designs/qiyu-memory-me/晨光相簿.html)记录了视觉演进。[历史设计检查](design/design-qa.md)和[状态映射](archive/v1.2-state-contracts.md)按原版本阅读。
- [评测基线](../development/eval/EVAL_BASELINE.md)与[2026 年 10 月验证](../development/eval/github-sync-2026-10-22.md)保留原始样本、环境和限制。历史文档中标明为本地资料的回执、报价与原始数据未随公开仓库分发。

## 维护约定

需求变化同步对应市场的 PRD 和验收用例，接口变化同步 OpenAPI 与调用方，界面变化更新设计规范、截图和视觉检查。发布状态记录在[版本页](../development/CURRENT_PRODUCT_STATUS.md)。请勿提交用户正文、凭据、签名文件或原始运行回执。

在仓库根目录运行 `node docs/check-links.cjs` 检查 Git 中的文档路径，运行 `node --test docs/screenshots/gallery.test.mjs` 检查双站图集。准备提交时可在完整克隆中运行 `node apps/api/scripts/verify-publication.js`，核对暂存内容、图集及历史截图。历史截图按[对应提交](https://github.com/hx0108/qiyu-companion/commit/5add034e01e45b5ada5a54e664a819ed60d9c702)的源码校验。
