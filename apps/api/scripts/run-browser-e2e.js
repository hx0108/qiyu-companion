'use strict';

// 浏览器全链路 E2E（P1-5）：把 development/LOCAL_BROWSER_QA_2026-09-05.md 的人工
// 验收路径固化为可重复回归——必要告知 → 年龄声明 → 角色创建 → 对话（SSE 回放）→
// 回忆页待确认 → TTS 未启用降级 → 时间线 → 数据中心保留期切换 → 日夜主题。
// 环境：内存开发 Store、Mock 回复生成器；浏览器用系统 Edge（channel: msedge，
// 不下载 Chromium）。外部供应商、支付、年龄核验与生产删除不在本链路内。
// 报告写入 development/eval/browser-e2e-YYYY-MM-DD.md，截图写入 output/playwright/。
//

const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/app');
const { DevelopmentStore } = require('../src/domain/store');
const { createQwenReplyGenerator } = require('../src/providers/qwen-adapter');
const { createTencentTextModeratorFromEnvironment, createTencentImageModeratorFromEnvironment } = require('../src/providers/tencent-moderation-adapter');
const { createTencentAsrTranscriberFromEnvironment } = require('../src/providers/tencent-asr-adapter');
const { createTencentTtsGeneratorFromEnvironment } = require('../src/providers/tencent-tts-adapter');
const { createTencentHunyuanImageGeneratorFromEnvironment } = require('../src/providers/tencent-hunyuan-image-adapter');
const { createTencentCosPrivateImageStoreFromEnvironment } = require('../src/media/tencent-cos-private-image-store');
const { createTencentCosPrivateMediaStoreFromEnvironment } = require('../src/media/tencent-cos-private-media-store');
const { fetchTencentGeneratedImage } = require('../src/media/tencent-image-result-fetcher');
const { MediaEntitlementService } = require('../src/domain/media-entitlement-service');
const { mockLifeEventExtractor } = require('../src/domain/mock-adapter');
const { startLifeEventExtractionWorker } = require('../src/domain/life-event-extraction-worker');
const { startFollowupWorker } = require('../src/domain/followup-worker');
const { parseDevFlags } = require('../src/development/dev-flags');
const { launchIsolatedBrowser } = require('./isolated-browser');
const { createControlledPng } = require('./controlled-probe-png');

// 2 秒 16k PCM16 连续正弦（640Hz、幅值 0.25）：Chromium 以 --use-file-for-
// fake-audio-capture 循环播放，为免提 VAD 提供恒定高于阈值的能量。
function writeContinuousToneWav(filePath, { seconds = 2, rate = 16_000 } = {}) {
  const samples = rate * seconds;
  const pcm = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) {
    pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 640 * index) / rate) * 0.25 * 0x7fff), index * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(filePath, Buffer.concat([header, pcm]));
}

