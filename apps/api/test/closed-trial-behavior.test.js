'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { trialBehavior, validTrialBehaviorMetadata } = require('../src/persistence/postgres-trial-behavior');

const runtime = process.env.QIYU_ANALYTICS_PGLITE_MODULE;
const uuid = (value) => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;

async function initializeBehaviorSchema(database) {
  await database.exec(`
    CREATE ROLE qiyu_app;
    CREATE SCHEMA app;
    CREATE FUNCTION app.current_account_id() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT NULLIF(current_setting('app.account_id', true), '')::uuid $$;
    CREATE FUNCTION app.uuid_v7() RETURNS uuid LANGUAGE sql VOLATILE AS $$ SELECT gen_random_uuid() $$;
    GRANT USAGE ON SCHEMA app TO qiyu_app;
    CREATE TABLE schema_migrations (migration_id text PRIMARY KEY);
    CREATE TABLE accounts (account_id uuid PRIMARY KEY, account_status text DEFAULT 'OPEN', deleted_at timestamptz);
    CREATE TABLE characters (character_id uuid PRIMARY KEY, account_id uuid, status text DEFAULT 'ACTIVE', deleted_at timestamptz);
    CREATE TABLE relationship_assets (account_id uuid, character_id uuid, activation_actor text, state text, deleted_at timestamptz);
    GRANT SELECT, UPDATE ON accounts TO qiyu_app;
    GRANT SELECT ON characters TO qiyu_app;
  `);
  await database.exec(readFileSync(join(__dirname, '../../../infra/postgres/migrations/113_closed_trial_behavior.sql'), 'utf8'));
  await database.exec(readFileSync(join(__dirname, '../../../infra/postgres/migrations/115_trial_behavior_delivery_metadata.sql'), 'utf8'));
  await database.exec(readFileSync(join(__dirname, '../../../infra/postgres/migrations/116_trial_relationship_processing.sql'), 'utf8'));
}

function behaviorPool(database) {
  return { connect: async () => ({ query: async (sql, args) => {
    const result = await database.query(sql, args);
    return { ...result, rowCount: result.affectedRows };
  }, release() {} }) };
}

