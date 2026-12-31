# 双版本仓库验证 · 2026-12-31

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