function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`);
}

async function main() {

  // 假麦克风音源：Chromium 默认假设备是间歇蜂鸣（<250ms），免提自动开回合需要
  // ≥250ms 持续起说能量，必须换成受控的连续正弦（640Hz、幅值 0.25、2 秒循环）。
  const fakeMicWav = path.join(require('node:os').tmpdir(), 'qiyu-e2e-fake-mic.wav');
  writeContinuousToneWav(fakeMicWav);
  const realQwen = process.env.QIYU_E2E_REAL_QWEN === '1';
  const realTencentMedia = process.env.QIYU_E2E_REAL_TENCENT_MEDIA === '1';
  if (realTencentMedia && !realQwen) throw new Error('QIYU_E2E_REAL_TENCENT_MEDIA=1 requires QIYU_E2E_REAL_QWEN=1.');
  const store = new DevelopmentStore();
  const replyGenerator = realQwen ? createQwenReplyGenerator(process.env) : null;
  if (realQwen && !replyGenerator) throw new Error('QIYU_E2E_REAL_QWEN=1 requires QIYU_LLM_PROVIDER=qwen and QWEN_API_KEY.');
  const providerRuntime = realTencentMedia ? createTencentMediaRuntime(process.env, store) : createMockContextImageRuntime();
  // 六项能力 A1：陪伴连续性场景走确定性 mock 提取器（关键词→固定候选），
  // 开关全开；内存 worker 500ms 轮询，回忆页读取待确认项。
  // 六项能力 A2：跟进调度 worker 同场启动（composer=null 走模板措辞）。
  // 六项能力 A3：计划/卡片/审批三开关同场开启（createApp 默认 mock 提议器）。
  const a1DevFlags = parseDevFlags({ QIYU_DEV_FLAGS: 'LIFE_EVENTS,MEMORY_REFERENCES,FOLLOWUP_DISPATCH,COMPANION_PLANS,ARTIFACT_CARDS,ACTION_EXECUTION' });
  const a1Worker = startLifeEventExtractionWorker(store, mockLifeEventExtractor, { intervalMs: 500 });
  const followupWorker = startFollowupWorker(store, null, { intervalMs: 500, workerId: 'e2e-followup' });
  const server = createApp({ store, ...(replyGenerator ? { replyGenerator } : {}), ...providerRuntime.appOptions, voiceCallEnabled: true, devFlags: a1DevFlags });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const { browser, close: closeBrowser } = await launchIsolatedBrowser({ channel: process.env.QIYU_E2E_BROWSER_CHANNEL || 'msedge', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${fakeMicWav.replace(/\\/g, '/')}`] });
  const page = await browser.newPage({ serviceWorkers: 'block', timezoneId: fixtureTimeZone });
  const consoleErrors = [];
  const expectedFailures = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${String(error?.message || error)}`));
  page.on('response', (response) => {
    // 默认模式下 TTS 未启用是预期降级；真实媒体模式不豁免供应商失败。
    const expectedDisabledTts = !realTencentMedia && response.status() === 503
      && /\/messages\/[^/]+\/tts-(?:jobs|stream)(?:\?|$)/.test(response.url());
    if (response.status() >= 500 && !expectedDisabledTts) {
      expectedFailures.push(`${response.status()} ${response.url().replace(base, '')}`);
    }
  });

  const backToChat = async () => {
    // Navigation is ignored while an API mutation is busy. Wait for that
    // operation to settle before clicking a back control that remains visible.
    await page.waitForFunction(() => document.querySelector('#app')?.getAttribute('aria-busy') !== 'true', null, { timeout: 10_000 });
    const back = page.locator('[data-action="back-chat"]');
    const notificationBack = page.locator('[data-action="back-notifications"]');
    if (await notificationBack.count() > 0) { await notificationBack.click(); }
    else if (await back.count() > 0) { await back.first().click(); }
    else {
      const generic = page.locator('button', { hasText: '返回' }).first();
      if (await generic.count() > 0) await generic.click();
    }
    // Secondary pages return to their real origin; explicitly enter chat.
    if (await page.locator('nav.apricot-nav').count()) await page.getByRole('button', { name: '陪伴', exact: true }).click();
    await page.waitForSelector('nav.apricot-nav', { timeout: 10_000 });
    await page.waitForSelector('#message-form textarea:not(:disabled)', { timeout: 10_000 });
  };
  const steps = [];
  // --only <scenario>：只跑该场景的前置 setup 与场景步骤（其余记 SKIP，
  // 门禁判定不计失败）。npm run test:e2e-companion-continuity 用它。
  const cliArgs = process.argv.slice(2);
  const onlyIndex = cliArgs.indexOf('--only');
  const onlyScenario = onlyIndex >= 0 ? cliArgs[onlyIndex + 1] : null;
  const ONLY_SCENARIO_STEPS = {
    'companion-continuity': ['必要告知', '年龄声明', '角色创建', '对话：', 'A1 ', 'A2 ', 'A3 ']
  };
  const step = async (name, run) => {
    if (onlyScenario && ONLY_SCENARIO_STEPS[onlyScenario] && !ONLY_SCENARIO_STEPS[onlyScenario].some((prefix) => name.startsWith(prefix))) {
      steps.push({ name, status: 'SKIP', detail: `--only ${onlyScenario}` });
      return;
    }
    try {
      await run();
      steps.push({ name, status: 'PASS', detail: '' });
    } catch (error) {
      steps.push({ name, status: 'FAIL', detail: String(error?.message || error).slice(0, 300) });
      // Preserve the failed UI before browser teardown. Synthetic E2E content
      // contains no account credentials; do not capture request headers/storage.
      const evidenceDir = browserEvidenceDirectory();
      fs.mkdirSync(evidenceDir, { recursive: true });
      const evidenceName = `browser-e2e-failure-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      await page.screenshot({ path: path.join(evidenceDir, `${evidenceName}.png`), fullPage: true }).catch(() => {});
      const ui = await page.evaluate(() => ({ title: document.querySelector('#app-title')?.textContent ?? null, body: document.body.innerText.slice(0, 18000), buttons: [...document.querySelectorAll('[data-action]')].map((button) => ({ action: button.dataset.action, disabled: button.disabled, text: button.textContent?.trim().slice(0, 80) })) })).catch(() => null);
      fs.writeFileSync(path.join(evidenceDir, `${evidenceName}.json`), JSON.stringify({ failed_step: name, error: String(error?.stack || error), ui, console_errors: consoleErrors, server_errors: expectedFailures, steps }, null, 2), 'utf8');
      const failedReportDir = browserReportDirectory();
      fs.mkdirSync(failedReportDir, { recursive: true });
      fs.writeFileSync(path.join(failedReportDir, `browser-e2e-${new Date().toISOString().slice(0, 10)}.md`), renderReport(steps, consoleErrors, expectedFailures, false, realQwen, realTencentMedia), 'utf8');
      throw error;
    }
  };
  const screenshotDir = browserEvidenceDirectory();
  fs.mkdirSync(screenshotDir, { recursive: true });

  try {
    await step('必要告知：全部勾选后入口解锁并提交回执', async () => {
      await page.goto(base, { waitUntil: 'networkidle' });
      // 应用壳 ES 模块加载在负载下可能慢于 networkidle：显式等待渲染而非一次性计数。
      const checkboxes = page.locator('[data-notice-check]');
      await checkboxes.first().waitFor({ state: 'visible', timeout: 15_000 });
      assert(await checkboxes.count() > 0, '应渲染系统告知勾选框');
      const submit = page.locator('[data-action="submit-notices"]');
      assert(await submit.isDisabled(), '未勾选时继续按钮应禁用');
      for (const box of await checkboxes.all()) await box.check();
      assert(!await submit.isDisabled(), '全选后继续按钮应可用');
      await submit.click();
      await page.waitForSelector('#age-form', { timeout: 10_000 });
    });

    await step('年龄声明：提交后进入角色创建', async () => {
      await page.locator('#age-form [name="adult_confirmed"]').check();
      await page.locator('[name="birth_date"]').fill('1993-05-20');
      await page.locator('#age-form button[type="submit"], #age-form .btn-primary').first().click();
      await page.waitForSelector('#character-form', { timeout: 10_000 });
    });

    await step('角色创建：原创确认后进入对话页', async () => {
      await page.locator('#character-form [name="character_name"]').fill('E2E 角色');
      await page.locator('#character-form [name="rights_confirmed"]').check();
      await page.locator('#character-form button[type="submit"], #character-form .btn-primary').first().click();
      await page.waitForSelector('#message-form', { timeout: 15_000 });
    });

    if (realTencentMedia) {
      await step('媒体权益：审核员受控授予单周期开发订阅', async () => {
        const response = await fetch(`${base}/internal/subscriptions/manual-grant`, {
          method: 'POST', headers: reviewerHeaders(), body: JSON.stringify({ account_id: 'acct_dev_alice', sku: 'qiyu_public_monthly_v1', reason: '同会话真实腾讯媒体浏览器验收' })
        });
        const payload = await response.json();
        assert(response.ok && payload.subscription?.state === 'ACTIVE', `媒体权益授予失败：${response.status} ${payload.error?.code || ''}`);
      });
    }

    await step(realQwen ? '对话：真实 Qwen 回复经 SSE 回放完整呈现' : '对话：Mock 回复经 SSE 回放完整呈现', async () => {
      await page.locator('#message-form [name="message"]').fill(realTencentMedia ? '请用一句简短中文问候我，不要解释。' : '今天下班好累呀');
      await page.locator('#message-form .send').click();
      // 真实 Qwen 的服务端生成预算为 20 秒，另留渲染与 SSE 回放余量；Mock
      // 仍会立即通过，不能用其 15 秒等待时间约束真实供应商链路。
      await page.waitForSelector('article.message.ai .bubble', { timeout: realQwen ? 45_000 : 15_000 });
      if (realQwen) {
        const assistant = [...store.messages.values()].filter((message) => message.actor === 'ASSISTANT').at(-1);
        assert(assistant?.provider === 'qwen' && assistant.ai_generated === true, `真实对话未由 Qwen 完成：${assistant?.provider || 'missing'}`);
        assert((await page.locator('article.message.ai .bubble').last().innerText()).trim().length > 0, 'Qwen 回复应完整回放到浏览器');
      } else {
        await page.waitForFunction(() => document.body.innerText.includes('开发 Mock 已收到'), null, { timeout: 15_000 });
      // 滚动交互：回复渲染后对话必须停留在最新消息，不得跳回最早对话。
      await page.waitForFunction(() => { const el = document.querySelector('.chat-scroll'); return el && el.scrollHeight - el.scrollTop - el.clientHeight < 160; }, null, { timeout: 15_000 });
      // 回看保护：手动滚到顶部再触发重渲染（日夜主题切换），阅读位置必须保持。
      await page.evaluate(() => { const el = document.querySelector('.chat-scroll'); el.scrollTop = 0; });
      await page.getByRole('button', { name: '我的', exact: true }).click();
      await page.locator('[data-action="toggle-theme"]').click();
      await page.locator('[data-action="toggle-theme"]').click();
      await page.getByRole('button', { name: '陪伴', exact: true }).click();
      const preserved = await page.evaluate(() => document.querySelector('.chat-scroll').scrollTop < 60);
      assert(preserved, '回看历史时重渲染不得改变阅读位置');
      await page.evaluate(() => { const el = document.querySelector('.chat-scroll'); el.scrollTop = el.scrollHeight; });
      }
    });

    if (!realTencentMedia) {
      await step('按住说话：长按录音、浏览器转 WAV、转写自动确认后直接回填输入框不发送', async () => {
        await page.context().grantPermissions(['microphone'], { origin: base });
        const beforeMessages = store.messages.size;
        // 微信式输入区：按住说话胶囊只在语音模式下出现，先切换再长按。
        await page.locator('[data-action="enter-voice-mode"]').click();
        const button = page.locator('[data-action="hold-asr"]');
        const box = await button.boundingBox(); assert(box, '按住说话按钮应可见');
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
        await page.waitForSelector('[data-action="hold-asr"][data-recording="true"]', { timeout: 10_000 });
        await page.waitForTimeout(700); await page.mouse.up();
        // 无确认面板：转写完成后自动确认（触发原始音频删除），文字直达发送框。
        await page.waitForFunction(() => document.querySelector('#message-form [name="message"]')?.value.includes('浏览器录音'), null, { timeout: 15_000 });
        assert(!(await page.locator('#asr-edit').count()), '不应再出现“检查转写后再发送”确认面板');
        assert(store.messages.size === beforeMessages, '转写回填不得自动发送');
        assert([...store.mediaAssets.values()].some((item) => item.type === 'ASR_INPUT_AUDIO'), '确认后服务端应已受理原始音频删除流程');
        await page.locator('#message-form [name="message"]').fill('');
      });
    }

    if (!realTencentMedia) {
      await step('聊天图片：私密上传、前审、消息气泡展示与删除立即失效', async () => {
        await page.locator('#context-image-file').setInputFiles({ name: 'qiyu-context.png', mimeType: 'image/png', buffer: createControlledPng() });
        await page.waitForFunction(() => document.body.innerText.includes('图片状态：可用'), null, { timeout: 15_000 });
        await page.locator('#message-form [name="message"]').fill('只描述你能确定的画面。');
        await page.locator('#message-form .send').click();
        await page.waitForFunction(() => document.querySelectorAll('article.message.me .context-image-thumb').length > 0, null, { timeout: 15_000 });
        const asset = [...store.mediaAssets.values()].find((item) => item.type === 'USER_CONTEXT_IMAGE');
        assert(asset?.state === 'AVAILABLE' && asset.message_id, '已审核图片应绑定用户消息');
        await page.locator(`[data-action="delete-context-image"][data-asset-id="${asset.asset_id}"]`).click();
        await page.waitForFunction(() => document.body.innerText.includes('图片附件 · 已删除'), null, { timeout: 15_000 });
        assert(store.mediaAssets.get(asset.asset_id)?.state === 'DELETED', '删除后资产应立即不可用于模型上下文');
        assert(!providerRuntime.objects.has(asset.object_key), '私有 Mock 对象应已删除');
      });
    }

    if (!realTencentMedia) {
      await step('旧通话客户端兼容（非公开入口）：免提上传→静音断句→转写回复→挂断落库', async () => {
        // Compatibility harness explicitly substitutes only the local module's
        // client constructor. This is not evidence for the public native UI;
        // verify-native-call-browser.js covers that unchanged entry point.
        const legacyModule = async route => {
          const response = await route.fetch();
          const body = (await response.text())
            .replace("import { AudioOutPipeline }", "import { CallSessionClient, AudioOutPipeline }")
            .replace("if (!realtimeCallAvailable())", "if (!state.voiceCallEnabled)")
            .replaceAll('realtimeCallAvailable() && characterId()', 'state.voiceCallEnabled && characterId()')
            .replace("const mode = 'native-realtime';", "const mode = 'legacy-compatibility';")
            .replace('new RealtimeCallClient({', 'new CallSessionClient({');
          await route.fulfill({ response, body });
        };
        await page.route('**/app.js?*', legacyModule);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('[data-action="start-call"]').waitFor();
        // 通话受理前有语音额度预检：先开通 7 天完整体验（ASR 10 分钟 / TTS 30 分钟）。
        const trialResponse = await fetch(`${base}/api/v1/subscription-trials`, {
          method: 'POST', headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': 'e2e-call-trial' }, body: '{}'
        });
        assert(trialResponse.ok, `通话前试用开通失败：HTTP ${trialResponse.status}`);
        // 播放中打断依赖真实 TTS 音频（引擎级打断/打断账本由 call-turn-engine 单测覆盖）。
        const asrAssetsBefore = [...store.mediaAssets.values()].filter((item) => item.type === 'ASR_INPUT_AUDIO').length;
        const beforeUsage = [...store.dailyChatUsage.values()].reduce((sum, item) => sum + item.chat_rounds, 0);
        const beforeCalls = store.callSessions.size;
        const beforeTurns = store.callTurns.size;
        // 服务端事实轮询：免提状态机的终局以落库为准（DOM 不再展示字幕）。
        const waitForStore = async (predicate, timeout, label) => {
          const started = Date.now();
          while (Date.now() - started < timeout) {
            if (predicate()) return;
            await page.waitForTimeout(200);
          }
          assert(false, `等待超时：${label}`);
        };
        // 线上事件断言：在页面内克隆 SSE 响应体（Playwright 的 response.text()
        // 对长流可能拿不全）。
        await page.evaluate(() => {
          window.__sseTexts = [];
          const originalFetch = window.fetch.bind(window);
          window.fetch = async (...args) => {
            const response = await originalFetch(...args);
            const url = typeof args[0] === 'string' ? args[0] : args[0]?.url ?? '';
            if (url.includes('/call-turn-streams/')) {
              response.clone().text().then((text) => window.__sseTexts.push(text)).catch(() => {});
            }
            return response;
          };
        });
        await page.locator('[data-action="start-call"]').click();
        await page.waitForSelector('.call-screen', { timeout: 15_000 });
        // 免提核心：接通后假麦克风是持续音源，监听态应自动开回合（无需任何按键）。
        try {
          await waitForStore(() => [...store.callTurns.values()].some((turn) => turn.state === 'UPLOADING'), 15_000, '免提自动开回合（假音源持续起说能量）');
        } catch (error) {
          const dump = await page.evaluate(() => ({
            phase: window.__qiyuCall?.phase ?? null,
            muted: window.__qiyuCall?.muted ?? null,
            hasMic: Boolean(window.__qiyuCall?.mic),
            lastRms: window.__qiyuCall?.mic?.lastRms ?? null,
            bucketLen: window.__qiyuCall?.mic?.bucket?.length ?? null,
            uploading: window.__qiyuCall?.mic?.uploading ?? null,
            status: document.getElementById('call-status')?.textContent ?? null,
            contextState: window.__qiyuCall?.context?.state ?? null,
            callId: window.__qiyuCall?.call?.call_id ?? null,
            turn: window.__qiyuCall?.turn?.turn_id ?? null,
            lastTurnError: window.__qiyuCall?.lastTurnError ?? null
          }));
          console.error('[call-debug]', JSON.stringify(dump));
          throw error;
        }
        await page.waitForTimeout(2_600); // 攒满至少一个 2 秒分块上传
        // 静音 = 说完了：结束当前回合并暂停聆听（也防止音源引发下一个自动回合）。
        await page.locator('[data-action="call-mute"]').click();
        try {
          await waitForStore(() => [...store.callTurns.values()].some((turn) => turn.state === 'COMPLETED'), 20_000, '回合自动断句后 COMPLETED');
        } catch (error) {
          const dump = await page.evaluate(() => ({
            phase: window.__qiyuCall?.phase ?? null,
            muted: window.__qiyuCall?.muted ?? null,
            turnId: window.__qiyuCall?.turn?.turn_id ?? null,
            turnState: window.__qiyuCall?.turn?.state ?? null,
            lastTurnError: window.__qiyuCall?.lastTurnError ?? null,
            sseCount: (window.__sseTexts ?? []).length,
            sseText: (window.__sseTexts ?? []).map((text) => text.slice(0, 160)).join(' || ').slice(0, 400),
            status: document.getElementById('call-status')?.textContent ?? null
          }));
          console.error('[call-debug-finish]', JSON.stringify(dump), 'serverTurns=', JSON.stringify([...store.callTurns.values()].map((turn) => ({ id: turn.turn_id, state: turn.state }))));
          throw error;
        }
        await page.locator('[data-action="call-hangup"]').click();
        await page.waitForSelector('.call-record-card', { timeout: 15_000 });
        const card = await page.locator('.call-record-card').last().innerText();
        assert(card.includes('通话结束'), `通话记录卡片应含结束摘要：${card}`);
        // 线上事件：问候与回合都走同一管线（accepted/transcript/text/completed）。
        const sseText = await page.evaluate(() => window.__sseTexts.join('\n'));
        assert(sseText.includes('call.turn.accepted'), 'SSE 应有 accepted 事件');
        assert(sseText.includes('"kind":"greeting"'), '问候流应标记 kind=greeting');
        assert(sseText.includes('call.turn.transcript') && sseText.includes('这是一段浏览器录音。'), 'SSE 应有转写事件');
        assert(sseText.includes('call.turn.text'), 'SSE 应有回复字幕事件');
        assert(sseText.includes('call.turn.completed'), 'SSE 应有 completed 终局事件');
        // 服务端事实：ENDED 终态、恰好一个 COMPLETED 回合、无新增 ASR_INPUT_AUDIO 资产。
        assert(store.callSessions.size === beforeCalls + 1, '应恰好新增一场通话');
        const call = [...store.callSessions.values()].at(-1);
        assert(call.state === 'ENDED' && call.end_reason === 'USER_HANGUP', `通话应 ENDED/USER_HANGUP：${call.state}/${call.end_reason}`);
        const turns = [...store.callTurns.values()].filter((turn) => turn.call_id === call.call_id);
        assert(store.callTurns.size === beforeTurns + 1, `静音后不得再自动开回合：${store.callTurns.size - beforeTurns} 个`);
        assert(turns.length === 1 && turns[0].state === 'COMPLETED', `回合应 COMPLETED：${turns.map((turn) => turn.state).join(',')}`);
        assert(turns[0].audio_bytes > 0 && turns[0].chunk_count >= 1, '边录边传的音频应有字节与分块落账');
        const asrAssetsAfter = [...store.mediaAssets.values()].filter((item) => item.type === 'ASR_INPUT_AUDIO').length;
        assert(asrAssetsAfter === asrAssetsBefore, `通话用户音频不得建 ASR_INPUT_AUDIO 资产（仅内存口径）：${asrAssetsBefore}→${asrAssetsAfter}`);
        assert(call.asr_seconds_used >= 1, `ASR 秒数应按实际结算：${call.asr_seconds_used}`);
        const afterUsage = [...store.dailyChatUsage.values()].reduce((sum, item) => sum + item.chat_rounds, 0);
        assert(afterUsage === beforeUsage + 1, `日对话额度应 +1：${beforeUsage}→${afterUsage}`);
        // 挂断后聊天流应以 USER 转写消息 + 通话消息延续（call_session_id 标记）。
        const callMessages = [...store.messages.values()].filter((message) => message.call_session_id === call.call_id);
        assert(callMessages.some((message) => message.actor === 'USER' && message.text === '这是一段浏览器录音。'), '转写应以 USER 消息落库并带通话标记');
        assert(callMessages.some((message) => message.actor === 'ASSISTANT' && message.text.includes('开发 Mock 已收到')), '回复应落库并带通话标记');
        await page.unroute('**/app.js?*', legacyModule);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: '陪伴', exact: true }).click();
        await page.locator('#message-form textarea:not(:disabled)').waitFor();
      });
    }

    if (!realQwen) {
      await step('记忆拒绝撤销：不记住后 30 秒内可由服务端恢复候选', async () => {
        await openMemoryReview(page);
        const reject = page.locator('[data-action="reject-inline-candidate"]').first();
        const candidateId = await reject.getAttribute('data-candidate-id');
        await reject.click();
        const undo = page.locator('[data-action="undo-memory-reject"]');
        await undo.waitFor({ state: 'visible', timeout: 10_000 });
        await undo.click();
        await page.locator(`[data-action="reject-inline-candidate"][data-candidate-id="${candidateId}"]`).waitFor();
        await backToChat();
      });
    }

    // ---- 陪伴连续性（六项能力 A1）：提取→确认→来源→修订→删除 全链路 ----
    // mock 提取器关键词触发；worker 500ms 轮询，等待提取完成后在回忆页刷新。
    await step('A1 提取确认：说“周五面试”→回忆页→补具体时间保存确认', async () => {
      await backToChat();
      await page.locator('#message-form [name="message"]').fill('我周五要去面试，好紧张');
      await page.locator('#message-form .send').click();
      // Node 侧先等提取 worker 产出 life_event 候选（500ms 轮询 worker 与 UI
      // 刷新存在时序差；不等的话横幅轮询会抢在候选落库前超时）。
      await new Promise((resolve, reject) => {
        const started = Date.now();
        const timer = setInterval(() => {
          if ([...store.candidates.values()].some((item) => item.type === 'life_event' && item.state === 'CANDIDATE')) { clearInterval(timer); resolve(); }
          else if (Date.now() - started > 10_000) { clearInterval(timer); reject(new Error('提取 worker 未在 10 秒内产出 life_event 候选')); }
        }, 200);
      });
      await openPendingLifeEvent(page, store);
      await page.waitForSelector('#life-event-title', { timeout: 10_000 });
      assert((await page.locator('#life-event-title').inputValue()).includes('面试'), '候选标题应含面试');
      await page.locator('#life-event-scheduled-at').fill('2026-10-02T14:30');
      await page.locator('[data-action="confirm-edited-candidate"]').click();
      await page.locator('#app[data-route="assets"]:not([aria-busy="true"])').waitFor();
      await backToChat();
      const events = [...store.lifeEvents.values()].filter((event) => !event.deleted_at);
      assert(events.length === 1, `应恰好确认一个生活事件，实际 ${events.length}`);
      assert(events[0].scheduled_at === '2026-10-02T06:30:00.000Z', `补时间应固化为 UTC ISO（本地 +08:00），实际 ${events[0].scheduled_at}`);
      assert(events[0].clarification_required === false, '补全日期后不应再要求澄清');
    });

    await step('A1 来源与注入：新回复“本轮参考”面板显示事件可用；时间线筛选事件可见', async () => {
      await page.locator('#message-form [name="message"]').fill('帮我加油打打气');
      await page.locator('#message-form .send').click();
      await page.waitForFunction(() => document.querySelector('#app')?.getAttribute('aria-busy') !== 'true');
      await page.locator('[data-action="open-chat-menu"]').click();
      await page.locator('.apricot-chat-menu [data-action="latest-memory-refs"]').click();
      await page.waitForSelector('.memory-ref-row.available', { timeout: 10_000 });
      const refText = await page.locator('.memory-ref-list').innerText();
      assert(refText.includes('面试'), '来源面板应显示已确认事件');
      await page.locator('[data-action="close-memory-refs"]').click();
      await backToChat();
      await page.locator('nav.bottom-nav [data-action="open-assets"]').click();
      await page.getByText('更多回忆管理', { exact: true }).click();
      await page.waitForSelector('[data-timeline-filter="event"]', { timeout: 10_000 });
      await page.locator('[data-timeline-filter="event"]').click();
      await page.waitForSelector('[data-entry-type="LIFE_EVENT"]', { timeout: 10_000 });
    });

    await step('A1 修订与删除：时间线改期成功；删除带回执且列表即刻不可见', async () => {
      page.on('dialog', (dialog) => dialog.accept().catch(() => {}));
      const lifeEventResponses = [];
      page.on('response', (response) => {
        if (response.url().includes('/life-events/')) lifeEventResponses.push(`${response.request().method()} ${response.status()}`);
      });
      await page.locator('[data-entry-type="LIFE_EVENT"] [data-action="revise-event"]').click();
      await page.waitForSelector('#event-revise-scheduled-at', { timeout: 10_000 });
      await page.locator('#event-revise-scheduled-at').fill('2026-10-05T09:00');
      await page.locator('[data-action="submit-event-revision"]').click();
      await page.waitForFunction(() => document.body.innerText.includes('事件已修订'), null, { timeout: 10_000 }).catch(() => {
        throw new Error(`修订未生效；life-events 响应：${lifeEventResponses.join('、') || '无请求发出'}`);
      });
      const revised = [...store.lifeEvents.values()].find((event) => !event.deleted_at);
      assert(revised?.version === 2, `修订后投影版本应为 2，实际 ${revised?.version}`);
      assert(revised?.scheduled_at === '2026-10-05T01:00:00.000Z', `改期应固化为 UTC ISO，实际 ${revised?.scheduled_at}`);

      // The UI fetches the impact preview before it asks for confirmation.
      const [deletion] = await Promise.all([
        page.waitForResponse(res => res.request().method() === 'DELETE' &&
          new URL(res.url()).pathname.endsWith('/life-events/' + revised.event_id), { timeout: 10_000 }),
        await page.locator('[data-entry-type="LIFE_EVENT"] [data-action="delete-event"]').click()
      ]);
      assert(deletion.ok(), '事件删除需要成功回执，实际 HTTP ' + deletion.status());
      assert([...store.lifeEvents.values()].every((event) => event.deleted_at), '删除后所有事件投影都应标记 deleted');
      await page.waitForFunction(() => !document.querySelector('[data-entry-type="LIFE_EVENT"]'), null, { timeout: 10_000 });
    });

    // ---- 跟进调度（六项能力 A2）：确认事件→单独开启提醒→到期投递→每日一条 ----
    // 确认事件 ≠ 允许提醒：投递必须经时间线「提醒我」单独许可；Worker 500ms
    // 轮询；投递物=聊天流 ASSISTANT 消息（provider='proactive-followup'，主动
    // 角标 + 事件来源引用）。
    await step('A2 开启提醒：时间线「提醒我」→ 许可与任务落库（确认≠允许）', async () => {
      // 宿主机时钟可能落在默认静默窗口（23-8，UTC 轴）导致 DEFER 不投递。
      // HTTP 校验拒绝起止相同（0-0），改用反向窗口：非静默=当前与下一个 UTC
      // 小时（start=(h+2)%24、end=h%24，跨回绕覆盖恰 22 小时静默）——任何时
      // 刻跑都至少有约 1 小时余量；h=22/23 时窗口自然翻成 start<end 形态。
      const currentUtcHour = new Date().getUTCHours();
      const prefsResponse = await fetch(`${base}/api/v1/proactive-preferences`, {
        method: 'PUT', headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': 'e2e-followup-prefs' },
        body: JSON.stringify({ enabled: true, quiet_start_hour: (currentUtcHour + 2) % 24, quiet_end_hour: currentUtcHour % 24 })
      });
      assert(prefsResponse.ok, `写静默偏好失败：HTTP ${prefsResponse.status}`);
      await backToChat(); // A1 场景结束在时间线页；发消息要先回聊天流。
      await confirmLifeEventCandidate(page, store, { message: '我明天上午要去考试，有点慌', localTime: toLocalInput(Date.now() + 90_000), titlePart: '考试' });
      await backToChat();
      await page.locator('nav.bottom-nav [data-action="open-assets"]').click();
      await page.waitForSelector('[data-entry-type="LIFE_EVENT"] [data-action="toggle-event-followup"]', { timeout: 10_000 });
      await page.locator('[data-entry-type="LIFE_EVENT"] [data-action="toggle-event-followup"]').click();
      await page.waitForFunction(() => document.body.innerText.includes('跟进许可已开启'), null, { timeout: 10_000 });
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline && ![...store.followupJobs.values()].some((job) => job.state === 'PENDING')) await page.waitForTimeout(200);
      assert([...store.followupJobs.values()].some((job) => job.state === 'PENDING'), '开启提醒后服务端应有 PENDING 调度任务');
      assert([...store.followupGrants.values()].some((grant) => grant.state === 'ACTIVE'), '开启提醒后应有 ACTIVE 许可');
      assert((await page.locator('[data-entry-type="LIFE_EVENT"]').innerText()).includes('提醒已开'), '事件卡应翻转显示提醒已开');
    });

    await step('A2 到期投递：due_at 到点→Worker 写进聊天流（主动角标+事件来源）', async () => {
      // UI 开启的 due=事件准点（90 秒后）；为快速验证投递，同 kind 重新 PUT 一
      // 个 3 秒后的 due_at——服务端语义=改期：旧许可失效、旧任务取消、新任务
      // 排期（PUT 幂等重放之外的 supersede 路径顺带被覆盖）。
      const event = [...store.lifeEvents.values()].find((item) => !item.deleted_at && (item.title ?? '').includes('考试'));
      assert(event, '应存在已确认的考试事件');
      const dueAt = new Date(Date.now() + 3_000).toISOString();
      const putResponse = await fetch(`${base}/api/v1/life-events/${encodeURIComponent(event.event_id)}/followup`, {
        method: 'PUT', headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': `e2e-followup-put-${Date.now()}` },
        body: JSON.stringify({ expected_version: event.version, followup_kind: 'BEFORE_EVENT', due_at: dueAt })
      });
      assert(putResponse.ok, `改期 PUT 失败：HTTP ${putResponse.status}`);
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline && ![...store.followupJobs.values()].some((job) => job.due_at === dueAt && job.state === 'PENDING')) await page.waitForTimeout(200);
      const superseded = [...store.followupJobs.values()].find((job) => job.due_at !== dueAt && job.state === 'CANCELLED');
      assert(superseded, '旧 due 的任务应随重新开启被取消（改期联动）');
      // 先等服务端终态再谈 UI：终态/错误直接进断言消息，避免 UI 超时掩盖根因。
      const publishDeadline = Date.now() + 12_000;
      let targetJob = null;
      while (Date.now() < publishDeadline) {
        targetJob = [...store.followupJobs.values()].find((job) => job.due_at === dueAt);
        if (targetJob && targetJob.state !== 'PENDING') break;
        await page.waitForTimeout(300);
      }
      assert(targetJob?.state === 'PUBLISHED',
        `到期任务应发布，实际 ${targetJob?.state}/${targetJob?.last_error ?? ''}；全部任务：${JSON.stringify([...store.followupJobs.values()].map((job) => ({ due: job.due_at, state: job.state, err: job.last_error ?? null })))}`);
      // 等投递：Worker 领取→模板措辞→evaluateFollowupPublish 放行→聊天流消息。
      // 主动消息不推送、前端也不轮询——用户下次回到应用（刷新）才从消息流
      // 读到，这正是站内投递的产品语义；E2E 用 reload 模拟「回到应用」。
      // Heartbeat requests continue after login; wait for the actual UI below.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: '陪伴', exact: true }).click();
      await page.waitForSelector('#message-form', { timeout: 15_000 });
      await page.waitForSelector('.proactive-flag', { timeout: 15_000 });
      const proactiveText = await page.locator('article.message.ai', { has: page.locator('.proactive-flag') }).last().innerText();
      assert(proactiveText.includes('考试安排'), `主动消息应含事件标题，实际：${proactiveText.slice(0, 80)}`);
      // 来源透明：主动消息自带 LIFE_EVENT 引用（「本轮参考」面板可查）。
      await page.locator('[data-action="open-chat-menu"]').click();
      await page.locator('.apricot-chat-menu [data-action="latest-memory-refs"]').click();
      await page.waitForSelector('.memory-ref-row.available', { timeout: 10_000 });
      const refText = await page.locator('.memory-ref-list').innerText();
      assert(refText.includes('考试安排'), '主动消息来源面板应显示事件');
      await page.locator('[data-action="close-memory-refs"]').click();
    });

    await step('A2 每日一条：同日第二任务到期被拒（EXPIRED 不补发）', async () => {
      await backToChat(); // 上一步结束在来源面板；发消息要先回聊天流。
      await confirmLifeEventCandidate(page, store, { message: '周末和朋友约了聚餐', localTime: toLocalInput(Date.now() + 90_000), titlePart: '聚餐' });
      const dinner = [...store.lifeEvents.values()].find((item) => !item.deleted_at && (item.title ?? '').includes('聚餐'));
      assert(dinner, '应存在已确认的聚餐事件');
      const putResponse = await fetch(`${base}/api/v1/life-events/${encodeURIComponent(dinner.event_id)}/followup`, {
        method: 'PUT', headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': `e2e-followup-put2-${Date.now()}` },
        body: JSON.stringify({ expected_version: dinner.version, followup_kind: 'BEFORE_EVENT', due_at: new Date(Date.now() + 3_000).toISOString() })
      });
      assert(putResponse.ok, `聚餐提醒 PUT 失败：HTTP ${putResponse.status}`);
      // Worker 领取后 evaluateFollowupPublish 命中每日一条（今天已发过主动消息）
      // → EXPIRED 终态，不补发过时提醒；聊天流与审计都不再增加。
      const deadline = Date.now() + 15_000;
      let dinnerJob = null;
      while (Date.now() < deadline) {
        dinnerJob = [...store.followupJobs.values()].find((job) => job.event_id === dinner.event_id && ['PENDING', 'LEASED', 'EXPIRED', 'PUBLISHED'].includes(job.state));
        if (dinnerJob && ['EXPIRED', 'PUBLISHED'].includes(dinnerJob.state)) break;
        await page.waitForTimeout(300);
      }
      assert(dinnerJob?.state === 'EXPIRED' && String(dinnerJob.last_error ?? '').includes('DAILY_LIMIT_REACHED'),
        `同日第二任务应 EXPIRED/DAILY_LIMIT_REACHED，实际 ${dinnerJob?.state}/${dinnerJob?.last_error}`);
      assert([...store.proactiveMessages.values()].filter((item) => item.kind === 'NORMAL').length === 1, '审计应仍只有一条 NORMAL');
      assert([...store.messages.values()].filter((message) => message.provider === 'proactive-followup').length === 1, '聊天流应仍只有一条主动消息');
      await backToChat();
    });

    // ---- 六项能力 A3：计划/卡片/审批 ----

    await step('A3 计划草案与接受：时间线「一起准备」→草案可编辑→接受+勾提醒→许可任务落库', async () => {
      // 造一个新的面试事件（mock 提取器关键词表只认「面试/考试/聚餐」等——
      // A1 的面试事件已在其删除步骤清空，这里复用面试关键词安全）。
      await backToChat();
      await confirmLifeEventCandidate(page, store, { message: '下周四要去公司参加复试面试，想提前练练', localTime: toLocalInput(Date.now() + 120_000), titlePart: '面试' });
      const interview = [...store.lifeEvents.values()].find((item) => !item.deleted_at && (item.title ?? '').includes('面试'));
      assert(interview, '应存在已确认的面试事件');
      // 时间线事件卡「一起准备」→ 草案（mock 提议器固定三步）+ 聊天卡片消息。
      await page.locator('nav.bottom-nav [data-action="open-assets"]').click();
      await page.waitForSelector(`[data-entry-type="LIFE_EVENT"] [data-action="create-plan-for-event"][data-event-id="${interview.event_id}"]`, { timeout: 10_000 });
      await page.locator(`[data-entry-type="LIFE_EVENT"] [data-action="create-plan-for-event"][data-event-id="${interview.event_id}"]`).click();
      await page.waitForFunction(() => document.body.innerText.includes('草案'), null, { timeout: 10_000 });
      const draftPlan = [...store.companionPlans.values()].find((plan) => plan.event_id === interview.event_id && plan.state === 'DRAFT');
      assert(draftPlan, '服务端应有 DRAFT 计划');
      assert([...store.companionPlanSteps.values()].filter((step) => step.plan_id === draftPlan.plan_id).length === 3, 'mock 提议器固定三步');
      assert([...store.messages.values()].some((message) => message.provider === 'companion-card'), '草案创建写聊天卡片消息');
      // 计划页：编辑一步标题（行内输入 change 即存）→ 勾「到期提醒我」→ 接受。
      // 时间线页无底部导航，先返回聊天页再进计划页。
      await page.locator('[data-action="back-chat"]').first().click();
      await page.waitForSelector('#message-form', { timeout: 10_000 });
      await page.getByRole('button', { name: '我的', exact: true }).click();
      await page.locator('[data-action="open-plans"]').click();
      await page.waitForSelector('.plan-card .step-title-input', { timeout: 10_000 });
      const titleInput = page.locator('.plan-card .step-title-input').first();
      await titleInput.fill('对着镜子练一遍自我介绍');
      await titleInput.blur();
      await page.waitForFunction(() => document.body.innerText.includes('步骤已保存'), null, { timeout: 10_000 });
      assert([...store.companionPlanSteps.values()].some((step) => step.plan_id === draftPlan.plan_id && step.title === '对着镜子练一遍自我介绍'), '行内编辑已落库');
      await page.locator('.plan-followup-checkbox').check();
      await page.locator('[data-action="plan-accept"]').click();
      await page.waitForFunction(() => document.body.innerText.includes('计划已开始'), null, { timeout: 10_000 });
      // 先等服务端终态再断言（接受≠开提醒的例外：这里显式勾选了）。
      const activePlan = store.companionPlans.get(draftPlan.plan_id);
      assert(activePlan.state === 'ACTIVE', '计划应已接受为 ACTIVE');
      const linkedGrant = [...store.followupGrants.values()].find((grant) => grant.grant_id === activePlan.linked_followup_grant_id);
      assert(linkedGrant && linkedGrant.state === 'ACTIVE', '勾选提醒→linked 许可 ACTIVE');
      const linkedJob = [...store.followupJobs.values()].find((job) => job.grant_id === activePlan.linked_followup_grant_id);
      assert(linkedJob && linkedJob.state === 'PENDING', 'linked 任务 PENDING');
    });

    await step('A3 步骤与暂停恢复：勾 DONE→暂停撤 linked→恢复不补发', async () => {
      const activePlan = [...store.companionPlans.values()].find((plan) => plan.state === 'ACTIVE');
      assert(activePlan, '应有进行中计划');
      // 勾一个步骤 DONE（计划页 step-toggle）。
      await page.locator('[data-action="toggle-plan-step"]').first().click();
      await page.waitForFunction(() => [...document.querySelectorAll('.plan-card .step-state')].some((node) => node.textContent.includes('已完成')), null, { timeout: 10_000 });
      const doneStep = [...store.companionPlanSteps.values()].find((step) => step.plan_id === activePlan.plan_id && step.state === 'DONE');
      assert(doneStep, '步骤勾选落库 DONE');
      // 暂停：linked 许可撤销 + 在途任务取消。
      await page.locator('[data-action="plan-action"][data-plan-action="pause"]').click();
      await page.waitForFunction(() => document.body.innerText.includes('计划已暂停'), null, { timeout: 10_000 });
      const grantId = activePlan.linked_followup_grant_id;
      assert(store.followupGrants.get(grantId).state === 'REVOKED', '暂停撤销 linked 许可');
      assert([...store.followupJobs.values()].find((job) => job.grant_id === grantId).state === 'CANCELLED', 'linked 任务取消');
      // 恢复：不补发（无新任务），页面只有重新开启提醒的提示。
      await page.locator('[data-action="plan-action"][data-plan-action="resume"]').click();
      await page.waitForFunction(() => document.body.innerText.includes('已恢复'), null, { timeout: 10_000 });
      assert(store.companionPlans.get(activePlan.plan_id).state === 'ACTIVE', '恢复后计划 ACTIVE');
      assert([...store.followupJobs.values()].filter((job) => job.event_id === activePlan.event_id && ['PENDING', 'LEASED'].includes(job.state)).length === 0, '恢复不补发');
      assert(await page.locator('.plan-card').innerText().then((text) => text.includes('如需提醒请到事件卡重新开启') || !text.includes('提醒已随暂停停止')), '暂停提示消失/无补发暗示');
    });

    await step('A3 卡片与输入法：聊天卡片壳水合出步骤；异步卡片更新不冲掉组合输入', async () => {
      // 回聊天流：reload 拉历史（卡片消息随草案已落库）。心跳等周期请求会
      // 让 networkidle 永不静默，用 domcontentloaded+显式等待表单就绪。
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: '陪伴', exact: true }).click();
      await page.waitForSelector('#message-form', { timeout: 15_000 });
      await page.waitForSelector('.companion-card', { timeout: 15_000 });
      await page.waitForSelector('.companion-card .plan-step-list', { timeout: 15_000 });
      const cardText = await page.locator('.companion-card').first().innerText();
      assert(cardText.includes('对着镜子练一遍自我介绍'), `水合后的卡片应含已编辑步骤，实际：${cardText.slice(0, 80)}`);
      // 组合输入保持（§9.1 硬门禁）：输入框挂标记 + 模拟 composition 中间态，
      // 触发一次卡片重渲染（updateCardNode 定点替换），断言草稿/光标/节点未动。
      const input = page.locator('#message-form [name="message"]');
      await input.click();
      await page.evaluate(() => {
        const target = document.querySelector('#message-form [name="message"]');
        target.value = '复试好紧张';
        target.setAttribute('data-e2e-marker', 'composition-guard');
        target.dispatchEvent(new CompositionEvent('compositionstart', { data: '复试好紧张' }));
        target.setSelectionRange(4, 4);
      });
      await page.evaluate(() => {
        // 强制对卡片节点做一次定点重渲染（与 hydrateCompanionCards 同路径）。
        const card = document.querySelector('.companion-card[data-artifact-id]');
        card.dataset.hydrated = '';
        delete card.dataset.hydrated;
      });
      await page.waitForTimeout(1_200); // 水合重放窗口
      const guard = await page.evaluate(() => {
        const target = document.querySelector('#message-form [name="message"]');
        return { value: target.value, selection: target.selectionStart, marker: target.getAttribute('data-e2e-marker'), stillComposing: document.activeElement === target };
      });
      assert(guard.value === '复试好紧张', '组合输入草稿未被动');
      assert(guard.selection === 4, '光标位置未被动');
      assert(guard.marker === 'composition-guard', '输入框节点未被替换（无整树重渲染）');
      assert(guard.stillComposing === true, '焦点保持');
    });

    await step('A3 联动与门禁：事件取消→计划 PAUSED；未知动作 400；ACCEPT_PLAN 审批执行', async () => {
      const activePlan = [...store.companionPlans.values()].find((plan) => plan.state === 'ACTIVE');
      assert(activePlan, '应有进行中计划');
      // 事件取消联动：PATCH 事件 status=CANCELLED → 计划 PAUSED（Node 侧直调，
      // UI 侧等下一条用 store 断言——UI 旅程已在 HTTP 测试覆盖）。
      const patchResponse = await fetch(`${base}/api/v1/life-events/${encodeURIComponent(activePlan.event_id)}`, {
        method: 'PATCH', headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': `e2e-a3-cancel-${Date.now()}` },
        body: JSON.stringify({ expected_version: store.lifeEvents.get(activePlan.event_id).version, status: 'CANCELLED' })
      });
      const patchBody = await patchResponse.json();
      assert(patchResponse.ok, `事件取消 PATCH 失败：HTTP ${patchResponse.status}`);
      assert(patchBody.plans_paused?.plans_paused === 1, '响应带 plans_paused 计数');
      assert(store.companionPlans.get(activePlan.plan_id).state === 'PAUSED', '计划随事件取消暂停');
      // 门禁：显式审批入口拒绝未知动作（模型/客户端不能发明动作）。
      const unknown = await fetch(`${base}/api/v1/action-requests`, {
        method: 'POST', headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': `e2e-a3-unknown-${Date.now()}` },
        body: JSON.stringify({ action_type: 'DELETE_ACCOUNT', target_ref: activePlan.plan_id, idempotency_key: 'e2e-unknown-1' })
      });
      assert(unknown.status === 400, '未知动作必须 400');
      // 显式审批全链：新草案 → 提议 ACCEPT_PLAN → approve → SUCCEEDED。
      const draftResponse = await fetch(`${base}/api/v1/companion-plans`, {
        method: 'POST', headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': `e2e-a3-draft-${Date.now()}` },
        body: JSON.stringify({ template_version: 'INTERVIEW_PREP_V1', support_mode: 'BREAK_DOWN_STEPS' })
      });
      const draft = (await draftResponse.json()).plan;
      assert(draftResponse.ok && draft.state === 'DRAFT', '无事件草案可创建');
      const proposed = await (await fetch(`${base}/api/v1/action-requests`, {
        method: 'POST', headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': `e2e-a3-propose-${Date.now()}` },
        body: JSON.stringify({ action_type: 'ACCEPT_PLAN', target_ref: draft.plan_id, target_version: draft.version, parameters: { expected_version: draft.version }, idempotency_key: `e2e-accept-${draft.plan_id}` })
      })).json();
      assert(proposed.action_request.state === 'PROPOSED', '提议落库 PROPOSED');
      const approved = await (await fetch(`${base}/api/v1/action-requests/${proposed.action_request.action_id}/approve`, {
        method: 'POST', headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': `e2e-a3-approve-${Date.now()}` }
      })).json();
      assert(approved.action_request.state === 'SUCCEEDED', '批准即短事务重验后执行');
      assert(approved.result.plan.state === 'ACTIVE', '执行结果=计划接受成功');
      assert(store.actionRequests.get(proposed.action_request.action_id).state === 'SUCCEEDED', '服务端审批行 SUCCEEDED');
      await backToChat();
    });


    await step(realTencentMedia ? 'TTS：真实腾讯语音生成并由鉴权媒体接口播放' : 'TTS 未启用降级：受控失败视图且文字保留', async () => {
      await backToChat(); // A1 场景结束在时间线页；语音按钮在聊天流里。
      const ttsButton = page.locator('[data-action="synthesize-message-audio"]').first();
      assert(await ttsButton.count() > 0, '助手回复应提供语音按钮');
      // Clicking an older message scrolls its control into view. Capture that
      // deliberate reading position rather than assuming the reader is at bottom.
      await ttsButton.scrollIntoViewIfNeeded();
      const readingPosition = await page.locator('.chat-scroll').evaluate((el) => el.scrollTop);
      await ttsButton.click();
      if (realTencentMedia) {
        await page.waitForFunction(() => Boolean(document.querySelector('article.message.ai audio')) || Boolean(document.querySelector('[data-media-type="TTS"]')), null, { timeout: 60_000 });
        const job = [...store.mediaJobs.values()].find((item) => item.type === 'TTS');
        assert(job?.state === 'COMPLETED', `真实 TTS 未完成：${job?.failure_code || job?.state || 'missing'}`);
        const audio = page.locator('article.message.ai audio').first();
        assert((await audio.getAttribute('src'))?.startsWith('blob:'), '真实 TTS 应经鉴权接口加载为浏览器 Blob');
        return;
      }
      // 两条受控降级路径都算过：无额度 → 权益页引导；有额度但 TTS 未启用 → 失败横幅。
      await page.waitForFunction(() => Boolean(document.querySelector('.rights[data-media-type="TTS"]'))
        || /权益与领取|角色语音/.test(document.body.innerText), null, { timeout: 10_000 });
      // 等待语音生成期间页面必须保持阅读位置，不得跳回最早对话。
      // 横幅出现后留 300ms 让 toast 清除等重渲染落定，再一次性检查（避免负载下误采）。
      await page.waitForTimeout(300);
      const retainedPosition = await page.locator('.chat-scroll').evaluate((el) => el.scrollTop);
      assert(Math.abs(retainedPosition - readingPosition) < 2, `语音生成等待期间应保留阅读位置：${readingPosition} → ${retainedPosition}`);
    });

    if (realTencentMedia) {
      await step('ASR：浏览器上传受控腾讯语音、真实转写、用户确认后回填输入框', async () => {
        const ttsAsset = [...store.mediaAssets.values()].find((item) => item.type === 'TTS_AUDIO' && item.state === 'AVAILABLE');
        assert(ttsAsset?.object_key, 'ASR 串联前应存在浏览器刚生成的私有 TTS 音频');
        const speechBytes = await providerRuntime.mediaStore.readTtsAudio(ttsAsset.object_key);
        await page.locator('[data-action="open-asr"]').click();
        await page.waitForSelector('#asr-file', { timeout: 10_000 });
        await page.locator('#asr-file').setInputFiles({ name: 'qiyu-controlled-asr.mp3', mimeType: 'audio/mpeg', buffer: speechBytes });
        await page.locator('[data-action="create-asr-job"]').click();
        await page.waitForSelector('#asr-edit', { timeout: 60_000 });
        const transcript = (await page.locator('#asr-edit').inputValue()).trim();
        assert(transcript.length > 0, '腾讯 ASR 应返回非空转写');
        await page.locator('[data-action="confirm-asr"]').click();
        await page.waitForSelector('#message-form', { timeout: 15_000 });
        assert((await page.locator('#message-form [name="message"]').inputValue()).trim().length > 0, '确认后的转写应回填但不自动发送');
      });

      await step('图片：浏览器上传受控参考图、IMS 前审与独立权利审核', async () => {
        await page.locator('[data-action="open-image"]').click();
        await page.waitForSelector('#reference-image-file', { timeout: 10_000 });
        await page.locator('#reference-image-file').setInputFiles({ name: 'qiyu-controlled-reference.png', mimeType: 'image/png', buffer: createControlledPng() });
        await page.locator('#reference-image-form [name="image_rights_confirmed"]').check();
        await page.locator('#reference-image-form button[type="submit"], #reference-image-form .btn-primary').first().click();
        await page.waitForFunction(() => document.body.innerText.includes('REVIEW_REQUIRED'), null, { timeout: 60_000 });
        const review = [...store.contentRightsReviews.values()].find((item) => item.account_id === 'acct_dev_alice' && item.subject_type === 'REFERENCE_IMAGE');
        assert(review, '参考图通过 IMS 后应创建独立权利审核');
        const response = await fetch(`${base}/internal/content-rights-reviews/${encodeURIComponent(review.review_id)}/decisions`, {
          method: 'POST', headers: reviewerHeaders(), body: JSON.stringify({ decision: 'APPROVED', reason: '受控无人物测试图，仅用于供应商 E2E' })
        });
        const payload = await response.json();
        assert(response.ok && payload.content_rights_review?.state === 'APPROVED', `权利审核失败：${response.status} ${payload.error?.code || ''}`);
        await page.locator('[data-action="refresh-reference-rights"]').click();
        await page.waitForSelector('#image-scene-form', { timeout: 15_000 });
      });

      await step('图片：真实混元生成、私有 COS 入库、IMS 二审并在浏览器鉴权展示', async () => {
        await page.locator('#image-scene-form [name="scene_location"]').fill('浅米色室内窗边');
        await page.locator('#image-scene-form [name="scene_outfit"]').fill('浅米色针织衫');
        await page.locator('#image-scene-form [name="scene_time_of_day"]').selectOption('AFTERNOON');
        await page.locator('#image-scene-form button[type="submit"], #image-scene-form .btn-primary').first().click();
        await page.waitForFunction(() => Boolean(document.querySelector('[data-action="refresh-image-job"]')) || Boolean(document.querySelector('[data-media-type="IMAGE_GENERATION"]')), null, { timeout: 15_000 });
        const submittedJob = [...store.mediaJobs.values()].find((item) => item.type === 'IMAGE_GENERATION');
        assert(submittedJob?.state === 'PENDING', `图片任务未进入队列：${submittedJob?.failure_code || submittedJob?.state || 'missing'}`);
        const deadline = Date.now() + 210_000;
        while (Date.now() < deadline && await page.locator('[data-action="refresh-image-job"]').count()) {
          const refresh = page.locator('[data-action="refresh-image-job"]');
          await page.waitForFunction(() => {
            const button = document.querySelector('[data-action="refresh-image-job"]');
            return !button || !button.disabled;
          }, null, { timeout: 60_000 });
          if (!await refresh.count()) break;
          await refresh.click();
          await page.waitForFunction(() => {
            const button = document.querySelector('[data-action="refresh-image-job"]');
            return !button || !button.disabled;
          }, null, { timeout: 60_000 });
          if (await page.locator('.generated-image img, img.generated-image').count()) break;
          if (/情境图未交付|BLOCKED|FAILED/.test(await page.locator('body').innerText())) {
            const failedJob = [...store.mediaJobs.values()].find((entry) => entry.type === 'IMAGE_GENERATION');
            throw new Error(`真实图片任务进入失败或阻断态：${failedJob?.failure_code || failedJob?.provider_error_code || failedJob?.state || 'unknown'}`);
          }
          await page.waitForTimeout(5_000);
        }
        const generated = page.locator('.generated-image img, img.generated-image').first();
        assert(await generated.count() > 0, '混元结果应通过私有媒体接口在浏览器显示');
        assert((await generated.getAttribute('src'))?.startsWith('blob:'), '真实图片不得向浏览器暴露 COS 地址');
      });
    }

    await step('时间线：入口可达且渲染确认资产视图', async () => {
      await backToChat();
      await page.locator('nav.bottom-nav [data-action="open-assets"]').click();
      await page.waitForSelector('#app-title', { timeout: 10_000 });
      await page.waitForFunction(() => document.querySelector('#app-title')?.textContent === '我们的回忆', null, { timeout: 10_000 });
    });

    await step('数据中心：保留期 90→30 切换按 API 回读显示', async () => {
      await backToChat();
      await page.getByRole('button', { name: '我的', exact: true }).click();
      await page.locator('[data-action="open-data"]').click();
      await page.waitForFunction(() => document.querySelector('#app-title')?.textContent === '数据与隐私', null, { timeout: 10_000 });
      const ninety = page.locator('[data-action="set-retention-90"]');
      if (await ninety.count() > 0) {
        await ninety.click();
        await page.waitForFunction(() => document.body.innerText.includes('当前 90 天'), null, { timeout: 10_000 });
      }
      await page.locator('[data-action="set-retention-30"]').click();
      await page.waitForFunction(() => document.body.innerText.includes('当前 30 天'), null, { timeout: 10_000 });
    });

    await step('数据中心：安全中心与站内通知入口可达', async () => {
      await page.locator('.list-row[data-action="open-safety"]').click();
      await page.waitForFunction(() => /安全中心|安全/.test(document.body.innerText), null, { timeout: 10_000 });
      // 当前二级页返回真实入口；用返回图标从帮助页回到数据页。
      await page.locator('[data-action="back-chat"]').click();
      await page.waitForFunction(() => document.querySelector('#app-title')?.textContent === '数据与隐私', null, { timeout: 10_000 });
      await backToChat();
      await page.getByRole('button', { name: '此刻', exact: true }).click();
      await page.locator('[data-action="open-notifications"]').click();
      await page.waitForFunction(() => /通知|暂无通知/.test(document.body.innerText), null, { timeout: 10_000 });
      await page.locator('[data-action="back-notifications"]').click();
      // 通知从首页进入，返回后必须仍在首页，不进入数据中心。
      await page.waitForFunction(() => document.querySelector('#app').dataset.route === 'home');
    });

    await step('日夜主题：切换控件触发重渲染', async () => {
      await backToChat();
      await page.waitForSelector('#message-form', { timeout: 10_000 });
      const beforeTheme = await page.locator('.app-screen').getAttribute('class');
      await page.getByRole('button', { name: '我的', exact: true }).click();
      await page.locator('[data-action="toggle-theme"]').click();
      await page.getByRole('button', { name: '陪伴', exact: true }).click();
      await page.waitForFunction((before) => {
        const current = document.querySelector('.app-screen')?.className ?? '';
        return current !== before;
      }, beforeTheme, { timeout: 10_000 });
    });

    if (!realQwen && !realTencentMedia) await step('记忆 V3：事件进展、专题、原话与撤销回退（合成接口）', async () => {
      const current = { stage: 'COMPLETED', display_text: '我完成了腾讯产品经理面试', asset_id: 'thread-asset-done',
        message_id: 'thread-message-done', expressed_at: '2026-10-03T03:00:00.000Z', effective_date: '2026-10-02' };
      const previous = { stage: 'PLANNED', display_text: '我准备腾讯产品经理面试', asset_id: 'thread-asset-plan',
        message_id: 'thread-message-plan', expressed_at: '2026-10-02T03:00:00.000Z', effective_date: null };
      let revoked = false;
      await page.route(/\/api\/v1\/memory-topics\?/, (route) => route.fulfill({ json: {
        topics: revoked ? [] : [{ topic_key: 'recent', version: '1', entries: [current] }]
      } }));
      await page.route(/\/api\/v1\/memory-threads(?:\/thread-ui)?\?/, async (route) => {
        const url = new URL(route.request().url());
        assert(url.searchParams.get('character_id'), '事件查询必须携带角色 ID');
        const thread = { thread_id: 'thread-ui', current: revoked ? previous : current };
        if (url.pathname.endsWith('/memory-threads')) return route.fulfill({ json: { threads: [thread], next_cursor: null } });
        const earlier = url.searchParams.has('cursor');
        return route.fulfill({ json: { thread, entries: [earlier ? previous : thread.current], next_cursor: earlier || revoked ? null : current.asset_id } });
      });
      await page.route('**/api/v1/messages/thread-message-done', (route) => revoked
        ? route.fulfill({ status: 404, json: { message: '来源已删除' } })
        : route.fulfill({ json: { message: { text: '<原话> 我完成了腾讯产品经理面试' } } }));
      await page.locator('.apricot-nav [data-action="open-assets"]').click();
      const topic = page.locator('[data-entry-type="MEMORY_TOPIC"]');
      await topic.getByRole('button', { name: '近期事项 · 1 条' }).click();
      await topic.getByRole('button', { name: '查看原话' }).click();
      await topic.getByText('<原话> 我完成了腾讯产品经理面试').waitFor();
      const thread = page.locator('[data-entry-type="MEMORY_THREAD"]');
      await thread.getByText('已完成 · 自动整理').waitFor();
      await thread.getByRole('button', { name: '查看进展' }).click();
      await thread.getByText('已完成 · 2026-10-02', { exact: true }).waitFor();
      await thread.getByRole('button', { name: '更早的进展' }).click();
      await thread.getByText(previous.display_text).waitFor();
      await thread.getByText(/计划中 · 提及于/u).waitFor();
      const source = thread.locator('[data-message-id="thread-message-done"]');
      await source.click();
      await thread.getByText('<原话> 我完成了腾讯产品经理面试').waitFor();
      revoked = true;
      await source.click();
      await thread.getByText('计划中 · 自动整理').waitFor();
      assert(await thread.getByText(current.display_text, { exact: true }).count() === 0, '已撤销的进展仍显示');
      assert(await topic.count() === 0, '来源已撤销的专题仍显示');
      await backToChat();
    });

    await page.screenshot({ path: path.join(screenshotDir, 'browser-e2e-final.png'), fullPage: true });
  } finally {
    a1Worker.stop();
    followupWorker.stop();
    await closeBrowser();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    if (realTencentMedia) await cleanupControlledMedia(store, providerRuntime).catch((error) => console.error(`受控媒体清理失败：${error.message}`));
  }

  const unexpectedConsoleErrors = consoleErrors.filter((text) => !text.includes('tts') && !text.includes('Failed to load resource'));
  const unexpectedServerErrors = expectedFailures;
  const passed = steps.every((item) => item.status !== 'FAIL') && unexpectedConsoleErrors.length === 0 && unexpectedServerErrors.length === 0;
  const report = renderReport(steps, unexpectedConsoleErrors, unexpectedServerErrors, passed, realQwen, realTencentMedia);
  console.log(report);
  const outputDir = browserReportDirectory();
  fs.mkdirSync(outputDir, { recursive: true });
  const outputFile = path.join(outputDir, `browser-e2e-${new Date().toISOString().slice(0, 10)}.md`);
  fs.writeFileSync(outputFile, report, 'utf8');
  console.log(`\n报告已写入 ${outputFile}`);
  process.exitCode = passed ? 0 : 1;
}

