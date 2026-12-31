# 栖语 Web · 杏桃微光

2026-12-31 · 这里包含本地邀请演示和共用前端模块。国内邮箱站从[邮箱入口](../../development/.email-release/candidate/apps/web/app.js)组合共用模块，实际界面见[最新图集](../../docs/screenshots/README.md#cn)。以下为历史版本说明。

更新：2026-10-22。当前为无框架 ES Module 前端，向同源 `/api/v1` 读取服务端事实。[设计规范](../../docs/design/DESIGN.md) · [产品状态](../../development/CURRENT_PRODUCT_STATUS.md) · [截图](../../docs/screenshots/README.md)

## 本地启动

项目根目录执行：

```powershell
cd apps/api
npm ci
npm start
```

访问 `http://127.0.0.1:3000/`。按告知、年龄声明、创建角色进入。直接查看合成角色可运行 `node apps/api/scripts/start-apricot-preview.js` 并打开 4314。内存预览重启即重置，不调用收费供应商，不能作为真实语音入口。不要另起跨端口静态服务。

`start-apricot-voice.js` 是显式授权的本机真实语音联调入口：读取根 .env，创建内存邀请服务；启动后拨打才产生供应商调用，文字仍为 Mock，账号/对话不持久。邀请码保存在 Git 忽略的 output，不得上传。在线持久化封测请按 deploy 说明操作。

## 当前页面

- 此刻：四功能卡、真实候选/确认回忆、站内通知。
- 陪伴：文字/SSE、转写回填、图片、语音朗读、实时通话与根部三点菜单。
- 回忆：候选确认、已确认关系资产/事件、来源、修订与删除。
- 我的：四步角色档案、独立人格版本、主动消息/静默、权益、数据、帮助与计划。
- 角色档案各步骤/形象选择只保留当前编辑会话草稿，刷新不保证恢复未提交内容。人格恢复从服务端历史快照创建新版本；不在本地伪造成功。
- 通知返回实际入口；数据与隐私位于我的。二级页统一标题、卡片、返回图标，详见[设计规范](../../docs/design/DESIGN.md)。

## 代码与缓存

`index.html` 加载基础样式、兼容样式，最后加载 `apricot.css`。当前缓存键 `20261021-chat-menu-v32`；`apricot-ui.js` 复用页面和组件，`app.js` 负责 API/导航/状态，`character-appearance.js` 管理形象。`realtime-call-client.js` 与 `call-client.js` 分别承担原生实时和播放管线。

Service Worker 只缓存静态壳，排除 API/internal/媒体。更新需核对入口、模块依赖和缓存键，不能仅改 index 或仅看本地截图。

## 认证、存储与事实边界

- 本地合成 Token 仅用于明确的本机开发；邀请模式必须使用登录/刷新得到的会话，不能回退开发 Token。
- 令牌实际持久化在 `localStorage`，不是 sessionStorage：安全上下文 AES-GCM，非导出密钥在 IndexedDB；非安全上下文存在 Base64 兼容路径，Base64 不是加密。使用 HTTPS，不能宣称“存储不可用绝不降级”。清除存储/主动退出或刷新失败会清除会话。
- 角色形象也保存在本机 localStorage；主题是当前渲染状态。角色、会话和消息有 GET 接口，重载后从服务端恢复，不再是“仅显示本次 POST”。
- API 决定年龄/告知、权益、回忆确认、版本、删除状态。浏览器不自行写 AGE_PASS、删除完成、虚构天数或语音时长。
- 转写确认回填输入框，用户自行发送；原音频删除结果以 API 为准。媒体经当前账户鉴权接口读取。
- 首页实时入口取决于 `trial-access.realtime_call.enabled`、邀请会话和角色状态；不能只把灰色改亮当成功能开通。
- 请求失败和 401/403/409/428 必须真实呈现。供应商错误不能用客户端假回复掩盖。
- 锁屏 Push 只有隐私载荷基础能力，没有真实订阅/送达证明。

## 验证

在 apps/api 执行 `npm test`、`npm run test:e2e-browser`，以及菜单、首页、聊天头部、通知、主动消息布局脚本。截图使用隔离 Edge/合成账号，不调用真实媒体。

用户反馈 Android Chrome 基础中文输入、多行/键盘开合和语音正常；未覆盖的权限拒绝、弱网、后台恢复、全部机型及量化音质仍需真机验收。不能宣称全状态 100% 一致。
