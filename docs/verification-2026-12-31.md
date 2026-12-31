# 双版本仓库验证 · 2026-12-31

## 评测复盘与月卡测算

本轮在 Windows 上从仓库根目录执行。以下检查与早期记录有重叠，各行单独阅读。

| 命令或范围 | 结果 | 能复核的内容 |
| --- | --- | --- |
| `node --test docs/evidence.test.cjs` | 8 通过，0 失败，0 跳过 | [沙特配对分数](ai-evaluation/samarna-scores.csv)、可判语音题、历史召回反例、月卡测算、沙箱摘要与视频摘要 |
| `node apps/api/eval/role-creation/run.js` | 160 条用例，308 次执行，0 失败，0 跳过 | 合成回归，真实模型调用 0 次 |
| 下文十个专项文件再加 [V4.1 检索验收](../apps/api/test/memory-v41-retrieval-acceptance.test.js) | 122 通过，0 失败，0 跳过 | 指定本机 PGlite，包含插入干扰后选取记忆依据的检查 |

[沙特策略](ai-evaluation/samarna.md)复盘用的是 12 月 25 日的既有运行记录。本次在本地离线核对第五轮新增的 348 份回执，缺失 0 份。回执数含多轮文字和语音任务，和 83 道回归题的计分分母不同。未重新评分。公开表只提取 91 道合成文字题的编号、组别、分数、稳定判定，另附其中 5 道可判语音题的分数。原报告交叉计数的差异见复盘末尾。