function browserEvidenceDirectory() {
  return process.env.QIYU_E2E_OUTPUT_DIRECTORY ? path.resolve(process.env.QIYU_E2E_OUTPUT_DIRECTORY) : path.resolve(__dirname, '../../../output/playwright');
}

function browserReportDirectory() {
  return process.env.QIYU_E2E_OUTPUT_DIRECTORY ? path.resolve(process.env.QIYU_E2E_OUTPUT_DIRECTORY) : path.resolve(__dirname, '../../../development/eval');
}

function renderReport(steps, consoleErrors, serverErrors, passed, realQwen, realTencentMedia) {
  const lines = [
    '# 浏览器全链路 E2E 回归报告',
    '',
    `- 运行时间：${new Date().toISOString()}`,
    `- 环境：内存开发 Store + ${realQwen ? '真实 Qwen 回复' : 'Mock 回复'}${realTencentMedia ? ' + 真实腾讯 TTS/ASR/IMS/混元/COS' : ' + Mock 图片审核/私有对象库'}；系统浏览器无头模式（channel: ${process.env.QIYU_E2E_BROWSER_CHANNEL || 'msedge'}）。`,
    `- 覆盖：必要告知 → 年龄声明 → 角色创建 → 对话 SSE 回放 → ${realTencentMedia ? '真实 TTS → 真实 ASR → 真实受控图片' : '聊天图片上传/气泡/删除 → TTS 未启用降级'} → 时间线 → 数据中心保留期切换 → 安全中心/通知入口 → 日夜主题。`,
    realTencentMedia ? '- 边界：媒体由同一浏览器会话触发并使用受控资产；账户/权益仍为内存开发态，支付、第三方年龄核验和生产删除不在本链路。' : realQwen ? '- 边界：本轮仅把浏览器聊天替换为真实 Qwen；TTS/ASR/图片仍须由各自腾讯验收脚本覆盖，支付、增强年龄核验和生产删除不在本链路。' : '- 边界：该脚本仍是内存开发 Store + Mock；外部供应商、支付、增强年龄核验和生产删除不在本链路。旧通话兼容测试通过本地模块替换构造器完成，不是公开通话入口；公开原生直拨由 verify-native-call-browser.js 单独覆盖。',
    '',
    '| 步骤 | 结论 | 说明 |',
    '|---|---|---|'
  ];
  for (const step of steps) lines.push(`| ${step.name} | ${step.status} | ${step.detail || '—'} |`);
  lines.push('', `浏览器控制台错误（排除 TTS 预期降级与资源加载噪声）：${consoleErrors.length} 条`, `服务端 5xx（排除 TTS 预期 503）：${serverErrors.length} 条${serverErrors.length ? '：' + serverErrors.join('、') : ''}`, '', passed ? '浏览器 E2E 门禁通过。' : '浏览器 E2E 门禁失败。');
  return lines.join('\n');
}

