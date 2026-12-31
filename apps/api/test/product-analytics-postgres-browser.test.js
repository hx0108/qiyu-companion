'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFile, readdir } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { createRequire } = require('node:module');
const { createHmac, randomBytes, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const runtime = process.env.QIYU_ANALYTICS_PGLITE_MODULE;
const nativeUrl = process.env.QIYU_ANALYTICS_NATIVE_PG_URL;
const parallelPerf = process.env.QIYU_ANALYTICS_PERF_CONCURRENCY === '2';
const migrationsRoot = resolve(__dirname, '../../../infra/postgres');

function nativeFixtureUrl(value) {
  const url = new URL(value);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol) &&
    ['127.0.0.1', '[::1]'].includes(url.hostname) && url.port &&
    /^\/qiyu_analytics_test_[a-z0-9_]{1,32}$/.test(url.pathname) && !url.search && !url.hash,
  '原生验收只允许明确端口的回环专用测试库 qiyu_analytics_test_*，不接受连接参数');
  return url;
}

test('原生分析夹具拒绝非回环、非专用库以及覆盖连接目标的参数', () => {
  assert.equal(nativeFixtureUrl('postgres://127.0.0.1:5434/qiyu_analytics_test_local').port, '5434');
  for (const value of [
    'postgres://192.168.1.5:5434/qiyu_analytics_test_local',
    'postgres://127.0.0.1:5434/qiyu',
    'postgres://127.0.0.1/qiyu_analytics_test_local',
    'postgres://127.0.0.1:5434/qiyu_analytics_test_local?host=elsewhere'
  ]) assert.throws(() => nativeFixtureUrl(value), /回环专用测试库/);
});

