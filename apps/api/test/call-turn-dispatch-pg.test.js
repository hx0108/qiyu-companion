'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { createCall, createTurn, transitionTurn } = require('../src/domain/call-session');
const { executeCallTurn } = require('../src/domain/call-turn-engine');
const { abandon } = require('../src/persistence/postgres-turn-dispatch');

const db = process.env.QIYU_PG_TEST_DATABASE_URL;

for (const mode of ['stream', 'revoked', 'hangup', 'upstream']) {
  test('T08 PG 首句前释放账户锁，刷新后核验并结算 ' + mode, { skip: !db }, async t => {
    const url = new URL(db);
    assert.equal(url.hostname, '127.0.0.1');
    assert.match(url.pathname, /^\/[a-zA-Z0-9_]+_test$/);
    assert.equal(url.search, '');
    const pool = new Pool({ connectionString: db, max: 3 });
    t.after(() => pool.end());
    const store = new PostgresStore({ pool });
    const accountId = randomUUID();
    const characterId = randomUUID();
    const conversationId = randomUUID();
    await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS')", [accountId]);
    await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)', [accountId]);
    await pool.query(`INSERT INTO required_notices(account_id,type,notice_version,state,displayed_at)
      VALUES($1,'AI_IDENTITY','pg-call-test','DISPLAYED',now())`, [accountId]);
    await pool.query("INSERT INTO characters(account_id,character_id,status) VALUES($1,$2,'ACTIVE')", [accountId,characterId]);
    await pool.query(`INSERT INTO conversations(account_id,character_id,conversation_id,retention_expires_at)
      VALUES($1,$2,$3,now()+interval '90 days')`, [accountId,characterId,conversationId]);
    const events = [];
    const checks = [];
    let providerSignal;
    let callId;
    let turnId;
    let asrCommit;
    let requests = 0;
    const deps = {
      audioRegistry: { consume: () => ({ audio: Buffer.alloc(32000), total_bytes: 32000, chunk_count: 1 }) },
      asrTranscriber: async () => ({ text: '合成语音测试。' }),
      mediaStore: { createPendingJob: async () => {}, updateJob: async () => {} },
      mediaEntitlementService: {
        entitlementBalances: () => [{ capability: 'TRANSCRIBE_ASR', available_quantity: 10 }],
        reserve: () => ({ entitlement_id: null }),
        commit: entry => { asrCommit = entry; }
      },
      textModerator: async () => ({ decision: 'PASS', policyVersion: 'pg-test' }),
      ownConversation: (s, id, conversation) => s.conversations.get(conversation),
      requireOpenConversation() {}, authorize() {}, estimateAudioSeconds: () => 1,
      normalizeUnpromptedSelfIntro: value => value, currentWorldState: () => null, publicWorldState: () => null,
      buildContextPack: async () => ({ character: { name: '小栖' } }),
      streamingReplyGenerator: {
        async generateStream(text, pack, push, signal) {
          providerSignal = signal;
          requests++;
          const peer = await pool.connect();
          try {
            await peer.query('BEGIN');
            await peer.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE NOWAIT', [accountId]);
            const { rows: [row] } = await peer.query(`SELECT t.state, s.asr_seconds_used
              FROM call_turns t JOIN call_sessions s ON s.call_id=t.call_session_id WHERE turn_id=$1`, [turnId]);
            checks.push(row);
            if (mode === 'revoked') await peer.query('UPDATE accounts SET revocation_epoch=revocation_epoch+1 WHERE account_id=$1', [accountId]);
            if (mode === 'hangup') {
              await peer.query("UPDATE call_turns SET state='FAILED',failure_code='CALL_ENDED',ended_at=now() WHERE turn_id=$1", [turnId]);
              await peer.query("UPDATE call_sessions SET state='ENDED',end_reason='USER_HANGUP',ended_at=now() WHERE call_id=$1", [callId]);
            }
            await peer.query('COMMIT');
          } catch (error) {
            await peer.query('ROLLBACK');
            throw error;
          } finally { peer.release(); }
          if (mode === 'upstream') throw Object.assign(new Error('合成故障'), { code: 'QWEN_TIMEOUT' });
          await push('本轮回答。');
          return { reply_text: '本轮回答。', provider: 'synthetic', ai_generated: true, usage: { input_tokens: 4 } };
        }
      }
    };
    const run = store.withAccountTransaction(accountId, async scoped => {
      const call = createCall(scoped, { accountId, conversationId, characterId });
      const turn = createTurn(scoped, call, { now: new Date() });
      callId = call.call_id;
      turnId = turn.turn_id;
      transitionTurn(scoped, turn, 'UPLOADING');
      transitionTurn(scoped, turn, 'FINALIZED');
      await executeCallTurn(deps, { store: scoped, account: scoped.account(accountId), call, turn,
        emit: event => events.push(event), signal: new AbortController().signal });
    }, { lockDailyUsage: true, shareGrantScope: { conversationId } });
    if (['revoked', 'hangup'].includes(mode)) {
      await assert.rejects(run, { code: 'MEMORY_CONTEXT_CHANGED' });
      assert.equal(providerSignal?.aborted, true);
    } else await run;
    assert.equal(requests, 1);
    assert.equal(asrCommit?.quantity, 1);
    assert.deepEqual(checks, [{ state: 'THINKING', asr_seconds_used: 1 }]);
    const success = mode === 'stream';
    assert.equal(events.filter(e => e === 'call.turn.text').length, Number(success));
    assert.equal(events.filter(e => e === 'call.turn.completed').length, Number(success));
    assert.equal(events.filter(e => e === 'call.turn.failed').length, Number(mode === 'upstream'));
    const { rows: [ticket], rowCount } = await pool.query('SELECT operation_hash,state FROM memory_turn_dispatches WHERE account_id=$1', [accountId]);
    assert.equal(rowCount, 1);
    assert.equal(ticket.state, success ? 'SETTLED' : 'UNKNOWN');
    // Replay of the same compensation cannot consume another turn's quota.
    await assert.rejects(abandon(pool, { id: accountId, operationHash: ticket.operation_hash }), { code: 'MEMORY_TURN_RECONCILIATION_REQUIRED' });
    const { rows: [usage] } = await pool.query('SELECT chat_rounds,reserved_input_tokens,billed_input_tokens FROM daily_chat_usage WHERE account_id=$1', [accountId]);
    assert.equal(Number(usage.chat_rounds), Number(success));
    assert.equal(Number(usage.reserved_input_tokens), 0);
    assert.equal(Number(usage.billed_input_tokens), success ? 4 : 0);
    const { rows: [result] } = await pool.query(`SELECT t.state,t.failure_code,s.asr_seconds_used
      FROM call_turns t JOIN call_sessions s ON s.call_id=t.call_session_id WHERE turn_id=$1`, [turnId]);
    assert.equal(result.state, success ? 'COMPLETED' : 'FAILED');
    assert.equal(result.failure_code, { stream: null, revoked: 'MEMORY_CONTEXT_CHANGED', hangup: 'CALL_ENDED', upstream: 'QWEN_TIMEOUT' }[mode]);
    assert.equal(result.asr_seconds_used, 1);
    const { rows } = await pool.query('SELECT actor FROM messages WHERE call_session_id=$1 ORDER BY actor', [callId]);
    assert.deepEqual(rows.map(r => r.actor), success ? ['ASSISTANT', 'USER'] : ['USER']);
  });
}
