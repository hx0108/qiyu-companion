# 国内版月卡开发范围

这里记录本地候选版本。开发数据库在 146 的基础上按顺序验证 [147](../../infra/postgres/migrations/147_cn_month_membership.sql)、[148](../../infra/postgres/migrations/148_cn_membership_usage.sql)、[149](../../infra/postgres/migrations/149_cn_manual_subscription_compat.sql) 和 [150](../../infra/postgres/migrations/150_cn_month_sales.sql)。使用前须核对已有库的迁移历史，避免覆盖原有订阅、撤回或用量记录。

[服务端](../../apps/api/src/production/cn-membership-http.js)检查售卖配置、账户资格、协议和额度。[合成回归](../../apps/api/test/cn-month-sales.test.js)使用本机内存数据库。个人体验包内的购买演示只作流程验证。未在本轮开通正式支付、真实交易或应用商店分发。
