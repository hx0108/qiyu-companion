# 栖语 · Qiyu & Samarna

栖语是一款面向成年人的 AI 陪伴产品。你可以从一次散步聊起，把约定留在回忆里，或和同一个角色走进雨夜的书店，一起决定故事的结局。

[打开国内版](https://qiyu.qualisense.top/api/email-pilot/) · [سَمَرنا بالعربية](https://me.qualisense.top:18443/ar) · [Samarna in English](https://me.qualisense.top:18443/en) · [全部 27 张截图](docs/screenshots/README.md) · [开发文档](docs/README.md)

## 国内版 · 栖语

「此刻」汇集今天的约定和聊天入口。在「陪伴」里和一个角色对话，也可以邀请两位角色到小客厅。剧场里有三部可选故事，剧情存档和日常回忆分开管理。

| 此刻 | 陪伴 | 栖语剧场 |
| :---: | :---: | :---: |
| <a href="docs/screenshots/cn/home.png"><img src="docs/screenshots/cn/home.png" width="252" alt="国内版 · 栖语 · 此刻"></a> | <a href="docs/screenshots/cn/chat.png"><img src="docs/screenshots/cn/chat.png" width="252" alt="国内版 · 栖语 · 陪伴"></a> | <a href="docs/screenshots/cn/shelf.png"><img src="docs/screenshots/cn/shelf.png" width="252" alt="国内版 · 栖语 · 栖语剧场"></a> |

[小客厅](docs/screenshots/cn/room.png) · [雨夜书店第一幕](docs/screenshots/cn/play.png) · [回忆时间线](docs/screenshots/cn/memory.png) · [夜间陪伴](docs/screenshots/cn/night.png) · [国内版图集](docs/screenshots/README.md#cn)

## 中东版 · Samarna / سَمَرنا

首站面向沙特，提供阿拉伯语与英语。两种语言分别采用从右向左和从左向右的布局。可以和角色私聊，也可以进入星图或书店的故事，在暂停后从回顾页继续。

| 欢迎页 | 私聊 | 故事书架 |
| :---: | :---: | :---: |
| <a href="docs/screenshots/sa-ar/welcome.png"><img src="docs/screenshots/sa-ar/welcome.png" width="252" alt="中东版 · سَمَرنا · العربية · 欢迎页"></a> | <a href="docs/screenshots/sa-ar/chat.png"><img src="docs/screenshots/sa-ar/chat.png" width="252" alt="中东版 · سَمَرنا · العربية · 私聊"></a> | <a href="docs/screenshots/sa-ar/shelf.png"><img src="docs/screenshots/sa-ar/shelf.png" width="252" alt="中东版 · سَمَرنا · العربية · 故事书架"></a> |

| Welcome | Star Atlas · Scene 1 | Recap |
| :---: | :---: | :---: |
| <a href="docs/screenshots/sa-en/welcome.png"><img src="docs/screenshots/sa-en/welcome.png" width="252" alt="中东版 · Samarna · English · Welcome"></a> | <a href="docs/screenshots/sa-en/play.png"><img src="docs/screenshots/sa-en/play.png" width="252" alt="中东版 · Samarna · English · Star Atlas · Scene 1"></a> | <a href="docs/screenshots/sa-en/recap.png"><img src="docs/screenshots/sa-en/recap.png" width="252" alt="中东版 · Samarna · English · Recap"></a> |

[阿语图集](docs/screenshots/README.md#sa-ar) · [English gallery](docs/screenshots/README.md#sa-en) · [沙特站工程说明](markets/me-sa/README.md)

> 截图取自本机运行的发布包，使用合成账号和对话。仓库包含开发中的功能。国内月卡和支付相关代码处于验证阶段，未在本轮开通真实收款。版本范围见[当前产品状态](development/CURRENT_PRODUCT_STATUS.md)。

## 两个版本如何处理记忆和隐私

| 能力 | 国内邮箱站 | 沙特站 |
| --- | --- | --- |
| 日常陪伴 | 角色创建、试聊、小客厅、文字与按权限开放的语音能力 | 阿英双语私聊，可切换语言和管理聊天偏好 |
| 记忆 | 支持确认、修订和删除。自动记忆需要主动开启，受范围限制 | 按本站用途同意和用户确认管理偏好，可查看和移除 |
| 剧场 | 雨夜书店、无人岛、重新相识三个故事 | 星图与书店两部双语故事 |
| 用户控制 | 记忆来源、删除影响预览、数据导出和保留周期 | 快捷隐藏、后台保护、重新验证与用途撤回 |

登录、私聊和剧场分别检查资格与授权。两站的账户、存档、用量和数据规则各自独立。模型不会直接决定权限、记账或删除结果。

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

## 开发导航

| 方向 | 入口 |
| --- | --- |
| 产品设计 | [国内 PRD](栖语PRD_v1.3.md) · [中东 PRD](栖语海外版_中东优先_PRD_v0.3.md) · [角色创建与试聊](docs/角色创建与试聊_V3/PRD.md) · [设计规范](DESIGN.md) |
| 国内服务 | [API](apps/api/README.md) · [Web](apps/web/README.md) · [OpenAPI](contracts/openapi.yaml) · [数据库迁移](infra/postgres/migrations/) |
| 剧情演绎 | [国内版](docs/剧情演绎_V1/国内版_PRD.md) · [中东版](docs/剧情演绎_V1/中东版_PRD.md) · [双语界面](markets/me-sa/web/) |
| 鸿蒙体验工程 | [栖语](apps/harmonyos/README.md) · [Samarna](markets/me-sa/harmonyos/README.md) |
| 质量与版本 | [当前状态](development/CURRENT_PRODUCT_STATUS.md) · [本次验证](docs/verification-2026-12-31.md) · [截图清单](docs/screenshots/gallery.json) · [CI](.github/workflows/ci.yml) |

请勿提交本地环境文件、验证码、签名材料、真实聊天、数据库备份或原始运行回执。仓库中的部署模板需要按目标环境单独审核。已有数据的数据库应核对迁移历史，保留撤回记录和用量账本。
