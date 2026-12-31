# 栖语 Qiyu · Samarna سَمَرنا

[![CI](https://github.com/hx0108/qiyu-companion/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/hx0108/qiyu-companion/actions/workflows/ci.yml)　[产品决策](docs/product/decisions.md) · [需求与方案](docs/product/README.md) · [全部 27 张截图](docs/screenshots/README.md) · [本机体验](#本机体验) · [验证记录](docs/verification-2026-12-31.md)

栖语是一款面向成年人的 AI 陪伴产品。用户可以先试聊，再决定和哪个角色长期相处。日常聊天中，用户决定哪些事值得记住、何时可以提起。进入剧场后，同一个角色可以陪用户经历另一段人生，故事单独存档。

**国内版与沙特版** · 中文、阿拉伯语、英语　｜　[JavaScript · Node.js · PostgreSQL · ArkTS](#工程导航)

| 国内版 · 此刻 | 沙特阿语版 · 故事书架 | 沙特英语版 · 星图第一幕 |
| :---: | :---: | :---: |
| <a href="docs/screenshots/cn/home.png"><img src="docs/screenshots/cn/home.png" width="252" alt="栖语此刻页，和知秋聊天或回看沿河散步"></a> | <a href="docs/screenshots/sa-ar/shelf.png"><img src="docs/screenshots/sa-ar/shelf.png" width="252" alt="阿语从右向左排列的故事书架，星图与书店两部作品"></a> | <a href="docs/screenshots/sa-en/play.png"><img src="docs/screenshots/sa-en/play.png" width="252" alt="英文星图第一幕，读者发现缺页后选择下一步"></a> |
| [打开栖语](https://qiyu.qualisense.top/api/email-pilot/) · [中文图集](docs/screenshots/README.md#cn) | [سَمَرنا بالعربية](https://me.qualisense.top:18443/ar) · [阿语图集](docs/screenshots/README.md#sa-ar) | [Samarna in English](https://me.qualisense.top:18443/en) · [英语图集](docs/screenshots/README.md#sa-en) |

截图取自本机运行的发布包，使用合成账号与对话。国内版采用邮箱站界面，沙特版采用 060-v10。

## 角色应该记住什么

用户说过“下次继续改简历第一段”，后来又把这条回忆设成了“不主动提起”。第二天，用户只说“我回来了”，角色应该怎么接？

[记忆 V4.1](docs/product/memory/栖语记忆系统%20V4.1%20产品需求文档.md) 把主动提起和用户主动查询分开。“我回来了”不会触发提醒。用户明确说“继续改简历第一段”时，角色仍能接上进度。[这条回归测试](apps/api/test/memory-v41-controls.test.js#L53-L65)还检查了解除限制后会不会补发旧提醒。

| 产品问题 | 设计选择 | 验证依据 |
| --- | --- | --- |
| 用户想试试角色的语气，试聊会留下什么？ | 确认后才创建正式角色。试聊内容和正式消息、长期记忆分开处理。 | [创建流程](docs/product/roles/PRD.md) · [试聊与撤销](apps/api/test/role-creation-http.test.js#L194) |
| 用户点了停止，模型随后才返回怎么办？ | 已取消的回合不写入故事，重试同一请求也不会再次生成。 | [剧情决策](docs/product/decisions.md#停止之后) · [并发测试](apps/api/test/story-v2.test.js#L128-L143) |
| 同一个选择在两种语言里怎样保持一致？ | 双语共用剧情规则，分别处理阅读方向和表达。离线遍历 672 条路径，覆盖 5 种结局。 | [双语设计](docs/product/decisions.md#双语剧场) · [路径测试](markets/me-sa/test/story-graph.test.mjs#L34-L67) |
| 如何判断长期陪伴是否有价值？ | D30 留存按全部已随机分组用户计算，保留未首聊者。数据不全时暂停输出比例。 | [指标口径](docs/product/decisions.md#如何衡量长期价值) · [合成数据回放](apps/api/test/continuity-d30-report.test.js) |

## 两个市场的产品取舍

| 用户旅程 | 国内版 · 栖语 | 中东版 · Samarna |
| --- | --- | --- |
| 如何认识角色 | 选择、改编或自定义角色，先试聊，也可直接开始 | 沙特首站，支持阿拉伯语和英语，用户可切换界面语言 |
| 如何相处 | [单人陪伴](docs/screenshots/cn/chat.png)、[小客厅](docs/screenshots/cn/room.png)、[回忆时间线](docs/screenshots/cn/memory.png) | [双语私聊](docs/screenshots/sa-ar/chat.png)、[夜间模式](docs/screenshots/sa-en/night.png)、[快捷隐藏](docs/screenshots/sa-ar/profile.png) |
| 如何进入故事 | [雨夜书店](docs/screenshots/cn/preview.png)、无人岛、重新相识 | 星图与书店，支持[暂停](docs/screenshots/sa-ar/saved.png)、[回顾和继续](docs/screenshots/sa-en/recap.png) |
| 用户控制 | 自动记忆由用户开启，可修订、限制使用和预览删除影响 | 按用途单独同意和撤回，保留后台保护与重新验证 |

两站分别管理账号、授权、存档和用量。国内月卡仍在本地验证，鸿蒙目录提供体验工程。详见[版本与发布范围](development/CURRENT_PRODUCT_STATUS.md)。

## 工程导航

两个站点都使用 JavaScript 和 Node.js，Web 界面采用 HTML、CSS 和原生 JavaScript。数据层使用 PostgreSQL，鸿蒙体验工程使用 ArkTS。

| 方向 | 入口 |
| --- | --- |
| 产品与设计 | [产品文档中心](docs/product/README.md) · [界面规范](docs/design/DESIGN.md) · [研究材料](docs/research/03_真实用户验证执行包.md) |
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