[月卡压力测算](business/month-card.md)按商品价格和历史假设计算。12 月 30 日的[沙箱与界面记录](business/month-checks.json)分开摘录，原始回执不公开。[操作实录](screenshots/README.md#操作实录)在本机录制，H.264、1600 × 900、71.12 秒、1,778 帧，已完整解码并抽查画面。本次没有部署、支付、采集真实用户数据或执行新的模型请求。

[首轮文档检查](https://github.com/hx0108/qiyu-companion/actions/runs/52988526686)在 Windows 上 7 项通过、1 项失败。比对记忆排序表格时只按 LF 分行，CRLF 留下的回车使行尾断言失败。本机用相同文件分别复现。修正分行后，两种换行各 8 项通过，保留全部数值断言。

## 产品案例专项复测

这些检查在同一份公开工程中分别执行，存在重叠，不能与下方整套测试相加。使用合成数据，未调用付费模型或支付渠道。

| 本地检查 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: |
| [角色创建评测](ai-evaluation/README.md#如何复核) · 提示词 `role-creation.v9.1.3` | 160 条用例，308 次执行 | 0 | 0 |
| 输出策略、记忆控制和来源撤回 | 28 | 0 | 0 |
| 沙特剧场路径与选择 | 6 | 0 | 0 |
| 角色、记忆、剧场、指标、月卡等十个测试文件，显式指定 PGlite | 95 | 0 | 0 |

最后一组初次执行时通过 86 项，失败 0 项，两组数据库测试跳过。指定项目已安装的 PGlite 后，数据库组内用例也参与执行，最终计数以第二次为准。安装两站依赖后，在仓库根目录执行以下 PowerShell 命令，可在本机复核这组结果。

```powershell
$env:QIYU_ANALYTICS_PGLITE_MODULE=(Resolve-Path 'apps/api/node_modules/@electric-sql/pglite').Path
node --test `
  apps/api/test/role-creation-http.test.js `
  apps/api/test/memory-v41-controls.test.js `
  apps/api/test/story-v2.test.js `
  apps/api/test/continuity-d30-report.test.js `
  apps/api/test/model-output-policy.test.js `
  apps/api/test/cn-membership.test.js `
  apps/api/test/cn-membership-usage.test.js `
  apps/api/test/cn-month-sales.test.js `
  markets/me-sa/test/story-graph.test.mjs `
  markets/me-sa/test/story-clock.test.mjs
```

前三组命令见[评测方法](ai-evaluation/README.md#如何复核)。[持续集成](../.github/workflows/ci.yml)单独运行角色创建合成评测，结果中同时记录用例集摘要、开发样本属性与真实模型调用数。

## 双站完整回归记录

在 Windows、Node.js 22.16.0 与本机隔离浏览器中运行。安装 API 和沙特站各自锁定的 npm 依赖后执行下列命令。所有测试使用合成数据。下表按命令分列，避免把重跑或重叠检查累加。

| 工作目录 | 命令 | 通过 | 失败 | 跳过 |
| --- | --- | ---: | ---: | ---: |
| `apps/api` | `npm test` | 2,220 | 0 | 182 |
| `apps/api` | `npm run test:e2e-browser` | 24 步 | 0 | 0 |
| `apps/api` | `npm run test:e2e-ui-states` | 42 个状态 | 0 | 0 |
| `apps/api` | `npm run test:e2e-ops` | 1 组 | 0 | 0 |
| `markets/me-sa` | `npm test` | 339 | 0 | 0 |
| `markets/me-sa` | `node qa/story-browser.mjs --showcase` | 2 种语言各 2 部故事 | 0 | 0 |
| 根目录 | `node --experimental-strip-types --test apps/harmonyos/test/*.test.mjs markets/me-sa/harmonyos/*.test.mjs` | 72 | 0 | 0 |
| 根目录 | `node --test docs/screenshots/gallery.test.mjs` | 28 | 0 | 0 |

国内首轮有 15 项失败。固定 PGlite 依赖，补齐合成账号当前版本告知状态后复测。浏览器用例按新版流程等待删除请求回执、刷新后的待确认列表，并精确选择数据中心帮助入口。沙特首轮 2 项受本机临时 TLS 证书进程限制，正常运行隔离工具后通过。鸿蒙的 TypeScript 文件在本机 Node 22.16 需要表中参数。

国内跳过项包括需要专属数据库、独立运行配置及外部服务的检查，未计入通过。测试涉及的付款和模型交互为合成行为。本次未验证真实交易、真实发信、模型质量、应用签名、物理设备、生产负载或当前现网可用性。

## 音频工具与持续集成

国内两项 MP3 测试需要系统能执行 `ffmpeg -version`。本机已安装，GitHub Windows 运行器首次执行时这两项失败，其他 2,218 项通过、182 项跳过。CI 在缺少 FFmpeg 时安装工具并打印版本，保留原有音频解码和异常输入断言。

[首轮 CI](https://github.com/hx0108/qiyu-companion/actions/runs/52925123226)保留音频用例的原始结果。[第二轮 CI](https://github.com/hx0108/qiyu-companion/actions/runs/52925785867)在补齐 FFmpeg 后通过国内单元测试与浏览器主流程，界面状态检查在首次切到「此刻」时超时。创建角色后聊天框可能先显示，会话忙碌期间点击会被忽略。检查改为等待会话就绪、点击底栏并核对目标路由。本机 Edge 连续两轮均通过原有 42 项检查。音频与角色评测依赖的专项复测共 25 项通过。

[修复后的 CI](https://github.com/hx0108/qiyu-companion/actions/runs/52926376563) 在提交 [0abf92c](https://github.com/hx0108/qiyu-companion/commit/0abf92c) 上通过国内单元与浏览器检查、沙特站与图集、Compose 配置三组作业。后续修改见[主分支检查记录](https://github.com/hx0108/qiyu-companion/actions/workflows/ci.yml?query=branch%3Amain)。

## 文档与产品案例复核

[产品决策](product/decisions.md#复核这些判断)列出的 6 个测试文件共 74 项通过，0 失败，0 跳过，包含在相应市场的测试范围内。双语剧场的 672 条分支路径由一项自动化测试遍历。

在语言统计配置提交 [203eec8](https://github.com/hx0108/qiyu-companion/commit/203eec8) 上，国内记忆 T40/T60/T73 的排序提示断言[首次运行失败](https://github.com/hx0108/qiyu-companion/actions/runs/52928975682/attempts/1)。本机连续运行同一文件六轮，每轮 20 项通过。[相同提交复跑](https://github.com/hx0108/qiyu-companion/actions/runs/52928975682/attempts/2)三组作业均通过。未更改用例或业务逻辑，首次失败的原因尚未定位。

## 数据与界面

[截图清单](screenshots/gallery.json)记录两站前端摘要、每张图片的路径和 SHA-256。国内归档的 11 个前端文件和沙特 060-v10 的 60 个应用文件逐项匹配本机发布清单。使用本机 HTTP 服务、合成账号、内存数据与 Chrome 手机视口取图。阿语和英语分别核对阅读方向，并完成故事暂停和继续。

## 配置检查

在仓库根目录使用示例配置运行以下命令，两组均退出 0。未启动容器。

```powershell
docker compose --env-file deploy/.env.example -f deploy/docker-compose.yml config --quiet
docker compose --env-file deploy/.env.example -f deploy/docker-compose.yml -f deploy/docker-compose.canary.yml --profile canary config --quiet
```
