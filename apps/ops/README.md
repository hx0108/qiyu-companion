# 栖语独立运营台（开发验证）

维护核对：2026-10-22。此应用是独立审核工具，不是杏桃用户端「我的」页面。[当前状态](../../development/CURRENT_PRODUCT_STATUS.md) 与 [运维手册](../../development/OPERATIONS_RUNBOOK.md) 是部署/验收入口；运营台截图不得包含真实令牌或用户正文。

该进程与用户 Web 分离，通过反向代理访问 API 的 `/internal/*` 审核接口。审核令牌仅保存在页面内存，不写 LocalStorage、SessionStorage、Cookie 或日志。年龄/权利决策、摘要与向量 DLQ 单次重放、人格发布状态机均调用既有服务端门禁；投诉、安全和删除异常保持只读。

```powershell
$env:QIYU_OPS_API_BASE_URL='http://127.0.0.1:4310'
node apps/ops/server.js
```

默认地址为 `http://127.0.0.1:4311`。开发令牌由 API 的 `QIYU_REVIEWER_TOKENS` 配置；内置令牌只用于本地测试。生产仍需独立域名、MFA、RBAC、审核员数据库会话和操作审计，当前开发台不得作为生产审核台部署。

## 产品数据看板

打开 [本地看板](http://127.0.0.1:4311/analytics)，导入只读报表命令生成的聚合 JSON。可一次选择多个统计窗口，分别查看封测体验和订阅沙箱。浏览器在页面内读取文件，运营台进程不读取报表、数据库或上传内容。

报表命令及数据库口径见 [用户行为与订阅埋点方案](../../docs/product/analytics/栖语用户行为与订阅埋点方案.md)。如使用 PowerShell，将命令输出通过 `Set-Content -Encoding utf8 <报表路径>` 保存为 UTF-8 JSON。请分别保存周窗口，体验入口和版本维度须等待对应数据源接入。
