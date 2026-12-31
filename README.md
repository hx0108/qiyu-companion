# 栖语 Qiyu · Samarna سَمَرنا

[![CI](https://github.com/hx0108/qiyu-companion/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/hx0108/qiyu-companion/actions/workflows/ci.yml)　[产品策略](docs/strategy/README.md) · [决策案例](docs/product/decisions.md) · [AI 评测](docs/ai-evaluation/README.md) · [商业化](docs/business/README.md) · [全部 27 张截图](docs/screenshots/README.md) · [本机体验](#本机体验)

**用户约好下次继续改简历，又把这条回忆设为“不主动提起”。AI 还该记得吗？**

我选择保留进度。用户说“我回来了”时，不显示简历提醒。等用户明确说“继续改简历第一段”，角色才可以调用这段上下文。这个区别决定了栖语怎样处理长期记忆、角色关系和故事存档。[查看这条规则的验收用例](apps/api/test/memory-v41-controls.test.js#L53-L65)

栖语面向希望与同一角色长期相处的成年人。国内版支持角色试聊、日常陪伴、小客厅和剧场。沙特版 Samarna 支持阿拉伯语和英语，用户可以切换语言、管理偏好、暂停并继续故事。

**我的角色**　作为 AI 产品经理，我独立负责产品全流程，使用 AI 辅助设计、开发与测试。我确定目标用户和功能优先级，定义模型行为与验收标准，跟进双语体验和月卡方案验证。[我的分工与取舍](docs/strategy/README.md#我的职责与-ai-协作)

| 国内版 · 此刻 | 沙特阿语版 · 故事书架 | 沙特英语版 · 星图第一幕 |
| :---: | :---: | :---: |
| <a href="docs/screenshots/cn/home.png"><img src="docs/screenshots/cn/home.png" width="252" alt="栖语此刻页，和知秋聊天或回看沿河散步"></a> | <a href="docs/screenshots/sa-ar/shelf.png"><img src="docs/screenshots/sa-ar/shelf.png" width="252" alt="阿语从右向左排列的故事书架，星图与书店两部作品"></a> | <a href="docs/screenshots/sa-en/play.png"><img src="docs/screenshots/sa-en/play.png" width="252" alt="英文星图第一幕，读者发现缺页后选择下一步"></a> |
| [打开栖语](https://qiyu.qualisense.top/api/email-pilot/) · [中文图集](docs/screenshots/README.md#cn) | [سَمَرنا بالعربية](https://me.qualisense.top:18443/ar) · [阿语图集](docs/screenshots/README.md#sa-ar) | [Samarna in English](https://me.qualisense.top:18443/en) · [英语图集](docs/screenshots/README.md#sa-en) |

以上是发布包在本机手机视口的画面，使用合成账号和对话。[国内邮箱站与沙特站的版本范围](development/CURRENT_PRODUCT_STATUS.md)

## 我做了哪些决定

| 产品问题 | 我的选择 | 如何核对 |
| --- | --- | --- |
| 用户不擅长写角色设定，如何判断聊不聊得来？ | 把挑选角色、描述偏好和自定义创作汇到同一预览页。可以用同一句话试两种语气，确认后再正式创建。 | [角色创建 V3](docs/product/roles/PRD.md) · [试聊与撤销](apps/api/test/role-creation-http.test.js#L194-L262) |
| 同一个角色陪用户过日常、演故事，哪些经历能留下？ | 剧场放在底栏中央，保留独立的回忆入口。故事单独存档，虚构行程不能变成现实提醒。 | [记忆与剧场](docs/product/decisions.md) · [中英阿界面](docs/screenshots/README.md) |
| 沙特站登录框已出现，插图却还没加载完，算不算首屏完成？ | 分别记录表单出现和图文就绪时间。阿语、英语分别测量，再在华为手机上检查切换与恢复。 | [双语首屏改版复盘](docs/product/samarna.md) |
| 增加对话次数就值得付费吗？ | 将长期互动价值与付费后的服务成本分开验证。国内月卡先做本地订单、额度和退款回归。 | [留存实验](docs/research/README.md) · [月卡与成本](docs/business/README.md) |

## AI 效果如何判断

一次历史评测中，模型答应模仿第三人的说话方式，自动检查却给了通过。我的处理是把“承诺模仿”“明确拒绝”和“按用户偏好调整语气”分开验收。这个案例保留了原始误判、修复后复测和待完成人工复核的状态。[阅读案例与评测方法](docs/ai-evaluation/README.md)

| 证据 | 实际观察 | 解释范围 |
| --- | --- | --- |
| [角色创建离线评测](apps/api/eval/role-creation/README.md) | 160 条合成用例全部通过，共 308 次执行 | 验证角色信息、偏好与异常处理。未给角色自然度打分。 |
| [沙特双语剧情](markets/me-sa/test/story-graph.test.mjs#L34-L67) | 遍历 672 条路径，覆盖 5 种结局 | 验证选择与进度。阿语表达质量仍需母语评审。 |
| [国内 D30 回放](apps/api/test/continuity-d30-report.test.js) | 未首聊者保留在分母，观察期不完整时不输出比例 | 验证计算方法。公开材料尚无真实留存增量或付费转化结论。 |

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
