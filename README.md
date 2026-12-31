# 栖语 Qiyu · Samarna سَمَرنا

[![CI](https://github.com/hx0108/qiyu-companion/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/hx0108/qiyu-companion/actions/workflows/ci.yml)　[71 秒产品实录](docs/screenshots/tour.mp4?raw=1) · [个人决策复盘](docs/product/retrospective.md) · [AI 评测](docs/ai-evaluation/README.md) · [月卡测算](docs/business/month-card.md) · [27 张截图](docs/screenshots/README.md) · [本机体验](#本机体验)

**用户约好下次继续改简历，又把这条回忆设为“不再主动问”。AI 还该记得吗？**

我选择保留进度。用户说“我回来了”时，不显示简历提醒。等用户明确说“继续改简历第一段”，角色才可以调用允许使用的上下文。[这条规则怎样验收](apps/api/test/memory-v41-controls.test.js#L53-L65)

栖语面向希望与同一角色长期相处的成年人。国内版支持试聊、日常陪伴、小客厅和互动剧场。沙特版 Samarna 支持阿拉伯语和英语，私聊与故事分别授权。

**作为 AI 产品经理，我独立负责产品全流程，使用 AI 辅助设计、开发与测试。** 我确定产品定位和功能优先级，定义模型行为，验收双站体验，设计国内月卡与验证方案。[产品策略与分工](docs/strategy/README.md)

| 我遇到的问题 | 我做的判断 | 复核依据 |
| --- | --- | --- |
| 沙特版新策略多通过 3 题，能用吗？ | 跨语记忆有改善，称谓却退步，还答应了配偶扮演请求。整版停止晋级。 | [83 道回归与 8 道新题](docs/ai-evaluation/samarna.md) |
| 为什么固定排序也能命中全部目标？ | 旧样本只有三条有效候选。重看第一位命中和干扰项，单看 Top-3 会漏掉错排。 | [记忆评测反例](docs/ai-evaluation/recall.md) |
| 换角色要重新买会员吗？19.90 元够用吗？ | 卡面跟随角色，权益属于账号。沙箱验证了发放，收费仍需核实实际服务成本。 | [真机复盘](docs/product/retrospective.md#一张卡属于谁) · [单笔测算](docs/business/month-card.md) |

| 国内版 · 此刻 | 沙特阿语版 · 故事书架 | 沙特英语版 · 星图第一幕 |
| :---: | :---: | :---: |
| <a href="docs/screenshots/cn/home.png"><img src="docs/screenshots/cn/home.png" width="252" alt="栖语此刻页，和知秋聊天或回看沿河散步"></a> | <a href="docs/screenshots/sa-ar/shelf.png"><img src="docs/screenshots/sa-ar/shelf.png" width="252" alt="阿语从右向左排列的故事书架，星图与书店两部作品"></a> | <a href="docs/screenshots/sa-en/play.png"><img src="docs/screenshots/sa-en/play.png" width="252" alt="英文星图第一幕，读者发现缺页后选择下一步"></a> |
| [打开栖语](https://qiyu.qualisense.top/api/email-pilot/) · [中文图集](docs/screenshots/README.md#cn) | [سَمَرنا بالعربية](https://me.qualisense.top:18443/ar) · [阿语图集](docs/screenshots/README.md#sa-ar) | [Samarna in English](https://me.qualisense.top:18443/en) · [英语图集](docs/screenshots/README.md#sa-en) |

本机手机视口录制，账号和对话均为合成样例。[观看 71 秒操作实录](docs/screenshots/tour.mp4?raw=1) · [分段说明](docs/screenshots/README.md#操作实录) · [发布与候选版本](development/CURRENT_PRODUCT_STATUS.md)

## 我做了哪些决定

- **试聊能不能算正式聊天？** 用户可以拿同一句话比较两种语气，再选择是否带入试聊记录。正式创建前，不自动把试聊当作日常记忆。[角色创建](docs/product/roles/PRD.md) · [确认与撤销](apps/api/test/role-creation-http.test.js#L194-L262)
- **同一个角色能不能带着剧情回到日常？** 故事独立存档，剧中的车票不能触发现实提醒。用户按停止后，还要检查迟到的台词会不会写进存档。[记忆、停止与续演](docs/product/decisions.md)
- **表单出现，首屏就完成了吗？** 英语入口前后各一次抽样，表单提前 31 毫秒，图文就绪提前 1,188 毫秒。两者分开记录，避免忽略图片等待时间。[双语首屏改版](docs/product/samarna.md)

## AI 效果如何判断

| 证据类型 | 观察 | 能支持的判断 |
| --- | --- | --- |
| [历史模型评测](docs/ai-evaluation/samarna.md) | 沙特文字策略 A、C 分别稳定通过 34/83 和 37/83，另测新题均为 3/8 | 同一 AI 对合成场景的诊断。未证实对新场景普遍有效，仍缺当地独立人工双评。 |
| [输出误判复盘](docs/ai-evaluation/README.md) | 模型承诺模仿第三人，原自动检查却给了通过 | 增补承诺、拒绝和普通语气调整的对照测试。历史样本仍待人工复核。 |
| [工程回归](docs/verification-2026-12-31.md) | 角色创建 160 条合成用例，沙特剧场遍历 672 条路径 | 检查规则、授权和剧情状态。无法据此评价回复自然度。 |
| [用户与商业验证](docs/research/README.md) | 国内 D30 报表保留未首聊者，月卡验证使用沙箱 | 计算和交易流程可核对。尚无可公开证明的留存增量、付费转化或盈利结论。 |

## 两个市场的体验

| 国内版 · 栖语 | 沙特版 · Samarna |
| --- | --- |
| [单人陪伴](docs/screenshots/cn/chat.png) · [小客厅](docs/screenshots/cn/room.png) · [回忆时间线](docs/screenshots/cn/memory.png) | [阿语私聊](docs/screenshots/sa-ar/chat.png) · [英语夜间模式](docs/screenshots/sa-en/night.png) · [隐私控制](docs/screenshots/sa-ar/profile.png) |
| [剧场书架](docs/screenshots/cn/shelf.png) · [雨夜书店预览](docs/screenshots/cn/preview.png) · [第一幕](docs/screenshots/cn/play.png) | [星图第一幕](docs/screenshots/sa-ar/play.png) · [暂停存档](docs/screenshots/sa-ar/saved.png) · [回顾与继续](docs/screenshots/sa-en/recap.png) |

两站分别管理账号、授权、用量和存档。国内月卡为本地候选，鸿蒙目录提供体验工程。产品文档中的目标、历史版本和当前实现可在[产品文档中心](docs/product/README.md)对照。

## 工程导航

两个站点都使用 JavaScript 和 Node.js，Web 界面采用 HTML、CSS 和原生 JavaScript。数据层使用 PostgreSQL，鸿蒙体验工程使用 ArkTS。

| 方向 | 入口 |
| --- | --- |
| 产品与设计 | [产品文档中心](docs/product/README.md) · [界面规范](docs/design/DESIGN.md) · [研究与指标](docs/research/README.md) · [架构与验收](docs/ai-evaluation/README.md#记忆怎样进入一次回复) |
| 国内版 | [邮箱站前端](development/.email-release/candidate/apps/web/app.js) · [API](apps/api/README.md) · [OpenAPI](contracts/openapi.yaml) · [数据库迁移](infra/postgres/migrations/) · [运营台](apps/ops/README.md) |
| 沙特版 | [工程说明](markets/me-sa/README.md) · [双语界面](markets/me-sa/web/) · [服务端](markets/me-sa/src/) · [数据库](markets/me-sa/db/) |
| HarmonyOS | [栖语](apps/harmonyos/README.md) · [Samarna](markets/me-sa/harmonyos/README.md) |
| 开发与验证 | [文档导航](docs/README.md) · [测试记录](docs/verification-2026-12-31.md) · [持续集成](.github/workflows/ci.yml) |

## 本机体验

需要 Node.js 22.16 或更高版本。在仓库根目录选择一组命令执行。两条路径均使用本机合成数据，无需配置供应商密钥。

### 国内邀请演示

```powershell
cd apps/api
npm ci
node scripts/start-apricot-preview.js
```

打开 [127.0.0.1:4314](http://127.0.0.1:4314/)。演示会创建一次性角色，退出后内存数据重置。浏览器里的国内邮箱站使用[独立入口](development/.email-release/candidate/apps/web/app.js)，两者的页面和登录流程有差异。

### Samarna 双语剧场

```powershell
cd markets/me-sa
npm ci
node checks/story-local.mjs
```

在本机打开终端打印的回环地址。需要自动查看阿语、英语及存档恢复流程时，先关闭上面的预览进程，再在同一目录运行 `node qa/story-browser.mjs --showcase`。浏览器脚本使用已安装的 Chrome。

请勿提交本地环境文件、验证码、签名材料、真实聊天、数据库备份或原始运行回执。仓库中的部署模板需要按目标环境单独审核。已有数据的数据库应核对迁移历史，保留撤回记录和用量账本。