test('完整迁移后的数据库接收 Chrome 模拟订阅及封测对话有效轮', {
  skip: ((!runtime && !nativeUrl) || process.env.QIYU_ANALYTICS_BROWSER_E2E !== '1') && 'isolated analytics browser run not configured',
  timeout: 90_000
}, async (t) => {
  assert.ok(!parallelPerf || (nativeUrl && process.env.QIYU_ANALYTICS_PERF === '1'), '并发对照只在原生 PG16 性能夹具运行');
  const oldPaymentSecret = process.env.QIYU_DEV_PAYMENT_SECRET;
  const paymentSecret = randomBytes(32).toString('hex');
  process.env.QIYU_DEV_PAYMENT_SECRET = paymentSecret;
  t.after(() => {
    if (oldPaymentSecret === undefined) delete process.env.QIYU_DEV_PAYMENT_SECRET;
    else process.env.QIYU_DEV_PAYMENT_SECRET = oldPaymentSecret;
  });
  const { Pool } = require('pg');
  let currentSample = null;
  if (process.env.QIYU_ANALYTICS_PERF === '1') {
    const effectiveTurns = require('../src/domain/effective-chat-turn');
    const mark = effectiveTurns.markEffectiveChatTurn;
    t.mock.method(effectiveTurns, 'markEffectiveChatTurn', (...args) => {
      if (currentSample?.capture !== false) mark(...args);
    });
  }
  const { createApp } = require('../src/app');
  const { PostgresStore } = require('../src/persistence/postgres-store');
  const { launchIsolatedBrowser } = require('../scripts/isolated-browser');
  const { runProductAnalyticsReport } = require('../scripts/run-product-analytics-report');
  const startedAt = new Date();
  let database, socket, pool, server, closeBrowser;
  try {
    if (nativeUrl) {
      const url = nativeFixtureUrl(nativeUrl);
      pool = new Pool({ connectionString: url.href, max: parallelPerf ? 2 : 1, idleTimeoutMillis: 0, connectionTimeoutMillis: 5000 });
      const { rows: [fixture] } = await pool.query(`SELECT current_database() AS name,
        current_setting('server_version_num')::int AS version,
        pg_try_advisory_lock(67196519) AS locked,
        NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('public', 'information_schema') AND nspname !~ '^pg_')
          AND NOT EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace)
          AND NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname <> 'plpgsql') AS empty`);
      assert.equal(fixture.name, url.pathname.slice(1));
      assert.equal(Math.floor(fixture.version / 10000), 16, '原生验收要求 PostgreSQL 16');
      assert.ok(fixture.locked && fixture.empty, '原生验收要求独占空白测试库，不接受已有迁移或扩展');
    } else {
      const requireFixture = createRequire(join(runtime, 'package.json'));
      const { PGlite } = require(runtime);
      const { pgcrypto } = requireFixture('@electric-sql/pglite/contrib/pgcrypto');
      const { vector } = requireFixture('@electric-sql/pglite-pgvector');
      const { PGLiteSocketServer } = requireFixture('@electric-sql/pglite-socket');
      database = new PGlite({ extensions: { pgcrypto, vector } });
      socket = new PGLiteSocketServer({ db: database, port: 0, host: '127.0.0.1', maxConnections: 5 });
      await socket.start();
      const port = Number(socket.getServerConn().split(':').at(-1));
      assert.ok(port > 0, '数据库监听随机回环端口');
      pool = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, connectionTimeoutMillis: 5000 });
    }
    const executeSql = sql => database ? database.exec(sql) : pool.query(sql);
    await executeSql(await readFile(join(migrationsRoot, 'init/00-extensions-and-roles.sql'), 'utf8'));
    const migrations = (await readdir(join(migrationsRoot, 'migrations'))).filter(name => name.endsWith('.sql')).sort();
    for (const migration of migrations) {
      try {
        await executeSql(await readFile(join(migrationsRoot, 'migrations', migration), 'utf8'));
      } catch (error) {
        throw new Error(`迁移 ${migration} 失败: ${error.message}`, { cause: error });
      }
    }
    assert.deepEqual((await pool.query('SELECT migration_id FROM schema_migrations ORDER BY migration_id')).rows.map(row => row.migration_id), migrations);
    if (process.env.QIYU_ANALYTICS_PERF === '1') {
      const measuredClients = new WeakSet();
      pool.on('acquire', client => {
        if (measuredClients.has(client)) return;
        measuredClients.add(client);
        const query = client.query.bind(client);
        client.query = (sql, ...args) => {
          if (currentSample && typeof sql === 'string' &&
              /(?:^\s*|\()\b(?:INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i.test(sql)) currentSample.mutations++;
          return query(sql, ...args);
        };
      });
    }
    const store = new PostgresStore({ pool });
    const storeErrors = [];
    const withAccountTransaction = store.withAccountTransaction.bind(store);
    store.withAccountTransaction = async (...args) => {
      try { return await withAccountTransaction(...args); }
      catch (error) {
        storeErrors.push({ code: error.code, message: error.message });
        throw error;
      }
    };
    server = createApp({ store });
    await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const account = async (path, body = undefined, key = 'analytics-fixture' + path, token = 'dev-alice-token') => {
      const headers = { Authorization: `Bearer ${token}` };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        headers['Idempotency-Key'] = key;
      }
      const response = await fetch(origin + '/api/v1' + path, { headers, method: body === undefined ? 'GET' : 'POST',
        body: body === undefined ? undefined : JSON.stringify(body) });
      assert.ok(response.ok, `${path} 应返回 2xx，实际 ${response.status}`);
      return response.json();
    };
    const { notices } = await account('/required-notices');
    await account(`/required-notices/${notices[0].notice_id}/displayed`, { notice_version: notices[0].notice_version });
    await account('/age/declarations', { date_of_birth: '1993-05-20', confirmed_18_plus: true });
    const { character } = await account('/characters', { name: '统计联调角色' });
    const { conversation } = await account('/conversations', { character_id: character.character_id });
    const message = await account(`/conversations/${conversation.conversation_id}/messages`, { content: { text: '今天在看一本书' } });
    const chatRows = await pool.query('SELECT effective_chat_source_id FROM messages WHERE message_id = $1',
      [message.assistant_message.message_id]);
    assert.equal(chatRows.rows[0].effective_chat_source_id, message.user_message.message_id);
    const launched = await launchIsolatedBrowser({ channel: 'chrome', headless: true });
    closeBrowser = launched.close;
    const page = await launched.browser.newPage({ viewport: { width: 402, height: 874 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const apiFailures = [];
    page.on('response', response => {
      const pathname = new URL(response.url()).pathname;
      if (pathname.startsWith('/api/') && response.status() >= 400) apiFailures.push([pathname, response.status()]);
    });
    await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    const action = name => page.locator(`[data-action="${name}"]`).filter({ visible: true }).first().click();
    const waitFor = (path, condition = () => true) => page.waitForResponse(response =>
      response.url() === origin + '/api/v1' + path && condition(response));
    await page.goto(origin);
    await page.locator('nav [data-action="open-profile"]').click();
    await action('open-data');
    await page.getByRole('heading', { name: '数据与隐私', exact: true }).waitFor();
    const monthly = 'qiyu_public_monthly_v1';
    const purchase = page.locator(`[data-action="purchase-plan"][data-sku="${monthly}"][data-autorenew="false"]`);
    const [exposure] = await Promise.all([
      waitFor('/development/offer-events', response => response.request().postDataJSON()?.sku === monthly),
      (async () => {
        const [catalog, subscription, balance] = await Promise.all([
          waitFor('/subscription/catalog'), waitFor('/subscriptions/current'), waitFor('/entitlements'), action('open-subscription')
        ]);
        assert.equal(subscription.status(), 200);
        assert.equal(balance.status(), 200);
        assert.equal((await catalog.json()).development_offer_tracking, true);
        await purchase.evaluate(button => button.closest('section').scrollIntoView({ block: 'center', behavior: 'instant' }));
        const visible = await purchase.evaluate(button => new Promise(resolve => {
          const heading = button.closest('section').querySelector('h2');
          const observer = new IntersectionObserver(entries => {
            observer.disconnect();
            resolve(entries.map(entry => ({ target: entry.target.tagName, visible: entry.isIntersecting,
              top: entry.boundingClientRect.top, clippedHeight: entry.intersectionRect.height })));
          });
          observer.observe(button);
          observer.observe(heading);
        }));
        assert.equal(visible.length, 2);
        assert.ok(visible.every(entry => entry.visible), JSON.stringify(visible));
      })()
    ]).catch(async error => {
      throw new Error(`${error.message} / ${JSON.stringify({ errors, apiFailures, storeErrors,
        title: await page.locator('#app-title').textContent(), toast: await page.locator('.toast').allTextContents() })}`);
    });
    assert.deepEqual(await exposure.json(), { accepted: true });
    const exposureId = exposure.request().postDataJSON().exposure_id;
    const [checkout, callback, clicked] = await Promise.all([
      waitFor('/checkout-sessions'),
      waitFor('/callbacks/payments/development-simulated'),
      waitFor('/development/offer-events', response => response.request().postDataJSON()?.event_type === 'checkout_clicked'),
      page.locator(`[data-action="purchase-plan"][data-sku="${monthly}"][data-autorenew="true"]`).click()
    ]);
    assert.equal(checkout.status(), 201);
    assert.equal((await callback.json()).outcome, 'APPLIED');
    assert.deepEqual(await clicked.json(), { accepted: true });
    const replay = await fetch(callback.url(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Qiyu-Payment-Signature': callback.request().headers()['x-qiyu-payment-signature'] },
      body: callback.request().postData()
    });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).outcome, 'APPLIED');
    const ledger = await pool.query(`SELECT orders.development_exposure_id, exposure.clicked_at, payment.outcome,
      exposure.viewed_at::text AS exposure_at, orders.created_at::text AS checkout_at,
      payment.created_at::text AS payment_at,
      (SELECT COUNT(*)::int FROM entitlement_ledgers WHERE source_event_id = payment.provider_event_id
        AND action = 'GRANT' AND source = 'PAYMENT_VERIFIED') AS grants
      FROM subscription_orders orders JOIN payment_events payment USING (account_id, subscription_id)
      JOIN development_offer_exposures exposure ON exposure.account_id = orders.account_id
        AND exposure.exposure_id = orders.development_exposure_id`);
    assert.equal(ledger.rowCount, 1);
    assert.equal(ledger.rows[0].development_exposure_id, exposureId);
    assert.ok(ledger.rows[0].clicked_at);
    assert.equal(ledger.rows[0].outcome, 'APPLIED');
    assert.equal(ledger.rows[0].grants, 3);
    const purchaseEvent = callback.request().postDataJSON();
    const subscriptionId = purchaseEvent.subscription_id;
    const cancellationClient = await pool.connect();
    try {
      await cancellationClient.query('BEGIN');
      const { rows: [withoutRenewal] } = await cancellationClient.query(`UPDATE subscriptions SET auto_renew = false
        WHERE subscription_id = $1 RETURNING development_renewal_cancelled_at`, [subscriptionId]);
      assert.equal(withoutRenewal.development_renewal_cancelled_at, null);
      const { rows: [alreadyDisabled] } = await cancellationClient.query(`UPDATE subscriptions SET state = 'CANCEL_AT_PERIOD_END'
        WHERE subscription_id = $1 RETURNING development_renewal_cancelled_at`, [subscriptionId]);
      assert.equal(alreadyDisabled.development_renewal_cancelled_at, null);
      await cancellationClient.query('ROLLBACK');
      await cancellationClient.query('BEGIN');
      const { rows: [uncommitted] } = await cancellationClient.query(`UPDATE subscriptions
        SET state = 'CANCEL_AT_PERIOD_END', auto_renew = false WHERE subscription_id = $1 RETURNING development_renewal_cancelled_at`,
      [subscriptionId]);
      assert.ok(uncommitted.development_renewal_cancelled_at instanceof Date);
    } finally {
      await cancellationClient.query('ROLLBACK');
      cancellationClient.release();
    }
    const { rows: [restored] } = await pool.query(`SELECT auto_renew, development_renewal_cancelled_at
      FROM subscriptions WHERE subscription_id = $1`, [subscriptionId]);
    assert.deepEqual(restored, { auto_renew: true, development_renewal_cancelled_at: null });
    const cancellationPath = `/subscriptions/${subscriptionId}/cancel-renewal`;
    const cancellationKey = randomUUID();
    const cancelled = await account(cancellationPath, {}, cancellationKey);
    assert.deepEqual(await account(cancellationPath, {}, cancellationKey), cancelled);
    assert.equal(cancelled.subscription.state, 'CANCEL_AT_PERIOD_END');
    assert.equal(cancelled.subscription.auto_renew, false);
    const { rows: [cancellation] } = await pool.query(`SELECT development_renewal_cancelled_at FROM subscriptions
      WHERE subscription_id = $1`, [purchaseEvent.subscription_id]);
    assert.ok(cancellation.development_renewal_cancelled_at instanceof Date);
    const balances = await account('/entitlements');
    assert.ok(balances.entitlements.find(item => item.capability === 'IMAGE_GENERATION').available_quantity > 0);

    const sendRefund = async (overrides = {}) => {
      const body = JSON.stringify({
        ...purchaseEvent, provider_event_id: 'fixture-partial-refund', type: 'REFUND_PARTIAL',
        refund_ref: 'fixture-refund-receipt', refund_amount_fen: 600, refund_currency: 'CNY',
        ...overrides
      });
      const signature = createHmac('sha256', paymentSecret).update(body).digest('hex');
      const response = await fetch(callback.url(), {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Qiyu-Payment-Signature': signature }, body
      });
      return { status: response.status, value: await response.json() };
    };
    assert.equal((await sendRefund()).value.outcome, 'APPLIED');
    assert.equal((await sendRefund()).value.outcome, 'APPLIED');
    assert.equal((await sendRefund({ refund_amount_fen: 800 })).status, 409);
    assert.equal((await sendRefund({ provider_event_id: 'fixture-alias' })).value.reason, 'REFUND_REFERENCE_REUSED');
    assert.equal((await sendRefund({ provider_event_id: 'fixture-over-refund', refund_ref: 'fixture-over-receipt',
      refund_amount_fen: 3400 })).value.reason, 'REFUND_AMOUNT_MISMATCH');
    assert.equal((await sendRefund({ provider_event_id: 'fixture-other-charge', refund_ref: 'fixture-other-receipt',
      transaction_ref: 'fixture-unmatched-charge' })).value.reason, 'REFUND_PURCHASE_UNMATCHED');
    const refundRows = await pool.query(`SELECT refund_ref_hash, refund_amount_fen FROM payment_events
      WHERE subscription_id = $1 AND outcome = 'APPLIED' AND refund_amount_fen IS NOT NULL`, [purchaseEvent.subscription_id]);
    assert.equal(refundRows.rowCount, 1);
    assert.match(refundRows.rows[0].refund_ref_hash, /^[0-9a-f]{64}$/);
    assert.equal(refundRows.rows[0].refund_amount_fen, 600);
    const reportClient = await pool.connect();
    try {
      await reportClient.query('SET ROLE qiyu_product_analytics_reader');
      await assert.rejects(reportClient.query('SELECT content_ciphertext FROM messages LIMIT 0'), { code: '42501' });
      await assert.rejects(reportClient.query('SELECT initial_secret_hash FROM trial_invites LIMIT 0'), { code: '42501' });
      await assert.rejects(reportClient.query('UPDATE trial_behavior_events SET received_at = NOW() WHERE false'), { code: '42501' });
      assert.equal((await reportClient.query('SELECT conversation_id FROM conversations WHERE conversation_id = $1',
        [conversation.conversation_id])).rowCount, 0);
      assert.equal((await reportClient.query('SELECT message_id FROM messages WHERE message_id = $1',
        [message.assistant_message.message_id])).rowCount, 0);
      const report = await runProductAnalyticsReport(reportClient, {
        mode: 'development-simulated',
        from: startedAt.toISOString(),
        to: new Date(Date.now() + 1000).toISOString(),
        asOf: new Date(Date.now() + 8 * 86400000).toISOString(),
        coverageFrom: null
      });
      const [payment] = report.reports.payments;
      assert.equal(Number(payment.simulated_first_paid_orders), 1);
      assert.equal(Number(payment.first_payment_grant_orders), 1);
      assert.equal(Number(payment.simulated_first_paid_without_exposure_orders), 0);
      assert.equal(Number(payment.simulated_gross_fen), 3900);
      assert.equal(Number(payment.known_simulated_refund_fen), 600);
      assert.equal(Number(payment.refunded_orders_missing_amount), 0);
      assert.equal(Number(report.reports.first_renewal[0].recorded_renewal_cancellation_accounts), 1);
      assert.equal(report.reports.first_renewal[0].auto_renew_at_checkout, true);
      const monthlyOffer = report.reports.offers.find(row => row.sku === monthly);
      const { exposure_at, checkout_at, payment_at } = ledger.rows[0];
      assert.equal(Number(monthlyOffer.simulated_first_paid_accounts), 1,
        JSON.stringify({ monthlyOffer, exposure_at, checkout_at, payment_at }));
    } finally {
      await reportClient.query('RESET ROLE');
      reportClient.release();
    }
    if (nativeUrl) {
      const readerLogin = `qiyu_report_${randomBytes(6).toString('hex')}`;
      const readerPassword = randomBytes(24).toString('hex');
      await pool.query(`CREATE ROLE ${readerLogin} LOGIN NOINHERIT PASSWORD '${readerPassword}'`);
      await pool.query(`GRANT qiyu_product_analytics_reader TO ${readerLogin}`);
      const readerUrl = new URL(nativeUrl);
      readerUrl.username = readerLogin;
      readerUrl.password = readerPassword;
      const command = [join(__dirname, '../scripts/run-product-analytics-report.js'), '--mode=development-simulated',
        `--from=${startedAt.toISOString()}`, `--to=${new Date(Date.now() + 1000).toISOString()}`,
        `--as-of=${new Date(Date.now() + 8 * 86400000).toISOString()}`];
      const invoke = url => promisify(execFile)(process.execPath, command, {
        env: { ...process.env, QIYU_ANALYTICS_READONLY_DATABASE_URL: url }, timeout: 10000
      });
      const { stdout } = await invoke(readerUrl.href);
      assert.equal(Number(JSON.parse(stdout).reports.payments[0].simulated_first_paid_orders), 1);
      await assert.rejects(invoke(nativeUrl), { code: 1 });
      await pool.query(`DROP ROLE ${readerLogin}`);
    }
    assert.deepEqual(errors, []);
    await t.test('封测语音和主动关系处理经 HTTP 持久化', async () => {
      await checkVoicePersistence(pool, startedAt);
    });
    if (process.env.QIYU_ANALYTICS_PERF === '1') {
      await closeBrowser();
      closeBrowser = null;
      await t.test('首个文本轮采集开关对照', async (benchmark) => {
        const participants = [{ characterId: character.character_id, request: account }];
        if (parallelPerf) {
          const other = (path, body) => account(path, body, randomUUID(), 'dev-bob-token');
          const { notices: otherNotices } = await other('/required-notices');
          await other(`/required-notices/${otherNotices[0].notice_id}/displayed`, { notice_version: otherNotices[0].notice_version });
          await other('/age/declarations', { date_of_birth: '1993-05-20', confirmed_18_plus: true });
          const { character: otherCharacter } = await other('/characters', { name: '并发统计联调角色' });
          participants.push({ characterId: otherCharacter.character_id, request: other });
        }
        const sample = async (capture) => {
          const conversations = await Promise.all(participants.map(async ({ characterId, request }) => {
            const { conversation: fresh } = await request('/conversations', { character_id: characterId }, randomUUID());
            return { id: fresh.conversation_id, request };
          }));
          const measurements = { capture, mutations: 0 };
          try {
            currentSample = measurements;
            const outcomes = await Promise.allSettled(conversations.map(async ({ id, request }) => {
              const started = performance.now();
              await request(`/conversations/${id}/messages`, { content: { text: '今天出去散步了' } });
              return performance.now() - started;
            }));
            measurements.latencies = outcomes.map(outcome => {
              if (outcome.status === 'rejected') throw outcome.reason;
              return outcome.value;
            });
          } finally {
            currentSample = null;
          }
          const { rows } = await pool.query(`SELECT COUNT(*)::int AS messages, COUNT(effective_chat_source_id)::int AS marked
            FROM messages WHERE conversation_id = ANY($1::uuid[]) GROUP BY conversation_id`, [conversations.map(item => item.id)]);
          assert.deepEqual(rows, participants.map(() => ({ messages: 2, marked: capture ? 1 : 0 })));
          return measurements;
        };
        for (let index = 0; index < 6; index++) await sample(index % 2 === 0);
        const baseline = [], instrumented = [];
        for (let index = 0; index < 32 / participants.length; index++) {
          for (const capture of index % 2 === 0 ? [false, true] : [true, false]) {
            (capture ? instrumented : baseline).push(await sample(capture));
          }
        }
        const summarize = samples => {
          const sorted = samples.flatMap(result => result.latencies).sort((left, right) => left - right);
          return {
            samples: sorted.length,
            p95_ms: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1] * 10) / 10,
            mutations: samples.reduce((total, result) => total + result.mutations, 0)
          };
        };
        const before = summarize(baseline);
        const after = summarize(instrumented);
        assert.ok(before.mutations >= before.samples * 2);
        assert.equal(after.mutations, before.mutations);
        benchmark.diagnostic(JSON.stringify({
          environment: nativeUrl ? 'isolated-native-pg16-http-mock' : 'isolated-pglite-http-mock',
          provider: 'deterministic-development-mock',
          concurrency: participants.length,
          scope: 'one request per account; new conversation; normal text reply; 6 warmup waves',
          capture_off: before, capture_on: after, delta_p95_ms: Math.round((after.p95_ms - before.p95_ms) * 10) / 10
        }));
      });
    }
  } finally {
    try {
      if (closeBrowser) await closeBrowser();
    } finally {
      if (server) await new Promise(resolveClose => server.close(resolveClose));
      if (pool) await pool.end();
      if (socket) await socket.stop();
      if (database) await database.close();
    }
  }
});

