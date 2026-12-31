# 栖语封测环境部署（阿里云）

2026-12-31 · 此处为国内部署模板及历史说明。请先核对[当前状态](../development/CURRENT_PRODUCT_STATUS.md)。模板和打包脚本不包含目标机配置、签名材料或操作授权。

更新：2026-11-02。[当前状态](../development/CURRENT_PRODUCT_STATUS.md) · [运维](../development/OPERATIONS_RUNBOOK.md)。线上入口为 [HTTPS 邀请封测](https://qiyu.qualisense.top/)，自动记忆发布后前端 v33，数据库迁移 001–070；发布记录见 本轮验证（本地资料）。下方命令是运维示例，执行前仍须确认当前状态。

## 当前升级要求

### 普通文字聊天供应商数据记录（2026-11-27）

DeepSeek 开放平台第七章允许在无其他书面约定时使用加密、去标识化的 API 输入和输出训练模型。栖语采用允许训练口径。公开政策规定按必要期间保留，提供权利请求渠道；对权利请求的回复期限不能作为删除完成期限或删除回执。未取得适用于本账号的固定删除时限或删除回执证据。[开放平台隐私政策](https://cdn.deepseek.com/policies/zh-CN/deepseek-open-platform-privacy-policy.html)

腾讯云内容安全平台服务条款第 3.4、3.6–3.9 条覆盖文本审核、处理地点、必要期间保存和服务终止后的删除。审核发生错误或偏差时，条款允许腾讯使用相关数据改进服务。本文记录公开条款，账号特别约定及逐条删除时限尚未核实。[腾讯云内容安全平台服务条款](https://cloud.tencent.com/document/product/301/120087) · [文本审核接口](https://cloud.tencent.com/document/product/1124/51860)

邮箱业务候选版本使用迁移 126 保存逐次授权，默认不勾选、不沿用上次授权。启用 DeepSeek LLM 的训练标记时，客户端逐次展示本轮发送说明。服务端初版采用可核验的普通问候及公共话题短句，超出范围时停止发送。每一轮只发送本轮通过检查的短句及固定系统提示。私密角色、历史、记忆、附件和账户标识均不进入 DeepSeek 请求。授权在两分钟后到期，撤回对后续派发生效。账号持有人可在“我的账号”撤回。实际删除请求、处置时限与回执仍须按实际供应商能力核验。

### 邮箱验证码登录候选版本

正式邮箱登录使用两个 Node 进程，编排见 `deploy/docker-compose.email.yml`。鉴权进程只接收三个邮箱会话接口，持有 SES 发信权和邮箱 HMAC 密钥。业务进程用只读会话连接确认账号和有效邀请权益，再用另一条账户权限连接访问业务数据。业务入口当前覆盖生日、必要告知、角色和文本会话。语音、互动剧情、手记、房间、支付和运营端都需要单独验收后再纳入此入口。现有用户依赖这些能力时，应在功能对齐后切流。

1. 使用从当前数据库快照恢复的独立集群演练。核对迁移账本；线上 001–079、112–122 序列使用对应发布基线，在该序列后单独应用 123、124、125。核对旧账户、有效邀请、角色及会话的归属和数量。生产角色配置脚本及操作身份要求见下文。
2. 为认证、会话只读、业务事务设置各自的数据库连接。真实模型/审核服务的批准记录由运营按实际供应商协议填入 `QIYU_PROVIDER_CONFIG_JSON`；本地测试夹具的数据政策记录仅在测试内使用。验证配置中的版本与实际模型相符。
3. 将 `development/.email-release/candidate` 作为构建上下文，以核验后的在线 API 镜像 ID 为 `BASE_IMAGE`，使用 `deploy/email-candidate.Dockerfile` 构建，再将候选镜像 ID 赋给 `QIYU_EMAIL_RELEASE_IMAGE`。Docker Compose 使用目标数据库所在的隔离网络 `QIYU_DATABASE_NETWORK`。两个端口仅绑定回环；在测试域名下通过同一 HTTPS 反代接入，示例见 `deploy/email-proxy.locations.conf`。来源限流启用代理地址时，要使用实际可信的代理对端，并由最后一跳重写 X-Real-IP。
4. 先验证新用户、旧设备自助绑定、错误码拒绝、年龄限制、刷新和老角色续聊，再校验受影响功能、人工找回与申诉。记录发信与登录分别的响应时间、错误率及数据库连接使用量。登录请求不应触发聊天模型或媒体调用。
5. 正式切流涉及迁移账号状态，先冻结旧环境写入，补齐快照后的增量并核对，再切换反代；确保单一环境接收用户写入。接收新业务数据后需要回滚时，先暂停写入并保全新账号和会话绑定，再在同一份最新数据上验证兼容业务和运营角色，或完成可验证的反向同步。直接切回旧快照会丢失切流后的业务状态。

邮箱模式需要 PostgreSQL 迁移 `123_email_login.sql`、独立备份的 `QIYU_EMAIL_AUTH_KEY` 和腾讯云邮件推送服务。该密钥使用密码学随机生成的 32 字节，按 64 位十六进制注入，只在 API 侧保存；它参与邮箱标识计算，直接更换会使原有绑定无法匹配。

在邮件服务中验证自有发信子域名，建立发信地址和包含 `{{code}}` 的已审核模板。把发信地址、模板编号、与模板相同的地域和专用发信凭据配置到 API，变量见 `.env.example`。在隔离环境设置 `QIYU_TRIAL_AUTH=email`，先让受控 QQ 或 163 邮箱完成实际收件、登录、刷新和生日填写，再用有效旧会话验证原角色与手记归属。失去旧凭证的用户走人工找回，核实归属前保留原账号数据。

切流前核对当前运行源码、迁移和备份。回滚应用时保留新增表和 HMAC 密钥；回滚到邀请入口后，新邮箱注册用户将暂时无法登录，已绑定的老用户需要重新建立会话。上线验收须分别记录邮件服务接单耗时、真实收件耗时及登录接口延迟。

#### 专用生产数据库身份与年龄申诉

部署主机上的邮箱候选数据库 `qiyu-email-db` 仅加入 `qiyu-email-private` 内部网络。邮箱编排的 `QIYU_DATABASE_NETWORK` 使用此网络名，应用同时加入 `qiyu-email-egress` 以调用腾讯邮件和外部业务供应商。数据库无需加入出站网络。候选服务仅绑定回环地址，公网是否已切换以 `/api/v1/trial-access` 返回值为准。

先在独立 PostgreSQL 集群恢复经过验证的备份，核对迁移和表数据，应用 123–125 与目标应用依赖的其他迁移。管理员在目标集群执行 `infra/postgres/scripts/prepare-production-email-roles.sql`。迁移 055 曾把审核角色授给业务角色；角色成员关系影响同一集群中的全部数据库，因此需要独立集群。该脚本仅在目标侧分离原运营授权。切换前演练写入暂停、最终数据同步与回滚；切流后有新写入时，先核对并同步差异再恢复旧入口，保留邮箱绑定和新增记录。

分别创建非 owner 的 LOGIN。发信认证身份仅继承 `qiyu_email_auth`，会话查询身份仅继承 `qiyu_email_session_reader`，业务身份使用 `NOINHERIT`，仅能在账号事务中 `SET LOCAL ROLE qiyu_app`。年龄申诉专员的独立数据库 LOGIN 仅继承 `qiyu_email_age_ops`。所有 LOGIN 均禁止超级用户、建库、建角色、复制、绕过行级安全及成员转授权。每个 LOGIN 的凭据单独保管，分别从新连接运行角色探针。

人工申诉接受现有 `DECIDE_AGE_REVIEW` 权限对应的 `REVIEWER` 及其在目标数据库有效的审核员会话。运营者先安排实际审核员、签发与撤销会话的受控运营入口、申诉受理与反馈渠道，再演练查询、裁决、撤销及审计。迁移 055 原运营入口直接读写审核账号、会话和审计表，新生产业务身份没有这些权限；旧集群已有的登录状态不能用于跨库证明审核员身份。需要将运营登录服务连接到独立后台，按原密码、MFA、锁定、会话吊销和追加审计契约验收。请勿给公网业务身份补回运营权限。数据库及脚本均不会创建审核员。

运维工具在受控主机运行 `node apps/api/scripts/operate-email-age-appeal.js`。通过密钥注入提供专用数据库连接 `QIYU_AGE_OPS_DATABASE_URL` 和审核员当前的 `QIYU_REVIEWER_SESSION_TOKEN`，标准输入提交一个 JSON 对象。先用 `{"action":"read","account_id":"<账户 UUID>"}` 获取单笔待复核状态和版本号。处理时发送 `{"action":"decide","account_id":"<账户 UUID>","version":1,"request_id":"<本次请求 UUID>","decision":"MAINTAIN_REVIEW","reason":"<真实复核依据摘要>"}`，用实际读取的版本替换 1，保留请求 UUID 用于结果不明时重试。复核结论沿用 `PASS`、`DENIED_MINOR`、`MAINTAIN_REVIEW`。理由仅记录必要摘要，证件原文和身份凭据不得写入。命令返回裁决回执，审核员通过已核实的申诉渠道反馈给用户。

- 自动记忆变更（迁移 070）已于 2026-11-02 发布到现有邀请封测环境，开关默认关闭；发布证据见 `development/eval/automatic-memory-20261102.md`。后续发布仍须重新核对目标备份、迁移账本、API/Worker 镜像及实际运行代码。
- 回滚到不识别自动来源的旧应用前，必须在确认备份和影响范围后，先将 `activation_actor='SYSTEM' AND state='ACTIVE'` 的自动资产转为 `PENDING`，并关闭账户自动记忆开关，确保旧代码不会把自动记录当作用户确认事实；再回滚兼容的 API/Worker 镜像。该步骤保留数据但暂停其召回；不得在恢复新版本时未经冲突检查批量重新激活。真实环境的事务顺序、可恢复性和恢复演练须在发布前验证。
- 先核对 Git commit/本地差异、运行镜像、主机资源和同机其他服务，保留旧镜像与私有源码/数据库备份，再应用追加迁移、构建并更新 API/Worker。
- 069 为人格恢复持久化，前端不能代替该迁移；先检查迁移账本，再验证恢复后新进程读取、幂等与并发，不改历史快照。
- 邀请模式开放全部已实现能力，无需 7 天体验或媒体额度领取；邀请码有效期/撤销、每日文字限制、安全审核与技术限流仍存在。
- 外部访问走 HTTPS 反向代理；实时语音需 WebSocket Upgrade、合适的 SSE/代理超时和关闭响应缓冲。不要将数据库或 `/internal/*` 直接暴露到公网。
- 分别检查健康、匿名鉴权、公开能力、静态依赖/缓存键与受控账号业务链路；真实媒体探针另获授权并限制预算。回滚优先恢复旧兼容应用，不自动覆盖发布后的数据库内容。
- 会话实际持久化于 localStorage：安全上下文 AES-GCM + IndexedDB，非安全上下文 Base64 兼容不是加密，不能推荐公开 HTTP 作为正式入口。

### 自动记忆 V2 灰度准备

迁移 071 必须先于新版 API 和 Worker。旧账户保留现有开关，新账户默认开启。V2 提取由发布配置单独控制。上线前核对 API 和 Worker 的以下变量一致，勿在日志中输出完整环境：

| 变量 | 用途 |
|---|---|
| `QIYU_AUTOMATIC_MEMORY_V2` | 留空时暂停 V2。验收先用 `shadow` 观察，再用 `active` 写入 |
| `QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS` | 逗号分隔的合成账户 ID。填写后优先于百分比 |
| `QIYU_AUTOMATIC_MEMORY_V2_PERCENT` | 无名单时按账户稳定分桶，初始为 0，验收后逐级放量 |

发布后分别检查合成账户入队、Worker 完成、候选确认和资产来源，核对非灰度账户与关闭开关的账户无新 V2 任务。影子任务入队时固定为影子模式。停用时同时关闭 API 入队和 Worker 提取。旧版本回滚前按上文流程暂停不兼容自动资产，保留用户已确认资产和发布后数据。

灰度观察可执行 `infra/postgres/scripts/inspect-automatic-memory-v2.sql`，查看最近 15 分钟的任务结果、待处理任务年龄、过期租约及 V2 资产数量。脚本只返回汇总。

回滚到本次 V2 的直接前一版（已识别 V1 自动资产）时，先停止 V2 入队及 Worker，再用数据库运维账号执行 `infra/postgres/scripts/suspend-automatic-memory-v2.sql`。它暂停 V2 系统资产、取消在途任务并更新受影响账户的撤销版本。迁移 071 和用户开关保留。恢复 V2 时按冲突处理规则单独决定哪些暂停资产可以恢复召回。

### 记忆 V3 暂停与回滚

- `QIYU_MEMORY_V3_WRITE=off` 暂停 V3 入队、整理外呼和发布，既有专题与事件仍可读。API 与 Worker 都要采用更新后的配置。
- `QIYU_MEMORY_V3_RECALL=off` 将聊天切回 V2 召回路径，并暂停 V3 专题、事件和修订建议入口。基础记忆与用户已确认的修订保留。
- 完整暂停时同时应用两项配置，核对旧 Worker 已退出、每个 API 和 Worker 实例已加载新配置，再记录暂停生效时间。修改配置文件本身不会更新运行中进程；旧 Worker 退出前可能完成原有任务。
- 需要恢复旧镜像时保留 072 及之后的加法迁移。先在受控账户验证 V2 读写、主动关闭状态和新用户修订，再切流。数据库继续使用当前数据，回滚只切换应用和开关。

三运行容器编排：API + 独立 Worker + PostgreSQL(pgvector)，另含一次性 `migrate`
服务。它会在 API/Worker 启动前补齐未执行的 SQL 迁移；已执行的迁移仅按文件名跳过。
历史已验证 compose 语法、全新卷迁移和已有账本读取；当前源码迁移共 70 项，执行前应以目标环境账本核对。

## ⚠️ 诚实边界（先读）

本编排部署的是 **development 模式的远程封测环境**，不是生产服务：

- `NODE_ENV=production` 会被启动门禁**主动拒绝**（`PRODUCTION_RUNTIME_NOT_WIRED`）——
  本地合成运行时（固定开发账户 token）禁止冒充生产。
- 默认用户体系是两个开发账户（alice/bob token）。设置 `QIYU_TRIAL_AUTH=invite` 后，
  可启用仅凭邀请码的持久化封闭试用会话（2026-09-11 起取消初始口令）；它不是公开注册、短信鉴权或正式身份认证。
- 数据库/备份/监控按封测标准；对外建议仅在安全组放行白名单 IP 或走 VPN。

## 一、旧服务器可用性自检（部署前在服务器上跑）

```bash
uname -m && cat /etc/os-release | head -2   # 需 x86_64；CentOS 7+/Ubuntu 18.04+
free -h | head -2                            # 可用内存 ≥ 2GB（PG+API+Worker 约占 1.2GB）
df -h / | tail -1                            # 磁盘剩余 ≥ 10GB
docker --version || echo "需安装 Docker"      # ≥ 20.10
docker compose version || echo "需安装 compose 插件"
ss -tlnp | grep -E ":3000|:5432"             # 端口占用（AI 质检系统若占用则改 API_PORT）
docker ps --format "{{.Names}} {{.Ports}}"   # 既有容器与资源
```

判定：内存 ≥ 4GB 直接用；2-4GB 需先确认 AI 质检系统空闲内存；质检系统若跑大模型
推理（常驻 >2GB），建议栖语换轻量新机（2C4G 约 ¥100/月内）。

## 一点五、2GiB 小机贴线部署保护（你的情况：剩余 ~1.24GiB vs 栈峰值 ~1.2GiB）

compose 已给三容器加内存上限（PG 768m / API 512m / Worker 384m）。**再补宿主 swap 兜底**（防瞬时峰值触发 OOM 杀进程）：

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab   # 重启持久
free -h                                                       # 确认 Swap: 2.0Gi
```

若同机还有 AI 质检系统等常驻服务，部署后观察 `docker stats` 一天；若频繁贴上限，
优先考虑停用闲置旧服务或升配到 2C4G（栖语公开阶段前无论如何建议升配）。

## 二、部署步骤

```bash
# 1) 服务器上拉代码（首次可用 git 或 scp 打包）
git clone <仓库地址> qiyu && cd qiyu

# 2) 配置
cp deploy/.env.example deploy/.env && vim deploy/.env   # 必填 POSTGRES_PASSWORD；按需填密钥

# 3) 构建并启动（国内网络慢时先配镜像加速器，见下）
cd deploy && docker compose up -d --build

# 4) 验证
docker compose ps                                  # postgres/api healthy、worker running、migrate Exited (0)
curl http://127.0.0.1:3000/health                  # {"status":"ok",...}
docker exec qiyu-beta-postgres psql -U postgres -d qiyu -Atc "SELECT count(*) FROM schema_migrations;"  # 源码目标 70，逐项核对文件名
docker compose logs -f api worker                  # 观察日志（Ctrl+C 退出）

# 5) 对外：HTTPS 反向代理与受限访问，不直接公开数据库、internal 或开发端口
```

**国内镜像加速**（构建拉 node:22-alpine 慢/超时时）：编辑 `/etc/docker/daemon.json`
```json
{ "registry-mirrors": ["https://docker.m.daocloud.io", "https://docker.1ms.run"] }
```
然后 `systemctl restart docker` 再构建。

## 三、日常运维

```bash
cd deploy
docker compose logs -f api                     # API 日志
docker compose logs -f worker                  # Worker（摘要/向量队列消费）
docker compose restart api worker              # 重启应用
# 更新版本：先强制重建一次性服务，确保新迁移一定运行；再更新应用。
docker compose pull && docker compose up -d --build --force-recreate migrate
docker compose up -d --build
docker compose down                            # 停止（保留数据）
# 不使用 down -v 更新版本；删除数据库卷需另有明确销毁授权和已验证备份
# 数据库备份
docker exec qiyu-beta-postgres pg_dump -U postgres qiyu | gzip > qiyu-$(date +%F).sql.gz
```

## 三点五、封闭试用操作（仅在书面适用性结论允许时）

这不是公开上线：仅向你线下确认的成年试用者单独发送凭据，不开放搜索、投放、公开注册、
真实支付或未成年人访问。请先在 `deploy/.env` 设置：

```dotenv
QIYU_TRIAL_AUTH=invite
QIYU_LLM_PROVIDER=qwen
QWEN_API_KEY=你的密钥
```

重建后，用 API 容器生成一个单人邀请码。命令会先打印数据库连接进度；成功后以
`INVITE_CODE=...`、`EXPIRES_IN_DAYS=...` 的 ASCII 形式**只显示一次**邀请码（不再输出初始口令；不要粘贴进工单、
聊天记录或 Git）：

```bash
docker compose up -d --build
docker compose exec -T api node scripts/create-trial-invite.js --label "alpha-001" --days 14
```

将“邀请码”通过单独、可信渠道发送给该试用者（2026-09-11 起凭邀请码即可登录，无初始口令）。浏览器会在首屏显示邀请码登录、
AI 告知和年龄声明；会话令牌按上述 HTTPS 加密本机存储与刷新机制保留。试用者可在数据中心提交结构化反馈，
也可针对具体助手回复提交 OOC/记忆/安全反馈。

若邀请码遗失，无法找回：数据库只保存其哈希。先只读列出邀请元数据（不输出邀请码、
或任何令牌），找到要处理的 `invite_id`：

```bash
docker compose exec api node scripts/list-trial-invites.js --limit 20
```

撤销时必须复制该 `invite_id` 并给出显式确认。该操作会撤销该邀请的所有活动试用会话，
阻止后续登录；**不会**删除已绑定账户、对话、关系资产或反馈数据：

```bash
docker compose exec api node scripts/revoke-trial-invite.js --invite-id "<invite_id>" --confirm REVOKE
```

撤销旧邀请后，再创建新邀请。请在 API 容器内执行这些命令，且不要将命令输出中的任何
凭据保存到工单、聊天记录或 Git。

在邀请任何外部用户前，仍须按 PRD 7.0/7.1 取得“邀请制是否已构成向公众提供/上线服务、
哪些安全评估/备案/许可被触发”的书面结论；未确认前仅限开发者本人和受控本机验证。

在发出首个真实邀请码前，可运行不输出密钥、口令或模型正文的真实模型验收：

```bash
docker compose exec api npm run verify:closed-trial-qwen
```

只有该命令返回 `{"acceptance":"passed","provider":"qwen",...}`，才能把“真实 Qwen
调用已验证”写入试用记录；失败时先保留封闭试用关闭状态并排查供应商配置或审核链路。

## 三点五、监控与语义向量（P1-6/P1-4 新增）

- 指标：`GET /internal/metrics`（Prometheus 文本；审核员 Bearer 同其它 `/internal/*`）。
- **监控栈部署件已交付（2026-09-09）**：`deploy/monitoring/` 下有 Prometheus + Alertmanager + Grafana + postgres-exporter 的 compose 覆盖层、告警规则、Grafana 看板（P50/P90/P99、失败率、估算成本、单位成功成本、死信/注销积压/图片在途、PG 实例与审计行数）。运行方式：
  ```bash
  # 1) 放 bearer token（与 QIYU_REVIEWER_TOKENS 一致的静态令牌，供 Prometheus 抓取）
  echo -n "你的审核员token" > deploy/monitoring/secrets/api-bearer-token
  # 2) deploy/.env 配 GRAFANA_ADMIN_PASSWORD 与告警渠道（ALERT_PUSH_WEBHOOK_URL / ALERT_SMTP_*）
  # 3) 叠加启动
  docker compose -f deploy/docker-compose.yml -f deploy/monitoring/docker-compose.monitoring.yml up -d
  ```
  **诚实边界：本机未执行镜像拉取（磁盘受限），栈尚未实际运行**——`docker compose ... config` 结构校验通过；"已接入告警"须以实际 up 且触发过一次测试告警为准。postgres-exporter 提供 PG 全实例标准指标 + 自定义查询（库大小/TOP 表行数/迁移账本/审计追加行数）。
  注意：PG 模式下 `/internal/metrics` 是请求作用域样本，生产全实例口径仍需独立导出。
- 语义记忆向量：配置 `QIYU_LLM_PROVIDER=qwen + QWEN_API_KEY` 后资产索引与召回
  查询自动切换到 Qwen embedding（默认 `text-embedding-v4` 1024 维；
  `QWEN_EMBEDDING_MODEL`/`QWEN_EMBEDDING_DIMENSIONS` 可覆盖），未配置则回退确定性开发嵌入。
- 切换 embedding 模型版本后必须全量重建索引：

```bash
docker compose exec worker node scripts/rebuild-asset-embedding-index.js --dry-run  # 先看待重建数量
docker compose exec worker node scripts/rebuild-asset-embedding-index.js           # 入队后由向量队列完成
```

## 三点六、真实短信登录（P2-10 新增）

默认未配置时验证码走开发固定码（响应如实标注 `dev_code`）。真实通道需要腾讯云已审核签名与模板；个人开发者若控制台要求企业主体或未具备适用资格，应保持关闭，不得把开发固定码对外使用。配置以下环境变量后才可切换真实通道（随机 6 位码、响应不回显）：

```
QIYU_SMS_PROVIDER=tencent
QIYU_SMS_SDK_APP_ID / QIYU_SMS_SIGN_NAME / QIYU_SMS_TEMPLATE_ID   # 已审核的正文模板，占位 {1}=验证码
TENCENT_SECRET_ID / TENCENT_SECRET_KEY / TENCENT_REGION
```

反滥用随实现内置：每手机号 1 分钟 5 条 / 24 小时 10 条挑战，每条挑战错码 5 次作废。真实验收（发给你自己的手机）：

```bash
QIYU_SMS_VERIFY_PHONE=138... node scripts/verify-tencent-sms-provider.js   # 输出 acceptance=passed 才可记录“已验证”
```

当前仓库与本机 `deploy/.env` 未配置上述腾讯 SMS 字段及验收手机号，因此只有适配器、限流和契约测试证据，尚无真实短信送达证据。

## 三点七、成本看板与供应商账单对账

审核员可从独立运营台或 `GET /internal/cost-report` 查看按供应商/能力聚合的调用量、估算成本、失败率与 P50/P90/P99。费率通过 `QIYU_COST_RATE_CARD_JSON` 注入；告警阈值使用 `QIYU_ALERT_P99_LATENCY_MS`、`QIYU_ALERT_FAILURE_RATE` 与 `QIYU_ALERT_UNIT_COST_FEN`。

供应商账单必须另行导出为 JSON，并与同周期调用指标执行：

```bash
node scripts/reconcile-provider-bill.js --metrics=metrics.json --bill=bill.json --rate-card=rate-card.json [--bucket=day|month]
```

费率表支持三口径：固定价、按生效时间调价（`effective`，估算按调用当日仍在效的最近一档）、阶梯价（`tiers`，按单次输出 token 命档）；账单可带调整项 `adjustments: [{ kind, fen, note }]`（kind ∈ COUPON/FREE_CREDIT/REFUND/TAX/TIER_DELTA/OTHER）解释优惠券、代金券、退款与税差——`billed = estimated + Σadjustments ± 容差` 时才判 MATCHED。无 `created_at` 的历史埋点对时间档"不猜价"（计入 unpriced_calls）。
返回 `MATCHED` 才能作为该周期对账证据；退出码 2 表示金额差异待人工复核。**当前未导入真实供应商账单（本机仅以合成样例验证过程，含调整项 MATCHED/超差 REVIEW_REQUIRED 两路径），页面金额仅为费率估算，不能声称真实金额已核对。**

## 三点八、PWA、CI 与灰度边界

- Web 已提供 Manifest、静态壳 Service Worker、AES-GCM 会话令牌缓存与通用 Push 隐私载荷；尚无原生 App 构建、签名、应用商店发布或真实 Push 投递。
- `.github/workflows/ci.yml` 固化单元/契约、主浏览器、42 原型状态、运营台和 Compose 配置门禁；`real-provider-e2e.yml` 仅允许人工触发并从受控环境注入供应商密钥。
- `docker-compose.canary.yml` 提供独立 canary 实例语法和健康检查，但尚未接入真实流量分配、自动晋级或回滚控制面。
- 灾备当前只有删除账本重放和运维手册级演练，尚未在真实备份介质完成恢复验证。

## 四、非 Docker 备选（systemd 直跑）

适合与既有服务合用一台机器、不想再装容器的情况：

```bash
# 前提：node ≥22、PostgreSQL 16 + pgvector（可复用容器只跑数据库）
sudo cp deploy/qiyu-api.service deploy/qiyu-worker.service /etc/systemd/system/
# 按实际路径修改两个单元里的 WorkingDirectory/EnvironmentFile 后：
sudo systemctl daemon-reload && sudo systemctl enable --now qiyu-api qiyu-worker
journalctl -u qiyu-api -f                      # 日志
```

## 五、与既有 AI 质检系统共存

- 容器名已加 `qiyu-beta-` 前缀、compose 项目名 `qiyu`，与任何既有容器不冲突
- 端口：`deploy/.env` 的 `API_PORT` 按需错开（如 3001）；PostgreSQL 不对外暴露
- 资源：栖语栈峰值约 1.2GB 内存；质检系统推理高峰期二者会争抢，建议错峰或限流
  （`docker update --memory 1500m --memory-swap 1500m qiyu-beta-api` 可加内存上限）

## 六、升级路径（真实用户接入前的硬门槛）

公开运营前逐项确认适用法律义务、身份/年龄保障、供应商合同与删除、安全运营、数据恢复、容量及收费条件；具体适用性由正式法律意见确定，本手册不作新的法律结论。只有 production 组合与门禁真正接线并验收后才可启用，不能简单移除启动保护。
