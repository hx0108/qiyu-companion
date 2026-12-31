'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PostgresStore, PostgresRequestStore } = require('../src/persistence/postgres-store');

const chat = { mode:'chat', conversationId:'conversation' };
const turn = { lockDailyUsage:true, shareGrantScope:{ conversationId:'conversation' } };

// Leave repository setup, transaction boundaries and dispatch fences in place.
// Only replace the large data snapshot and the transport to the database.
function fixture(t) {
  const accountId = randomUUID(), transactions = [];
  const db = new PostgresStore({ pool:{ async connect() {
    const calls = [];
    transactions.push(calls);
    return {
      async query(sql, values) {
        calls.push({sql, values});
        return { rowCount:1, rows:sql.includes('app.bind_role_dispatch') ? [{attached:true}] : [] };
      },
      release() { calls.push({sql:'release'}); }
    };
  }}});
  t.mock.method(PostgresRequestStore,'load',async () => ({
    accountId, account:() => ({ revocation_epoch:0, realtime_context_version:0 }),
    conversations:new Map([['conversation',{character_id:'role'}]]),
    characters:new Map([['role',{version:1}]]),
    assets:new Map(), entitlementLedgers:new Map(), subscriptions:new Map(), mediaJobs:new Map(),
    turnIdentity:{key:'operation',hash:'hash'}, next(){ assert.fail('unexpected write'); }, async flush() {}
  }));
  return {accountId, db, transactions};
}

for (const stream of [false,true]) {
  test(`role ${stream?'stream':'sync'} uses two setup trips per transaction, with a fresh account binding and both dispatch checks`, async t => {
    const {accountId,db,transactions} = fixture(t);
    let calls = 0;
    const send = store => store.runMemoryProvider({
      reservation:{account_id:accountId,usage_date:'2026-12-25',reservation_tokens:8},
      conversationId:'conversation',sourceId:stream?'source':null
    },async () => {
      assert.equal(transactions.at(-1).at(-1).sql,'release');
      calls++;
    });
    const accept = f => db.withAccountTransaction(accountId,f,{ ...turn,roleCreationScope:chat });
    if (stream) {
      await accept(() => {});
      const deferred = await db.withAccountTransaction(accountId,s=>s.runDeferredAccountTransaction,
        {roleCreationScope:{mode:'chat'},shareGrantScope:turn.shareGrantScope});
      await deferred(send,turn);
    } else await accept(send);
    assert.equal(calls,1);
    assert.equal(transactions.length,stream ? 5 : 3);
    const queries = transactions.flat().map(q=>q.sql);
    assert.equal(queries.filter(q=>q.includes('JOIN account_interaction_controls ctl')).length,2);
    assert.equal(queries.filter(q=>q.includes('app.bind_role_dispatch')).length,1);
    const setup = transactions.map(q=>q.findIndex(x=>x.sql.includes("set_config('app.account_id'"))+1);
    assert.deepEqual(setup,transactions.map(()=>2));
    for (const txn of transactions) {
      assert.equal(txn[0].sql,'BEGIN; SET LOCAL ROLE qiyu_app');
      assert.equal(txn[0].values,undefined);
      assert.equal(txn[1].values[0],accountId);
      assert.deepEqual(txn.slice(-2).map(q=>q.sql),['COMMIT','release']);
    }
  });
}

test('chat setup failure rolls back and releases without account work',async () => {
  const seen = [];
  const db = new PostgresStore({pool:{async connect(){return {
    async query(sql){ seen.push(sql); if(sql.includes('SET LOCAL ROLE')) throw Error('role denied'); },
    release(){ seen.push('release'); }
  };}}});
  await assert.rejects(db.withAccountTransaction(randomUUID(),()=>assert.fail('unscoped'),{...turn,roleCreationScope:chat}),/role denied/);
  assert.deepEqual(seen.slice(-2),['ROLLBACK','release']);
  assert.ok(seen.every(s=>!s.includes('FROM accounts')));
});
