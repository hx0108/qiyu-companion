'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const runtime = process.env.QIYU_ANALYTICS_PGLITE_MODULE;

test('封测漏斗对成熟账户计数并按同会话去重有效轮', {
  skip: !runtime && 'QIYU_ANALYTICS_PGLITE_MODULE is not configured'
}, async () => {
  const { PGlite } = require(runtime);
  const database = new PGlite();
  try {
    await database.exec(`
      CREATE TABLE schema_migrations (migration_id text PRIMARY KEY);
      CREATE TABLE trial_invites (account_id integer UNIQUE, first_claimed_at timestamptz);
      CREATE TABLE characters (account_id integer, status text, created_at timestamptz, deleted_at timestamptz);
      CREATE TABLE conversations (conversation_id integer PRIMARY KEY, account_id integer, status text, deleted_at timestamptz);
      CREATE TABLE messages (
        message_id uuid PRIMARY KEY, conversation_id integer, actor text,
        ai_generated boolean NOT NULL, created_at timestamptz, deleted_at timestamptz
      );
    `);
    const migration = readFileSync(join(__dirname, '../../../infra/postgres/migrations/112_effective_chat_turn.sql'), 'utf8');
    await database.exec(migration);
    await database.exec(`
      INSERT INTO trial_invites VALUES
        (1, '2026-11-18 00:00Z'), (2, '2026-11-18 00:00Z'), (3, '2026-11-18 00:00Z'),
        (4, '2026-11-19 18:00Z'), (5, '2026-11-17 23:59Z'), (6, '2026-11-20 00:00Z'),
        (7, '2026-11-18 00:00Z'), (8, '2026-11-18 00:00Z'), (9, '2026-11-19 00:00Z');
      INSERT INTO characters VALUES
        (1, 'ARCHIVED', '2026-11-18 01:00Z', NULL), (2, 'ACTIVE', '2026-11-18 01:00Z', NULL),
        (3, 'ACTIVE', '2026-11-19 00:00Z', NULL), (4, 'ACTIVE', '2026-11-19 20:00Z', NULL),
        (7, 'DELETED', '2026-11-18 01:00Z', '2026-11-18 02:00Z');
      INSERT INTO conversations VALUES
        (11, 1, 'ACTIVE', NULL), (21, 2, 'ACTIVE', NULL), (22, 2, 'ACTIVE', NULL),
        (31, 3, 'ACTIVE', NULL), (71, 7, 'ACTIVE', NULL),
        (81, 8, 'DELETED', '2026-11-18 02:00Z');
    `);

    const insertTurn = async (conversation, index, {
      responseAt = '2026-11-18 02:00Z', sourceAt = '2026-11-18 01:00Z', sourceDeletedAt = null, repeat = false
    } = {}) => {
      const uuid = (value) => `00000000-0000-0000-0000-${String(value).padStart(12, '0')}`;
      const source = uuid(conversation * 100 + index);
      await database.query("INSERT INTO messages VALUES ($1, $2, 'USER', false, $3, $4, NULL)",
        [source, conversation, sourceAt, sourceDeletedAt]);
      const insertReply = "INSERT INTO messages VALUES ($1, $2, 'ASSISTANT', true, $3, NULL, $4)";
      await database.query(insertReply, [uuid(conversation * 100 + 20 + index), conversation, responseAt, source]);
      if (repeat) await database.query(insertReply, [uuid(conversation * 100 + 40 + index), conversation, responseAt, source]);
    };

    for (const index of [1, 2, 3, 4, 5, 6]) await insertTurn(11, index,
      { responseAt: index === 1 ? '2026-11-18 01:30Z' : undefined });
    for (const index of [1, 2, 3, 4, 5]) await insertTurn(21, index, { repeat: index === 1 });
    await insertTurn(22, 1);
    await insertTurn(31, 1, { responseAt: '2026-11-19 00:00Z' });
    await insertTurn(71, 1, { sourceDeletedAt: '2026-11-18 03:00Z' });
    await insertTurn(81, 1);
    await insertTurn(31, 2);
    await insertTurn(31, 3);
    await insertTurn(31, 4);
    await insertTurn(31, 5);
    await database.exec(`
      ALTER TABLE messages ADD COLUMN call_session_id integer;
      ALTER TABLE messages ADD COLUMN provider text;
      CREATE TABLE call_turns (call_session_id integer, account_id integer, user_message_id uuid,
        assistant_message_id uuid, state text, interrupted boolean, ended_at timestamptz);
      UPDATE messages SET provider = 'volcengine-realtime' WHERE message_id = '00000000-0000-0000-0000-000000003102';
      UPDATE messages SET provider = 'tencent-asr', call_session_id = 51
        WHERE message_id IN ('00000000-0000-0000-0000-000000003103', '00000000-0000-0000-0000-000000003104', '00000000-0000-0000-0000-000000003105');
      INSERT INTO call_turns VALUES
        (51, 3, '00000000-0000-0000-0000-000000003103', '00000000-0000-0000-0000-000000003123',
          'COMPLETED', false, '2026-11-18 02:01Z'),
        (51, 3, '00000000-0000-0000-0000-000000003104', '00000000-0000-0000-0000-000000003124',
          'INTERRUPTED', true, '2026-11-18 02:01Z'),
        (51, 3, '00000000-0000-0000-0000-000000003105', '00000000-0000-0000-0000-000000003125',
          'COMPLETED', false, '2026-11-19 00:00Z');
    `);

    const report = readFileSync(join(__dirname, '../scripts/closed-trial-first-chat-report.sql'), 'utf8');
    const parameters = ['2026-11-17 00:00Z', '2026-11-20 00:00Z', '2026-11-20 00:00Z', '2026-11-18 00:00Z'];
    const { rows } = await database.query(report, parameters);
    assert.deepEqual(rows, [{
      access_activated_accounts: 7,
      mature_accounts: 6,
      character_ready_accounts: 2,
      first_chat_activated_accounts: 2,
      six_turn_conversation_accounts: 1,
      median_seconds_to_first_text_reply: 6300
    }]);
    const withoutCoverage = await database.query(report, [...parameters.slice(0, 3), null]);
    assert.equal(withoutCoverage.rows[0].access_activated_accounts, 0);
    const voiceReport = readFileSync(join(__dirname, '../scripts/closed-trial-voice-turn-report.sql'), 'utf8');
    assert.deepEqual((await database.query(voiceReport, parameters)).rows, [{
      mature_accounts: 6, first_voice_chat_accounts: 1, native_realtime_accounts: 1,
      ordinary_call_accounts: 1, effective_voice_turns: 2
    }]);
    await database.exec(`
      ALTER TABLE conversations ADD COLUMN character_id integer;
      UPDATE conversations SET character_id = account_id;
      INSERT INTO conversations VALUES (91, 9, 'ACTIVE', NULL, 9);
      ALTER TABLE messages ADD COLUMN effective_chat_started_at timestamptz;
      ALTER TABLE messages ADD COLUMN effective_chat_session_key uuid;
      ALTER TABLE call_turns ADD COLUMN created_at timestamptz;
      UPDATE call_turns SET created_at = '2026-11-18 01:00Z';
      UPDATE messages SET effective_chat_started_at = '2026-11-18 01:00Z'
        WHERE message_id = '00000000-0000-0000-0000-000000003122';
      CREATE TABLE trial_behavior_events (account_id integer, character_id integer, event_id integer, event_type text, received_at timestamptz);
      INSERT INTO trial_behavior_events VALUES
        (1,1,1,'relationship_action','2026-11-18 00:59Z'),
        (3,3,2,'relationship_action','2026-11-18 00:59Z'),
        (2,99,3,'relationship_action','2026-11-18 00:59Z');
    `);
    for (const index of [1, 2, 3, 4, 5, 6]) {
      await insertTurn(91, index, { sourceAt: '2026-11-19 01:00Z', responseAt: '2026-11-19 01:01Z' });
    }
    await database.exec(`
      UPDATE messages SET provider = 'volcengine-realtime' WHERE conversation_id = 91;
      UPDATE messages SET effective_chat_session_key = '00000000-0000-0000-0000-000000009100'
        WHERE conversation_id = 91 AND actor = 'ASSISTANT';
      UPDATE messages SET effective_chat_session_key = '00000000-0000-0000-0000-000000009101'
        WHERE message_id = '00000000-0000-0000-0000-000000009126';
    `);
    const core = readFileSync(join(__dirname, '../scripts/closed-trial-core-activation-report.sql'), 'utf8');
    assert.deepEqual((await database.query(core, parameters)).rows, [{
      mature_accounts: 6, first_effective_any_accounts: 4, six_turn_session_accounts: 1,
      relationship_two_turn_accounts: 2, core_interaction_accounts: 2
    }]);
    await database.exec(`UPDATE messages SET effective_chat_session_key = '00000000-0000-0000-0000-000000009100'
      WHERE message_id = '00000000-0000-0000-0000-000000009126'`);
    assert.equal((await database.query(core, parameters)).rows[0].core_interaction_accounts, 3);

    await database.exec(`
      CREATE TABLE message_feedback (account_id integer, type text, severity text, created_at timestamptz);
      INSERT INTO message_feedback VALUES
        (1, 'OOC', 'HIGH', '2026-11-18 00:00Z'),
        (1, 'OOC', 'HIGH', '2026-11-18 01:00Z'),
        (2, 'MEMORY_ERROR', 'LOW', '2026-11-18 01:00Z'),
        (3, 'PRAISE', 'LOW', '2026-11-18 01:00Z'),
        (3, 'OOC', 'LOW', '2026-11-20 00:00Z'),
        (4, 'OOC', 'LOW', '2026-11-19 17:59Z'),
        (99, 'OOC', 'LOW', '2026-11-18 01:00Z');
    `);
    const feedbackReport = readFileSync(join(__dirname, '../scripts/closed-trial-quality-feedback-report.sql'), 'utf8');
    const feedback = await database.query(feedbackReport, ['2026-11-18 00:00Z', '2026-11-20 00:00Z']);
    assert.deepEqual(feedback.rows, [
      { type: 'MEMORY_ERROR', severity: 'LOW', submissions: 1, reporting_accounts: 1 },
      { type: 'OOC', severity: 'HIGH', submissions: 2, reporting_accounts: 1 }
    ]);
    await insertTurn(11, 7, { responseAt: '2026-11-24 16:00:00Z', repeat: true });
    await insertTurn(11, 8, { responseAt: '2026-12-16 16:00:00Z' });
    await insertTurn(21, 6, { responseAt: '2026-11-24 15:59:59Z' });
    const returnReport = readFileSync(join(__dirname, '../scripts/closed-trial-text-return-report.sql'), 'utf8');
    const returnAt = asOf => database.query(returnReport, [parameters[0], parameters[1], asOf, parameters[3]]);
    const [immature] = (await returnAt('2026-11-25 15:59:59Z')).rows;
    assert.equal(immature.mature_day7_accounts, 0);
    const [mature] = (await returnAt('2026-12-23 16:00:00Z')).rows;
    assert.equal(mature.first_text_chat_accounts, 3);
    assert.equal(mature.mature_day7_accounts, 3);
    assert.equal(mature.day7_text_return_accounts, 1);
    assert.equal(mature.mature_days29_to35_accounts, 2);
    assert.equal(mature.days29_to35_text_return_accounts, 1);
    const [allMature] = (await returnAt('2026-12-24 16:00:00Z')).rows;
    assert.equal(allMature.mature_days29_to35_accounts, 3);
  } finally {
    await database.close();
  }
});