function createMockContextImageRuntime() {
  const objects = new Map();
  const imageStore = {
    async putImage({ assetId, bytes, mimeType }) { const objectKey = `qiyu/images/${assetId}.png`; objects.set(objectKey, Buffer.from(bytes)); return { objectKey, checksum: `mock-${assetId}`, byteLength: bytes.length, mimeType }; },
    async createModerationUrl(objectKey) { return `https://qiyu-1250000000.cos.ap-guangzhou.myqcloud.com/${objectKey}?q-signature=mock`; },
    async readImage(objectKey) { return objects.get(objectKey); },
    async deleteAsset(objectKey) { objects.delete(objectKey); }
  };
  const imageModerator = async () => ({ decision: 'PASS', providerRequestId: 'mock-context-image-review', policyVersion: 'mock-context-image-v1' });
  const asrTranscriber = async ({ mimeType }) => { assert(mimeType === 'audio/wav', '浏览器录音应先协商并转码为 WAV'); return { text: '这是一段浏览器录音。', providerRequestId: 'mock-browser-asr' }; };
  return { objects, imageStore, appOptions: { imageStore, imageModerator, asrTranscriber } };
}

function reviewerHeaders() {
  return { Authorization: 'Bearer reviewer-dev-token', 'Content-Type': 'application/json', 'Idempotency-Key': `e2e-${Date.now()}-${Math.random().toString(16).slice(2)}` };
}