test('封测浏览需授权，实例重复及跨账户角色不入库，关闭和注销清除明细', {
  skip: !runtime && 'QIYU_ANALYTICS_PGLITE_MODULE is not configured'
}, async () => {
  const { PGlite } = require(runtime);
  const database = new PGlite();
  const pool = behaviorPool(database);
  try {
    await initializeBehaviorSchema(database);
    await database.exec(`
      INSERT INTO accounts (account_id) VALUES ('${uuid(1)}'), ('${uuid(2)}');
      INSERT INTO characters (character_id, account_id) VALUES ('${uuid(3)}', '${uuid(1)}'), ('${uuid(4)}', '${uuid(2)}');
    `);
    const account = uuid(1);
    const event = { event_id: uuid(5), event_type: 'relationship_action', character_id: uuid(3) };
    assert.deepEqual(await trialBehavior(pool, account), { enabled: false });
    assert.deepEqual(await trialBehavior(pool, account, { event }), { accepted: false });
    assert.deepEqual(await trialBehavior(pool, account, { enabled: true }), { enabled: true });
    assert.deepEqual(await trialBehavior(pool, account, { event: { ...event, character_id: uuid(4) } }), { accepted: false });
    assert.deepEqual(await trialBehavior(pool, account, { event }), { accepted: true });
    assert.deepEqual(await trialBehavior(pool, account, { event }), { accepted: false });

    await database.exec(`BEGIN; SET LOCAL ROLE qiyu_app; SET LOCAL app.account_id = '${uuid(2)}';`);
    assert.deepEqual((await database.query('SELECT event_id FROM trial_behavior_events')).rows, []);
    await database.exec('ROLLBACK');
    await database.exec(`
      CREATE TABLE trial_invites (account_id uuid, first_claimed_at timestamptz);
      CREATE TABLE conversations (conversation_id integer, account_id uuid, character_id uuid, status text, deleted_at timestamptz);
      CREATE TABLE messages (message_id integer, conversation_id integer, effective_chat_source_id integer,
        actor text, created_at timestamptz, deleted_at timestamptz, call_session_id integer, provider text, effective_chat_started_at timestamptz);
      CREATE TABLE call_turns (call_session_id integer, account_id uuid, user_message_id integer,
        assistant_message_id integer, state text, interrupted boolean, created_at timestamptz, ended_at timestamptz);
      INSERT INTO trial_invites VALUES ('${account}', '2026-11-18 00:00Z');
      UPDATE trial_behavior_events SET received_at = '2026-11-18 15:50Z';
      INSERT INTO conversations VALUES (1, '${account}', '${uuid(3)}', 'ACTIVE', NULL);
      INSERT INTO messages VALUES
        (1, 1, NULL, 'USER', '2026-11-18 15:51Z', NULL),
        (2, 1, 1, 'ASSISTANT', '2026-11-18 15:52Z', NULL),
        (3, 1, 1, 'ASSISTANT', '2026-11-18 15:53Z', NULL),
        (4, 1, NULL, 'USER', '2026-11-18 15:59Z', NULL),
        (5, 1, 4, 'ASSISTANT', '2026-11-18 16:00Z', NULL);
    `);
    const query = readFileSync(join(__dirname, '../scripts/closed-trial-behavior-report.sql'), 'utf8');
    const report = () => database.query(query, ['2026-11-18 00:00Z', '2026-11-19 00:00Z']);
    assert.deepEqual((await report()).rows, [{
      timeline_view_accounts: 1, timeline_process_accounts: 0, access_info_view_accounts: 0,
      relationship_followthrough_accounts: 0, processing_followthrough_accounts: 0,
      relationship_any_followthrough_accounts: 0, processing_any_followthrough_accounts: 0
    }]);
    await database.exec("UPDATE messages SET created_at = '2026-11-18 15:59:59Z' WHERE message_id = 5");
    assert.equal((await report()).rows[0].relationship_followthrough_accounts, 1);
    await trialBehavior(pool, account, { enabled: true, includeRelationshipActions: true });
    await database.exec(`
      INSERT INTO relationship_assets VALUES
        ('${account}', '${uuid(3)}', 'USER', 'ACTIVE', NULL),
        ('${account}', '${uuid(3)}', 'SYSTEM', 'ACTIVE', NULL),
        ('${account}', '${uuid(3)}', 'USER', 'DELETED', statement_timestamp());
      UPDATE trial_behavior_events SET received_at = '2026-11-18 15:51:30Z' WHERE action_kind = 'PROCESS';
    `);
    const processed = (await database.query("SELECT COUNT(*) AS count FROM trial_behavior_events WHERE action_kind = 'PROCESS'")).rows;
    assert.equal(processed[0].count, 1);
    assert.equal((await report()).rows[0].timeline_process_accounts, 1);
    assert.equal((await report()).rows[0].processing_followthrough_accounts, 0);
    await database.exec("UPDATE trial_behavior_events SET received_at = '2026-11-18 15:50Z' WHERE action_kind = 'PROCESS'");
    assert.equal((await report()).rows[0].processing_followthrough_accounts, 1);
    await database.exec(`
      UPDATE messages SET provider = 'volcengine-realtime' WHERE message_id = 4;
      UPDATE messages SET effective_chat_started_at = '2026-11-18 15:49Z' WHERE message_id = 5;
    `);
    assert.equal((await report()).rows[0].processing_any_followthrough_accounts, 0);
    await database.exec("UPDATE messages SET effective_chat_started_at = '2026-11-18 15:55Z' WHERE message_id = 5");
    assert.equal((await report()).rows[0].processing_any_followthrough_accounts, 1);
    assert.equal((await report()).rows[0].processing_followthrough_accounts, 0);
    await database.exec("UPDATE messages SET effective_chat_started_at = NULL WHERE message_id = 5");
    assert.equal((await report()).rows[0].processing_any_followthrough_accounts, 0);
    const metadata = { entry_surface: 'data', client_build: '20261119-behavior-delivery', observed_at: '2026-11-18T15:49:00.000Z' };
    for (const eventId of [uuid(71), uuid(72)]) {
      await trialBehavior(pool, account, { event: { event_id: eventId, event_type: 'access_info_viewed', metadata } });
    }
    await database.query("UPDATE trial_behavior_events SET received_at = '2026-11-18 15:50Z' WHERE event_id = $1", [uuid(71)]);
    await database.query("UPDATE trial_behavior_events SET received_at = '2026-11-18 15:48Z' WHERE event_id = $1", [uuid(72)]);
    const delivery = readFileSync(join(__dirname, '../scripts/closed-trial-behavior-delivery-report.sql'), 'utf8');
    const deliveryRows = (await database.query(delivery, ['2026-11-18 00:00Z', '2026-11-19 00:00Z'])).rows;
    assert.deepEqual(deliveryRows.map(row => [row.entry_surface, row.received_events, row.accounts,
      row.missing_metadata_events, row.unusable_client_clock_events, row.delayed_events]), [
      ['data', 2, 1, 0, 1, 1], [null, 1, 1, 1, 0, 0]
    ]);
    await database.exec("UPDATE trial_behavior_events SET received_at = statement_timestamp() - INTERVAL '31 days'");
    await trialBehavior(pool, account, { event: { event_id: uuid(6), event_type: 'access_info_viewed' } });
    await database.exec(readFileSync(join(__dirname, '../scripts/purge-expired-trial-behavior.sql'), 'utf8'));
    assert.deepEqual((await database.query('SELECT event_id FROM trial_behavior_events')).rows, [{ event_id: uuid(6) }]);
    await trialBehavior(pool, account, { enabled: false });
    assert.deepEqual((await database.query('SELECT event_id FROM trial_behavior_events')).rows, []);
    await trialBehavior(pool, account, { enabled: true });
    assert.deepEqual(await trialBehavior(pool, account, { event }), { accepted: true });
    await database.exec(`BEGIN; SET LOCAL ROLE qiyu_app; SET LOCAL app.account_id = '${account}';
      UPDATE accounts SET account_status = 'CLOSING' WHERE account_id = '${account}'; COMMIT;`);
    assert.deepEqual((await database.query('SELECT event_id FROM trial_behavior_events')).rows, []);
    await assert.rejects(trialBehavior(pool, account, { event }), { code: 'ACCOUNT_NOT_OPEN' });
  } finally {
    await database.close();
  }
});

