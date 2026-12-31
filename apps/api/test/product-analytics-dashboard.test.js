'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { resolve } = require('node:path');

test('本地运营台导入两类报表并保留成熟分母与真实支付状态', {
  skip: process.env.QIYU_ANALYTICS_BROWSER_E2E !== '1' && 'isolated analytics browser run not configured',
  timeout: 45_000
}, async () => {
  const { launchIsolatedBrowser } = require('../scripts/isolated-browser');
  const server = spawn(process.execPath, [resolve(__dirname, '../../ops/server.js')], {
    env: { ...process.env, QIYU_OPS_PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true
  });
  const exited = once(server, 'exit');
  let closeBrowser;
  try {
    const origin = await new Promise((resolveOrigin, reject) => {
      server.once('error', reject);
      server.once('exit', code => reject(new Error('运营台提前退出 ' + code)));
      server.stdout.on('data', chunk => {
        const match = /http:\/\/127\.0\.0\.1:\d+/.exec(chunk.toString());
        if (match) resolveOrigin(match[0]);
      });
    });
    const launched = await launchIsolatedBrowser({ channel: 'chrome', headless: true });
    closeBrowser = launched.close;
    const page = await launched.browser.newPage({ viewport: { width: 390, height: 844 } });
    const requests = [];
    const errors = [];
    page.on('request', request => requests.push(request.url()));
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/analytics', { waitUntil: 'networkidle' });
    await page.getByText('测试看板', { exact: true }).waitFor();
    const fixture = (name, mode, reports, asOf = '2026-11-19T00:00:00Z', cohortVersion) => ({
      name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
        mode, from: '2026-11-01T00:00:00Z', to: '2026-11-08T00:00:00Z', as_of: asOf,
        offer_cohort_version: cohortVersion, real_subscription_conversion: { status: 'NOT_APPLICABLE' }, reports
      }))
    });
    const experience = {
      access: [{ access_activated_accounts: '5' }],
      first_chat: [{ access_activated_accounts: '5', mature_accounts: '4', character_ready_accounts: '4',
        first_chat_activated_accounts: '3', six_turn_conversation_accounts: '2', median_seconds_to_first_text_reply: '91' }],
      text_return: [{ first_text_chat_accounts: '3', mature_day7_accounts: '2', day7_text_return_accounts: '1',
        mature_days29_to35_accounts: '0', days29_to35_text_return_accounts: '0' }],
      behavior: [{ timeline_view_accounts: '2', access_info_view_accounts: '1', relationship_followthrough_accounts: '1',
        timeline_process_accounts: '3', processing_followthrough_accounts: '2',
        relationship_any_followthrough_accounts: '1', processing_any_followthrough_accounts: '3' }],
      quality_feedback: [{ type: 'OOC', severity: 'LOW', submissions: '2', reporting_accounts: '1' }],
      behavior_delivery: [{ event_type: 'relationship_action', entry_surface: 'profile', client_build: '20261119-behavior-delivery',
        received_events: '3', accounts: '2', missing_metadata_events: '0', unusable_client_clock_events: '1', delayed_events: '1' }],
      voice_turns: [{ mature_accounts: '4', first_voice_chat_accounts: '1', native_realtime_accounts: '1',
        ordinary_call_accounts: '1', effective_voice_turns: '2' }],
      core_activation: [{ mature_accounts: '4', first_effective_any_accounts: '4', six_turn_session_accounts: '2',
        relationship_two_turn_accounts: '2', core_interaction_accounts: '3' }]
    };
    const subscriptions = {
      offers: [{ sku: 'qiyu_public_monthly_v1', billing_cycle: 'MONTH', currency: 'CNY', quoted_amount_fen: 3900,
        eligible_exposed_accounts: '10', mature_exposed_accounts: '8', clicked_accounts: '5', checkout_accounts: '4',
        simulated_first_paid_accounts: '2' }],
      payments: [{ sku: 'qiyu_public_monthly_v1', currency: 'CNY', quoted_amount_fen: 3900, checkout_orders: '4',
        simulated_first_paid_orders: '2', first_payment_grant_orders: '1', first_paid_without_grant_orders: '1',
        simulated_first_paid_without_exposure_orders: '0', failed_without_first_payment_orders: '1', refunded_first_paid_orders: '1',
        refunded_orders_missing_amount: '1', simulated_gross_fen: '7800', known_simulated_refund_fen: '0' }],
      trial_conversion: [{ eligible_trial_accounts: '3', mature_trial_accounts: '2', simulated_first_paid_accounts: '1' }],
      first_renewal: [{ sku: 'qiyu_public_monthly_v1', auto_renew_at_checkout: true, first_paid_accounts: '2',
        mature_first_renewal_accounts: '0', unknown_first_due_accounts: '0', recorded_renewal_cancellation_accounts: '1' }]
    };
    const importControl = page.locator('#report-files');
    await importControl.setInputFiles([
      fixture('closed-trial-current.synthetic.json', 'closed-trial', experience),
      fixture('closed-trial-earlier.synthetic.json', 'closed-trial', {
        ...experience, first_chat: [{ ...experience.first_chat[0], first_chat_activated_accounts: '2' }]
      }, '2026-11-18T00:00:00Z'),
      fixture('subscriptions.synthetic.json', 'development-simulated', subscriptions)
    ]);
    const firstChat = page.getByRole('table', { name: '24 小时首聊' });
    const firstTurn = firstChat.getByRole('row', { name: /完成首个有效文本轮/ });
    await firstTurn.getByText('75%（3 / 4）', { exact: true }).waitFor();
    await firstChat.getByText('91 秒', { exact: true }).waitFor();
    await page.locator('#report-window').selectOption({ index: 1 });
    await firstTurn.getByText('50%（2 / 4）', { exact: true }).waitFor();
    await page.getByText('无成熟样本（0 / 0）').waitFor();
    await page.getByRole('table', { name: '浏览事件到达情况' }).getByText('20261119-behavior-delivery', { exact: true }).waitFor();
    await page.getByRole('table', { name: '24 小时语音对话' }).getByText('25%（1 / 4）', { exact: true }).waitFor();
    await page.getByRole('row', { name: /达到任一核心互动条件/ }).getByText('75%（3 / 4）', { exact: true }).waitFor();
    await page.getByRole('row', { name: /确认或修订关系资产/ }).getByText('3', { exact: true }).waitFor();
    await page.getByRole('row', { name: /处理后当日与同角色完成至少两轮（含语音）/ }).getByText('3', { exact: true }).waitFor();
    await page.getByText(/仅统计用户提交，未接入人工复核/).waitFor();
    await page.getByRole('button', { name: '订阅沙箱' }).click();
    const offer = page.getByRole('table', { name: '模拟报价漏斗' });
    await offer.getByText('25%（2 / 8）', { exact: true }).waitFor();
    await page.getByRole('row', { name: /下单时选了续费/ }).getByText('1', { exact: true }).waitFor();
    await page.getByRole('table', { name: '模拟退款对账' }).getByText('退款金额不完整', { exact: true }).waitFor();
    assert.match(await page.locator('#report-status').textContent(), /真实订阅转化：不适用/);
    await page.getByText(/旧版曝光口径/).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await offer.evaluate(element => element.parentElement.scrollWidth > element.parentElement.clientWidth));
    const updated = fixture('updated.json', 'development-simulated', subscriptions, '2026-11-20T00:00:00Z', 2);
    await importControl.setInputFiles([fixture('legacy.json', 'development-simulated', subscriptions), updated]);
    await page.getByText(/新旧曝光口径不能混用/).waitFor();
    await offer.getByText('25%（2 / 8）', { exact: true }).waitFor();
    await importControl.setInputFiles(updated);
    await page.getByText(/观察截止.*真实订阅转化：不适用/).waitFor();
    assert.doesNotMatch(await page.locator('#report-status').textContent(), /旧版曝光口径/);
    await importControl.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{') });
    await page.getByText(/导入失败/).waitFor();
    await offer.getByText('25%（2 / 8）', { exact: true }).waitFor();
    assert.ok(requests.every(url => /^http:\/\/127\.0\.0\.1:\d+\/(?:analytics(?:\.js|\.css)?|styles\.css|favicon\.ico)$/.test(url)));
    assert.deepEqual(errors, []);
  } finally {
    try {
      if (closeBrowser) await closeBrowser();
    } finally {
      if (server.exitCode === null && server.signalCode === null) server.kill();
      await exited;
    }
  }
});