const fixtureTimeZone = 'Asia/Shanghai';
const fixtureDateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: fixtureTimeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

// Match the browser time zone when producing datetime-local fixture values.
function toLocalInput(ms) {
  const fields = Object.fromEntries(fixtureDateTime.formatToParts(ms).map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`;
}

// 生活事件确认 sheet 全流程（A1 内联逻辑固化，A2 复用）：发消息 → 等提取
// worker 产出 life_event 候选（Node 侧先等落库再轮询 UI）→ 确认掉先行的普通
// 候选直到专用 sheet 出现 → 补具体时间 → confirm-edited 固化字段集。
async function openMemoryReview(page) {
  await page.locator('#app:not([aria-busy="true"])').waitFor();
  assert(await page.locator('.chat-scroll .apricot-candidate').count() === 0, '聊天消息不应插入候选卡');
  await page.locator('.apricot-nav [data-action="open-assets"]').click();
  // Refresh temporarily clears the list. Wait for the new toggle before checking its state.
  const toggle = page.locator('[data-action="toggle-memory-review"]');
  await toggle.waitFor({state:'visible'});
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

async function openPendingLifeEvent(page, store) {
  const candidate = [...store.candidates.values()].find(item => item.type === 'life_event' && item.state === 'CANDIDATE');
  await openMemoryReview(page);
  await page.locator('summary', { hasText: '更多回忆管理' }).click();
  await page.locator('[data-action="refresh-assets"]').click();
  // Refresh temporarily clears the list. Wait for the new toggle before checking its state.
  const toggle = page.locator('[data-action="toggle-memory-review"]');
  await toggle.waitFor({state:'visible'});
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await page.locator(`[data-action="open-candidate"][data-candidate-id="${candidate.candidate_id}"]`).click();
}

async function confirmLifeEventCandidate(page, store, { message, localTime, titlePart }) {
  await page.locator('#message-form [name="message"]').fill(message);
  await page.locator('#message-form .send').click();
  await new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if ([...store.candidates.values()].some((item) => item.type === 'life_event' && item.state === 'CANDIDATE')) { clearInterval(timer); resolve(); }
      else if (Date.now() - started > 10_000) { clearInterval(timer); reject(new Error('提取 worker 未在 10 秒内产出 life_event 候选')); }
    }, 200);
  });
  await openPendingLifeEvent(page, store);
  await page.waitForSelector('#life-event-title', { timeout: 10_000 });
  assert((await page.locator('#life-event-title').inputValue()).includes(titlePart), `候选标题应含「${titlePart}」`);
  await page.locator('#life-event-scheduled-at').fill(localTime);
  await page.locator('[data-action="confirm-edited-candidate"]').click();
  await page.locator('#app[data-route="assets"]:not([aria-busy="true"])').waitFor();
  await page.getByRole('button', { name: '陪伴', exact: true }).click();
  await page.waitForSelector('#message-form', { timeout: 10_000 });
}

function createTencentMediaRuntime(environment, store) {
  const configured = { ...environment, TENCENT_HUNYUAN_REGION: environment.TENCENT_HUNYUAN_REGION || environment.TENCENT_REGION || 'ap-guangzhou' };
  const ttsGenerator = createTencentTtsGeneratorFromEnvironment(configured);
  const asrTranscriber = createTencentAsrTranscriberFromEnvironment(configured);
  const textModerator = configured.QIYU_E2E_REAL_TENCENT_TEXT_MODERATION === '1' ? createTencentTextModeratorFromEnvironment(configured) : null;
  const imageModerator = createTencentImageModeratorFromEnvironment(configured);
  const imageGenerator = createTencentHunyuanImageGeneratorFromEnvironment(configured);
  const imageStore = createTencentCosPrivateImageStoreFromEnvironment(configured);
  const mediaStore = createTencentCosPrivateMediaStoreFromEnvironment(configured);
  const providers = { ttsGenerator, asrTranscriber, imageModerator, imageGenerator, imageStore, mediaStore };
  for (const [name, provider] of Object.entries(providers)) if (!provider) throw new Error(`真实腾讯媒体 E2E 缺少 ${name} 配置。`);
  return { ...providers, appOptions: { ttsGenerator, asrTranscriber, textModerator, imageModerator, imageGenerator, imageStore, mediaStore, imageResultFetcher: fetchTencentGeneratedImage, imageEntitlementService: new MediaEntitlementService({ store }) } };
}

async function cleanupControlledMedia(store, runtime) {
  const deletions = [];
  for (const asset of store.mediaAssets.values()) {
    if (!asset.object_key) continue;
    const target = asset.media_type === 'IMAGE' ? runtime.imageStore : runtime.mediaStore;
    if (target?.deleteAsset) deletions.push(target.deleteAsset(asset.object_key));
  }
  await Promise.allSettled(deletions);
}

main().then(() => process.exit(process.exitCode || 0)).catch((error) => {
  // 工具/终端偶尔会吞掉浏览器子进程 stderr；保留无凭据失败摘要，避免把
  // “没有报告”误判为通过或网络问题。
  try {
    const outputDir = browserReportDirectory();
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(path.join(outputDir, `browser-e2e-failure-${new Date().toISOString().slice(0, 10)}.txt`), String(error?.stack || error).slice(0, 4000), 'utf8');
  } catch { /* failure evidence must not mask the original error */ }
  console.error(error);
  process.exit(1);
});