async function checkVoicePersistence(pool, startedAt) {
  const { createHash, randomBytes, randomUUID } = require('node:crypto');
  const { credentialHash, hashInitialSecret } = require('../src/domain/trial-invite-auth');
  const { createApp } = require('../src/app');
  const { PostgresStore } = require('../src/persistence/postgres-store');
  const invite = 'TEST-' + randomBytes(10).toString('hex').toUpperCase();
  await pool.query('INSERT INTO trial_invites (invite_code_hash, initial_secret_hash, label) VALUES ($1, $2, $3)',
    [credentialHash(invite), await hashInitialSecret(randomBytes(32).toString('base64url')), 'voice analytics fixture']);
  let providerEvents;
  const transactionErrors = [];
  const store = new PostgresStore({ pool });
  const withAccountTransaction = store.withAccountTransaction.bind(store);
  store.withAccountTransaction = async (...args) => {
    try { return await withAccountTransaction(...args); }
    catch (error) {
      transactionErrors.push({ code: error.code, constraint: error.constraint, column: error.column, message: error.message });
      throw error;
    }
  };
  const server = createApp({
    store, trialAuthEnabled: true, voiceCallEnabled: true,
    textModerator: async () => ({ decision: 'PASS' }),
    asrTranscriber: async () => ({ text: '今天想聊一会儿' }),
    ttsGenerator: async ({ onAudioSegment }) => {
      const bytes = Buffer.from('fixture-mp3');
      onAudioSegment?.(bytes);
      return { asset: { bytes }, providerRequestId: 'fixture-tts' };
    },
    streamingReplyGenerator: {
      async generateStream(_text, _context, onFragment) {
        const reply = '我在，慢慢说。';
        await onFragment(reply);
        return { reply_text: reply, provider: 'fixture-stream', model_version: 'fixture-v1', ai_generated: true };
      }
    },
    mediaStore: {
      async createPendingJob() {},
      async updateJob() {},
      async putAudio({ assetId, bytes, mimeType }) {
        return { objectKey: `tts/${assetId}.mp3`, checksum: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length, mimeType };
      }
    },
    realtimeCallEnabled: true,
    realtimeProvider: {
      model: 'fixture-native',
      async createSession({ onEvent }) {
        providerEvents = onEvent;
        return { close() {}, async sendAudio() {} };
      }
    }
  });
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const signal = AbortSignal.timeout(25000);
  let token;
  const request = async (path, body, { method = body === undefined ? 'GET' : 'POST', key = randomUUID(), expectedStatus } = {}) => {
    const headers = token ? { Authorization: 'Bearer ' + token } : {};
    if (body !== undefined) Object.assign(headers, { 'Content-Type': 'application/json', 'Idempotency-Key': key });
    const response = await fetch(origin + '/api/v1' + path, { signal, headers, method,
      body: body === undefined ? undefined : JSON.stringify(body) });
    const value = await response.json();
    if (expectedStatus !== undefined) assert.equal(response.status, expectedStatus);
    else assert.ok(response.ok, `${path.replace(/\/(?:[0-9a-f-]{36})/gi, '/[id]')} HTTP ${response.status} ${value.error?.code ?? ''}`);
    return value;
  };
  const sse = path => fetch(origin + path, { signal, headers: { Authorization: 'Bearer ' + token, Accept: 'text/event-stream' } });
  try {
    const session = await request('/auth/trial-sessions', { invite_code: invite });
    token = session.tokens.access_token;
    const { notices } = await request('/required-notices');
    await request(`/required-notices/${notices[0].notice_id}/displayed`, { notice_version: notices[0].notice_version });
    await request('/age/declarations', { date_of_birth: '1993-05-20', confirmed_18_plus: true });
    const { character } = await request('/characters', { name: '语音验收角色' });
    const { conversation } = await request('/conversations', { character_id: character.character_id });
    const convoPath = `/conversations/${conversation.conversation_id}`;
    await request('/privacy/trial-behavior', { enabled: true });
    const views = [{ event_id: randomUUID(), event_type: 'relationship_action', character_id: character.character_id },
      { event_id: randomUUID(), event_type: 'access_info_viewed' }];
    const accepted = await request('/trial-behavior-events', { events: views });
    assert.deepEqual(new Set(accepted.accepted_event_ids), new Set(views.map(event => event.event_id)));
    assert.deepEqual(await request('/trial-behavior-events', { events: views }), { accepted_event_ids: [] });
    await request('/trial-behavior-events', { events: [views[0], views[0]] }, { expectedStatus: 400 });
    const { rows: [viewReceipt] } = await pool.query('SELECT received_at FROM trial_behavior_events WHERE event_id = $1', [views[0].event_id]);
    const waitForAppClock = viewReceipt.received_at.getTime() - Date.now() + 1;
    assert.ok(waitForAppClock < 5000, '隔离数据库和应用时钟偏差过大');
    if (waitForAppClock > 0) await require('node:timers/promises').setTimeout(waitForAppClock);

    const { call } = await request(convoPath + '/calls', {});
    const callPath = `/calls/${call.call_id}`;
    const { turn } = await request(callPath + '/turns', {});
    const turnPath = callPath + `/turns/${turn.turn_id}`;
    await request(turnPath + '/audio-chunks', { chunk_index: 0, audio_base64: Buffer.alloc(32000).toString('base64') });
    const finalized = await request(turnPath + '/finalize', {});
    const ordinaryStream = await sse(finalized.stream.stream_url);
    const ordinaryEvents = await ordinaryStream.text();
    assert.equal(ordinaryStream.status, 200);
    assert.match(ordinaryEvents, /^event: call\.turn\.completed$/m);
    assert.deepEqual(transactionErrors, []);
    assert.doesNotMatch(ordinaryEvents, /^event: message\.failed$/m);
    await request(callPath + '/end', {});

    const native = await request(convoPath + '/realtime-calls', {});
    const nativeStream = await sse(native.stream_url);
    assert.equal(nativeStream.status, 200);
    const reader = nativeStream.body.getReader();
    let buffer = '';
    const waitEvent = async event => {
      const marker = 'event: ' + event + '\n';
      while (!buffer.includes(marker)) {
        const { value, done } = await reader.read();
        assert.equal(done, false, 'missing ' + event);
        buffer += Buffer.from(value).toString('utf8');
      }
      buffer = buffer.slice(buffer.indexOf(marker) + marker.length);
    };
    try {
      await waitEvent('realtime.ready');
      const questionId = 'fixture-question', replyId = 'fixture-reply', segmentId = 'fixture-segment';
      providerEvents({ type: 'speech-start', questionId });
      providerEvents({ type: 'transcript', role: 'user', text: '后来怎么样了', final: true, questionId });
      providerEvents({ type: 'sentence-start', text: '我们接着说。', questionId, replyId, segmentId });
      providerEvents({ type: 'audio', bytes: Buffer.alloc(480), sampleRate: 24000, format: 'pcm_s16le', questionId, replyId, segmentId });
      providerEvents({ type: 'sentence-end', questionId, replyId, segmentId });
      providerEvents({ type: 'response-complete', questionId, replyId });
      await waitEvent('realtime.response-completed');
      await request(`/realtime-calls/${native.session_id}/end`, {});
      await waitEvent('realtime.closed');
    } finally {
      await reader.cancel();
    }

    const { rows } = await pool.query(`SELECT source.provider, reply.ai_generated,
      reply.effective_chat_started_at <= reply.created_at AS observed_start_before_reply,
      reply.effective_chat_session_key IS NOT NULL AS has_analytics_session
      FROM messages reply JOIN messages source ON source.message_id = reply.effective_chat_source_id
      WHERE reply.conversation_id = $1 AND source.conversation_id = $1
      ORDER BY source.provider`, [conversation.conversation_id]);
    assert.deepEqual(rows, [
      { provider: 'tencent-asr', ai_generated: true, observed_start_before_reply: null, has_analytics_session: false },
      { provider: 'volcengine-realtime', ai_generated: true, observed_start_before_reply: true, has_analytics_session: true }
    ]);
    const { rows: [feedbackTarget] } = await pool.query(`SELECT message_id FROM messages
      WHERE conversation_id = $1 AND effective_chat_source_id IS NOT NULL ORDER BY created_at LIMIT 1`,
    [conversation.conversation_id]);
    const feedbackPath = `/messages/${feedbackTarget.message_id}/feedback`;
    const feedbackNote = '合成反馈正文，不得进入聚合报告';
    const feedbackOptions = { key: randomUUID() };
    const feedbackBody = { type: 'OOC', severity: 'LOW', note: feedbackNote };
    const submitted = await request(feedbackPath, feedbackBody, feedbackOptions);
    const replayed = await request(feedbackPath, feedbackBody, feedbackOptions);
    assert.equal(submitted.feedback.feedback_id, replayed.feedback.feedback_id);
    await request(feedbackPath, { type: 'MEMORY_ERROR', severity: 'MEDIUM' });
    const accountId = session.account.account_id;
    const inserted = await pool.query(`INSERT INTO relationship_assets
      (account_id, character_id, type, value_json, display_text, state, activation_actor, index_state)
      VALUES ($1, $2, 'PREFERENCE', '{"text":"合成偏好"}', '合成偏好', 'ACTIVE', 'USER', 'PENDING') RETURNING asset_id`,
    [accountId, character.character_id]);
    const initialId = inserted.rows[0].asset_id;
    const processCount = async () => Number((await pool.query(
      "SELECT COUNT(*) AS count FROM trial_behavior_events WHERE account_id = $1 AND action_kind = 'PROCESS'", [accountId])).rows[0].count);
    assert.equal(await processCount(), 0);
    assert.deepEqual(await request('/privacy/trial-behavior', { enabled: true }), { enabled: true });
    const old = await request(`/relationship-assets/${initialId}`, { expected_version: 1, display_text: '旧授权下修订' }, { method: 'PATCH' });
    assert.equal(await processCount(), 0);
    assert.deepEqual(await request('/privacy/trial-behavior', { enabled: true, include_relationship_actions: true }),
      { enabled: true, relationship_processing_enabled: true });
    const editPath = `/relationship-assets/${old.revision.asset_id}`;
    await request(editPath, { expected_version: 99, display_text: '冲突版本' }, { method: 'PATCH', expectedStatus: 409 });
    assert.equal(await processCount(), 0);
    const edit = { expected_version: 1, display_text: '自愿统计后修订' };
    const editOptions = { method: 'PATCH', key: randomUUID() };
    const changed = await request(editPath, edit, editOptions);
    const repeated = await request(editPath, edit, editOptions);
    assert.equal(changed.revision.asset_id, repeated.revision.asset_id);
    assert.equal(await processCount(), 1);
    const { runProductAnalyticsReport } = require('../scripts/run-product-analytics-report');
    const reportClient = await pool.connect();
    try {
      await reportClient.query('SET ROLE qiyu_product_analytics_reader');
      assert.equal((await reportClient.query('SELECT message_id FROM messages WHERE message_id = $1', [feedbackTarget.message_id])).rowCount, 1);
      const report = await runProductAnalyticsReport(reportClient, {
        mode: 'closed-trial', from: startedAt.toISOString(), to: new Date(Date.now() + 1000).toISOString(),
        asOf: new Date(Date.now() + 2 * 86400000).toISOString(), coverageFrom: startedAt.toISOString()
      });
      const [voice] = report.reports.voice_turns;
      assert.equal(Number(voice.first_voice_chat_accounts), 1);
      assert.equal(Number(voice.ordinary_call_accounts), 1);
      assert.equal(Number(voice.native_realtime_accounts), 1);
      assert.equal(Number(voice.effective_voice_turns), 2);
      assert.equal(Number(report.reports.first_chat[0].first_chat_activated_accounts), 0);
      assert.equal(Number(report.reports.core_activation[0].first_effective_any_accounts), 1);
      assert.equal(Number(report.reports.core_activation[0].six_turn_session_accounts), 0);
      assert.equal(Number(report.reports.core_activation[0].core_interaction_accounts), 1);
      assert.equal(Number(report.reports.behavior[0].timeline_process_accounts), 1);
      assert.equal(Number(report.reports.behavior[0].timeline_view_accounts), 1);
      assert.equal(Number(report.reports.behavior[0].relationship_followthrough_accounts), 0);
      assert.equal(Number(report.reports.behavior[0].relationship_any_followthrough_accounts), 1);
      assert.equal(Number(report.reports.behavior[0].processing_any_followthrough_accounts), 0);
      assert.deepEqual(report.reports.quality_feedback.map(row => [row.type, row.severity, Number(row.submissions), Number(row.reporting_accounts)]), [
        ['MEMORY_ERROR', 'MEDIUM', 1, 1], ['OOC', 'LOW', 1, 1]
      ]);
      assert.ok(!JSON.stringify(report).includes(feedbackNote));
    } finally {
      await reportClient.query('RESET ROLE');
      reportClient.release();
    }
    await pool.query(`INSERT INTO trial_behavior_events
      (account_id, event_id, event_type, character_id, action_kind, received_at)
      SELECT account_id, gen_random_uuid(), event_type, character_id, action_kind,
        statement_timestamp() - INTERVAL '31 days'
      FROM trial_behavior_events CROSS JOIN generate_series(1, 2001)
      WHERE account_id = $1 AND action_kind = 'PROCESS'`, [accountId]);
    const purgeSql = await readFile(join(__dirname, '../scripts/purge-expired-trial-behavior.sql'), 'utf8');
    assert.equal(await processCount(), 2002);
    const databaseUrl = nativeUrl || `postgresql://postgres@127.0.0.1:${pool.options.port}/postgres`;
    const workerEnv = Object.fromEntries(Object.entries(process.env)
      .filter(([name]) => /^(PATH|SYSTEMROOT|TEMP|TMP|TMPDIR)$/i.test(name)));
    const workerPath = join(__dirname, '../scripts/run-workers.js');
    const stopWorker = new AbortController();
    const worker = promisify(execFile)(process.execPath, [workerPath, '--interval-ms=5000'], {
      env: { ...workerEnv, NODE_ENV: 'test', QIYU_PERSISTENCE: 'postgres', DATABASE_URL: databaseUrl },
      signal: stopWorker.signal,
      timeout: 20000
    });
    const workerClosed = new Promise(resolveClose => worker.child.once('close', resolveClose));
    let workerOutput = '';
    worker.child.stdout.setEncoding('utf8').on('data', chunk => {
      workerOutput += chunk;
      if (/封测浏览明细清理 1 项/.test(workerOutput)) stopWorker.abort();
    });
    const workerResult = await worker.catch(error => {
      if (error.code !== 'ABORT_ERR' || !stopWorker.signal.aborted) throw error;
      return error;
    }).finally(() => workerClosed);
    assert.doesNotMatch(workerResult.stderr, /封测浏览明细清理失败/);
    assert.deepEqual([...workerOutput.matchAll(/封测浏览明细清理 (\d+) 项/g)].map(match => Number(match[1])), [2000, 1]);
    assert.equal((await pool.query(purgeSql)).rowCount, 0);
    assert.equal(await processCount(), 1);
    await request('/privacy/trial-behavior', { enabled: false });
    assert.equal(await processCount(), 0);
  } finally {
    server.closeAllConnections();
    await new Promise(resolveClose => server.close(resolveClose));
  }
}
