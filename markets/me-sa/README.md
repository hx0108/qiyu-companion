# Samarna · سَمَرنا

面向成年用户的沙特站，支持阿拉伯语和英语。阿语页面从右向左阅读，英语页面从左向右阅读。私聊和剧场各自获取用途同意，故事支持暂停、回顾与继续。

[العربية](https://me.qualisense.top:18443/ar) · [English](https://me.qualisense.top:18443/en) · [产品图集](../../docs/screenshots/README.md#sa-ar) · [鸿蒙体验工程](harmonyos/README.md)

| 欢迎页 | 星图 · 第一幕 | 剧情回顾 |
| :---: | :---: | :---: |
| <a href="../../docs/screenshots/sa-ar/welcome.png"><img src="../../docs/screenshots/sa-ar/welcome.png" width="252" alt="中东版 · سَمَرنا · العربية · 欢迎页"></a> | <a href="../../docs/screenshots/sa-ar/play.png"><img src="../../docs/screenshots/sa-ar/play.png" width="252" alt="中东版 · سَمَرنا · العربية · 星图 · 第一幕"></a> | <a href="../../docs/screenshots/sa-ar/recap.png"><img src="../../docs/screenshots/sa-ar/recap.png" width="252" alt="中东版 · سَمَرنا · العربية · 剧情回顾"></a> |

## 本地验证

使用 Node.js 22.16 或更高版本。以下命令在本目录执行，浏览器用例需要 Chrome。

```powershell
npm ci
npm test
node qa/story-browser.mjs --showcase
```

[本地故事服务](checks/story-local.mjs)使用回环地址、内存 SQLite 和合成响应。[浏览器脚本](qa/story-browser.mjs)在隔离会话中验证角色、语言和剧情。常规测试不需要真实验证码或模型密钥。

## 阅读代码

| 模块 | 文件 |
| --- | --- |
| 注册、会话与用途同意 | [会员入口](src/sa-application.mjs) · [双语告知](src/pilot-disclosure.mjs) · [同意版本](src/consent.mjs) |
| 界面与恢复 | [登录与私聊](web/member.mjs) · [剧场](web/story.mjs) · [背景和双向布局](web/story.css) |
| 剧情与数据 | [剧情服务](src/story/service.mjs) · [数据库](db/) · [技术方案](../../docs/product/theatre/中东版_技术实施方案.md) |
| 工程边界 | [测试](test/) · [隔离检查](checks/) · [发布工具](release/) |

截图依据 060-v10 归档。源码另含剧情额度不足的提示和小屏处理。站内品牌采用文字，应用图标只用于系统和浏览器入口。发布工具涉及真实外部环境，执行前应单独核实目标、权限及恢复方案。请勿用首次开通脚本覆盖已有会员数据库。