test('浏览事件元数据仅接受白名单入口、发布标签和有效 UTC 毫秒时间', () => {
  const metadata = { entry_surface: 'data', client_build: '20261119-behavior-delivery', observed_at: '2026-11-19T08:00:00.000Z' };
  assert.equal(validTrialBehaviorMetadata(metadata), true);
  for (const changes of [{ entry_surface: '/account/101' }, { client_build: 'attacker@example.com' },
    { observed_at: '2026-02-30T00:00:00.000Z' }, { observed_at: '2026-11-19' }, { extra: true }]) {
    assert.equal(validTrialBehaviorMetadata({ ...metadata, ...changes }), false);
  }
});

test('真实浏览器经封测 HTTP 将可见浏览写入数据库并在关闭时清除', {
  skip: (!runtime || process.env.QIYU_ANALYTICS_BROWSER_E2E !== '1') && 'isolated analytics browser run not configured',
  timeout: 60_000
}, async () => {
  const { PGlite } = require(runtime);
  const { randomBytes } = require('node:crypto');
  const { createApp } = require('../src/app');
  const { DevelopmentStore } = require('../src/domain/store');
  const { MemoryTrialInviteAuth } = require('../src/domain/trial-invite-auth');
  const { launchIsolatedBrowser } = require('../scripts/isolated-browser');
  const database = new PGlite();
  const accountId = uuid(101);
  const characterId = uuid(102);
  const store = new DevelopmentStore({ accountIds: [] });
  const next = store.next.bind(store);
  store.next = prefix => prefix === 'acct_trial' ? accountId : prefix === 'chr' ? characterId : next(prefix);
  store.pool = behaviorPool(database);
  const trialAuth = new MemoryTrialInviteAuth({ store });
  const invite = `TEST-${randomBytes(10).toString('hex').toUpperCase()}`;
  let server;
  let closeBrowser;
  try {
    await initializeBehaviorSchema(database);
    await database.query('INSERT INTO accounts (account_id) VALUES ($1)', [accountId]);
    await database.query('INSERT INTO characters (character_id, account_id) VALUES ($1, $2)', [characterId, accountId]);
    await trialAuth.provisionInvite({ inviteCode: invite, initialSecret: randomBytes(32).toString('base64url'), label: 'analytics fixture' });
    server = createApp({ store, trialAuth, trialAuthEnabled: true });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const launched = await launchIsolatedBrowser({ channel: 'chrome', headless: true });
    closeBrowser = launched.close;
    const page = await launched.browser.newPage({ viewport: { width: 402, height: 874 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(10_000);
    const errors = [];
    const eventRequests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.url().endsWith('/trial-behavior-events')) eventRequests.push(...request.postDataJSON().events);
    });
    await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    let responseLost = false;
    await page.route('**/trial-behavior-events', async route => {
      if (responseLost) return route.continue();
      responseLost = true;
      const persisted = await route.fetch();
      assert.equal(persisted.status(), 200);
      assert.equal((await persisted.json()).accepted_event_ids.length, 1);
      return route.fulfill({ status: 503, json: { code: 'FIXTURE_RESPONSE_LOST' } });
    });
    const action = name => page.locator(`[data-action="${name}"]`).filter({ visible: true }).first().click();
    const nav = name => page.locator(`nav.apricot-nav [data-action="${name}"]`).click();
    const waitApi = async (path, method, run, success = false) => {
      const pending = page.waitForResponse(response => response.url() === origin + '/api/v1' + path &&
        response.request().method() === method && (!success || response.ok()));
      const [response] = await Promise.all([pending, run()]);
      assert.equal(response.status(), 200);
      return response.json();
    };

    await page.goto(origin);
    await page.locator('[name="invite_code"]').fill(invite);
    await page.locator('#trial-login-form .btn-primary').click();
    await page.locator('[data-notice-check]').first().waitFor();
    for (const checkbox of await page.locator('[data-notice-check]').all()) await checkbox.check();
    await action('submit-notices');
    await page.locator('[name="birth_date"]').fill('1993-05-20');
    await page.locator('[name="adult_confirmed"]').check();
    await page.locator('#age-form .btn-primary').click();
    await page.locator('[name="character_name"]').fill('林默');
    await page.locator('[name="rights_confirmed"]').check();
    await page.locator('#character-form .btn-primary').click();
    await page.locator('#message-form').waitFor();
    store.assets.set('fixture-memory', {
      asset_id: 'fixture-memory', account_id: accountId, character_id: characterId, type: 'development_note',
      display_text: '合成测试回忆', state: 'ACTIVE', version: 1, created_at: new Date().toISOString()
    });

    await nav('open-profile');
    assert.deepEqual(await waitApi('/privacy/trial-behavior', 'GET', () => action('open-data')), { enabled: false });
    assert.equal(eventRequests.length, 0);
    assert.deepEqual(await waitApi('/privacy/trial-behavior', 'POST', () => action('enable-trial-behavior')),
      { enabled: true, relationship_processing_enabled: true });
    assert.deepEqual(await waitApi('/trial-behavior-events', 'POST', () => action('open-subscription'), true), { accepted_event_ids: [] });
    assert.deepEqual(eventRequests[0], eventRequests[1]);
    assert.equal(eventRequests[0].event_type, 'access_info_viewed');
    assert.equal(eventRequests[0].metadata.entry_surface, 'data');
    assert.equal(eventRequests[0].metadata.client_build, '20261126-email-login');
    assert.ok(validTrialBehaviorMetadata(eventRequests[0].metadata));
    await action('back-chat');
    if (await page.getByRole('heading', { name: '数据与隐私', exact: true }).isVisible()) await action('back-chat');
    await nav('open-assets');
    const queued = await waitApi('/trial-behavior-events', 'POST', async () => {
      const [timelineResponse] = await Promise.all([
        page.waitForResponse(response => response.url().includes('/api/v1/timeline?filter=memory')),
        page.getByRole('button', { name: '记忆', exact: true }).click()
      ]);
      assert.equal(timelineResponse.status(), 200);
      assert.equal((await timelineResponse.json()).entries[0]?.display_text, '合成测试回忆');
      await page.locator('.timeline-entry').first().scrollIntoViewIfNeeded();
    });
    assert.deepEqual(queued.accepted_event_ids, [eventRequests[2].event_id]);
    assert.deepEqual(eventRequests.map(event => event.event_type), ['access_info_viewed', 'access_info_viewed', 'relationship_action']);
    assert.equal(eventRequests[2].character_id, characterId);
    await page.getByRole('button', { name: '全部', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#app')?.getAttribute('aria-busy') !== 'true');
    assert.equal(eventRequests.length, 3);
    await nav('open-profile');
    await action('open-data');
    assert.deepEqual(await waitApi('/privacy/trial-behavior', 'POST', () => action('disable-trial-behavior')), { enabled: false });
    await action('open-subscription');
    await page.getByRole('heading', { name: '试用与可用能力' }).waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(eventRequests.length, 3);
    assert.deepEqual((await database.query('SELECT event_id FROM trial_behavior_events')).rows, []);
    assert.deepEqual(errors, []);
  } finally {
    try {
      if (closeBrowser) await closeBrowser();
    } finally {
      if (server) await new Promise(resolve => server.close(resolve));
      await database.close();
    }
  }
});
