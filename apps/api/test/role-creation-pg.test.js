'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startEmailDatabase } = require('./helpers/email-database');
const { PostgresStore } = require('../src/persistence/postgres-store');

const future = (ms = 600_000) => new Date(Date.now() + ms).toISOString();
const creation = { roleCreationScope: true };

function stageFormal(store, accountId, { characterId, conversationId, draftId }, { duplicate = false } = {}) {
  store.characters.set(characterId, {
    account_id: accountId, character_id: characterId, name: '完整角色', version: 1,
    active_persona_version: 1, status: 'ACTIVE', persona: { gender: 'unspecified' }
  });
  store.conversations.set(conversationId, {
    account_id: accountId, conversation_id: conversationId, character_id: characterId, status: 'OPEN'
  });
  const keys = { account_id: accountId, character_id: characterId, conversation_id: conversationId };
  const state = store.roleCreation;
  state.presentations.set(characterId, { id: characterId, account_id: accountId, character_id: characterId, ext_rev: 1 });
  state.commits.set(draftId, { ...keys, id: draftId, draft_id: draftId, mode: 'carry', commit_id: randomUUID() });
  for (let i = 0; i < 3; i++) {
    const id = randomUUID();
    state.intro.set(id, {
      ...keys, id, position: duplicate ? 0 : i, source_kind: i ? 'CARRIED' : 'OPENING',
      occurred_at: future(-2000), expires_at: future(89 * 86400_000), text: '合成前缀' + i,
      speaker: i === 1 ? 'user' : 'assistant'
    });
  }
}

test('role creation SQL, request isolation, transaction boundaries and erasure', {
  skip: !process.env.QIYU_ANALYTICS_PGLITE_MODULE && '需要本地隔离 PGlite 运行时',
  timeout: 150_000
}, async t => {
  const pool = await startEmailDatabase(t);
  const store = new PostgresStore({ pool });
  const alice = store.resolveAccountId('acct_dev_alice');
  const bob = store.resolveAccountId('acct_dev_bob');
  const access = (accountId, mode, run) => store.withAccountTransaction(accountId, run, { roleCreationScope: mode });
  const draftId = randomUUID();
  const draft = { id: draftId, account_id: alice, rev: 1, status: 'EDITING', fields: { name: '合成角色' }, expires_at: future() };
  const target = { characterId: randomUUID(), conversationId: randomUUID(), draftId };
  const { characterId, conversationId } = target;
  await store.withAccountTransaction(alice, s => assert.equal(s.roleCreation, undefined));
  await access(alice, true, s => {
    assert.ok(s.roleCreation?.drafts instanceof Map, 'enabled transaction must own a scoped V3 Map');
    s.roleCreation.drafts.set(draftId, draft);
  });
  const { sweepRoleCreation, exportRoleCreation, reserveRoleCall, releaseRoleCall } = require('../src/persistence/postgres-role-creation');

  await t.test('transactions preserve the original draft, track in-place updates and isolate the second account', async () => {
    await access(alice, true, s => {
      assert.deepEqual(s.roleCreation.drafts.get(draftId), draft);
      s.roleCreation.drafts.get(draftId).rev++;
    });
    await access(alice, true, s => assert.equal(s.roleCreation.drafts.get(draftId).rev, 2));
    await access(bob, true, async s => {
      assert.equal(s.roleCreation.drafts.size, 0);
      assert.equal((await s.client.query('SELECT * FROM role_drafts WHERE account_id=$1', [alice])).rowCount, 0);
    });
    await assert.rejects(access(bob, true, s => s.roleCreation.drafts.set(draftId, draft)), { code: 'ROLE_SCOPE_MISMATCH' });
    await assert.rejects(access(bob, true, s => s.client.query(
      'INSERT INTO role_drafts(account_id,id,payload,expires_at) VALUES ($1,$2,$3,$4)', [alice, draftId, draft, draft.expires_at]
    )), { code: '42501' });
    await assert.rejects(access(bob, true, s => s.client.query('SELECT app.sweep_role_creation(100)')), { code: '42501' });
  });

  await t.test('only one open rehearsal per draft and one complete pair per sequence survive a restart', async () => {
    const id = randomUUID(), turnId = randomUUID();
    const trial = { id, account_id: alice, draft_id: draftId, state: 'OPEN', version: 1, expires_at: future() };
    const turn = { id: turnId, account_id: alice, rehearsal_id: id, seq: 1, user_text: '合成输入', assistant_text: '合成回应' };
    await access(alice, true, s => {
      s.roleCreation.rehearsals.set(id, trial);
      s.roleCreation.turns.set(turnId, turn);
    });
    await assert.rejects(access(alice, true, s => s.roleCreation.rehearsals.set('extra', { ...trial, id: 'extra' })), { code: '23505' });
    await assert.rejects(access(alice, true, s => s.roleCreation.turns.set('repeat', { ...turn, id: 'repeat' })), { code: '23505' });
    await access(alice, true, s => {
      assert.deepEqual(s.roleCreation.turns.get(turnId), turn);
      assert.equal(s.messages.size, 0);
      s.roleCreation.rehearsals.delete(id);
      s.roleCreation.turns.delete(turnId);
    });
    await access(alice, true, s => assert.equal(s.roleCreation.turns.size, 0));
  });

  await t.test('short sessions persist safety/usage/results without loading formal messages or previous character settings', async () => {
    await access(bob, { mode: 'session' }, s => {
      assert.equal(s.messages.size, 0);
      assert.ok(s.noticeFor(bob).notice_id);
      s.account(bob).safety_mode = 'R1_SUPPORT';
      s.roleCreation.operations.set('key', { id:'key',account_id:bob,op_id:'pending',phase:'UNKNOWN' });
      s.roleCreation.usage.set('day', { id:'day',account_id:bob,external_calls:1,expires_at:future() });
    });
    await access(bob, true, s => {
      assert.equal(s.account(bob).safety_mode, 'R1_SUPPORT');
      assert.equal(s.roleCreation.operations.get('key').phase, 'UNKNOWN');
      assert.equal(s.roleCreation.usage.get('day').external_calls, 1);
      s.account(bob).safety_mode = 'R0_NORMAL';
    });
  });
  await t.test('catalog and operation polling never return unrelated role content', async () => {
    const catalog = { mode:'session', read:'role-catalog' };
    const receipt = { mode:'session', read:'role-operations', operationId:'pending' };
    await access(alice, catalog, s => assert.equal(s.roleCreation.drafts.size, 0));
    await access(bob, catalog, s => {
      assert.equal(s.roleCreation.usage.get('day').external_calls, 1);
      assert.equal(s.roleCreation.operations.size, 0);
    });
    await access(bob, receipt, s => {
      assert.equal(s.roleCreation.operations.get('key').phase, 'UNKNOWN');
      assert.equal(s.roleCreation.usage.size, 0);
    });
    await access(bob, { ...receipt,operationId:'other' }, s => assert.equal(s.roleCreation.operations.size, 0));
    await access(bob, { ...receipt,operationId:'lookup' }, s => assert.equal(s.roleCreation.operations.size, 1));
  });

  await t.test('a global call gate rolls back atomically and does not reset when a second account or channel calls', async () => {
    const reserve = (s, hourlyLimit=3, dailyLimit=3, kind='generation') =>
      reserveRoleCall(s.client, { hourlyLimit, dailyLimit, kind });
    const denied = { status:429, code:'CREATION_BUDGET_REACHED' };
    await assert.rejects(access(alice,true,s=>reserve(s,0,3)), denied);
    await assert.rejects(access(alice,true,async s=>{ await reserve(s); throw new Error('injected abort'); }), /injected abort/);
    await access(alice,true,s=>reserve(s));
    await assert.rejects(access(bob,true,s=>reserve(s,1,3,'review')), denied);
    await access(bob,true,s=>reserve(s,3,3,'review'));
    await assert.rejects(access(bob,true,s=>reserve(s,3,2,'review')), denied);
    await assert.rejects(access(bob,true,s=>s.client.query('SELECT * FROM role_global_calls')), {code:'42501'});
  });

  await t.test('production budgets enforce independent model and moderation costs, rates and slots across accounts', async () => {
    const denied = { status:429, code:'CREATION_BUDGET_REACHED' };
    const limits={hourlyLimit:20,dailyLimit:30,maxConcurrent:1,
      hourlyBudgetMicros:100,dailyBudgetMicros:150,costMicros:40};
    const reserve=(aid,kind,changes={}) => access(aid,true,s=>reserveRoleCall(s.client,{
      production:true,kind,hourlyLimit:80,dailyLimit:160,
      callLimits:{model:{...limits,...changes},moderation:{...limits,costMicros:1}}
    }));
    const release=(aid,token)=>access(aid,true,s=>releaseRoleCall(s.client,token));
    await assert.rejects(access(alice,true,s=>reserveRoleCall(s.client,{
      production:true,kind:'model',hourlyLimit:80,dailyLimit:160
    })),denied);
    for (const property of Object.keys(limits)) await assert.rejects(reserve(alice,'model',{[property]:0}),denied);
    await assert.rejects(reserve(alice,'unknown'),denied);
    const first=await reserve(alice,'model');
    assert.match(first,/^[a-f0-9-]{36}$/);
    await assert.rejects(reserve(bob,'model'),denied);
    const moderation=await reserve(bob,'moderation');
    assert.equal(await release(bob,first),false);
    await assert.rejects(reserve(bob,'model'),denied);
    assert.equal(await release(alice,first),true);
    assert.equal(await release(alice,first),false);
    assert.equal(await release(bob,moderation),true);
    for (const change of [{hourlyLimit:1},{dailyLimit:1},{hourlyBudgetMicros:79},{dailyBudgetMicros:79}]) {
      await assert.rejects(reserve(bob,'model',change),denied);
    }
    assert.equal(await release(bob,await reserve(bob,'model',{hourlyBudgetMicros:80})),true);
    await assert.rejects(reserve(alice,'model'),denied);
    assert.equal(await release(alice,await reserve(alice,'moderation')),true);
    await assert.rejects(access(bob,true,s=>s.client.query('SELECT * FROM role_call_leases')),{code:'42501'});
    await assert.rejects(access(bob,true,s=>s.client.query('SELECT * FROM role_channel_usage')),{code:'42501'});
  });

  await t.test('UNKNOWN keeps a previous Shanghai day and its reserved usage past retention until settlement',async()=>{
    const day='2021-12-31',operationId=randomUUID();
    const {reconcile}=require('../src/role-creation/operations');
    const onlyReview={moderation:{hourlyLimit:20,dailyLimit:30,maxConcurrent:1,
      hourlyBudgetMicros:100,dailyBudgetMicros:150,costMicros:1}};
    const reserve=(s,kind)=>reserveRoleCall(s.client,{
      production:true,hourlyLimit:80,dailyLimit:160,kind,callLimits:onlyReview
    });
    await assert.rejects(access(alice,true,s=>reserve(s,'model')),{code:'CREATION_BUDGET_REACHED'});
    await access(alice,true,async s=>{
      s.roleCreation.usage.set(day,{id:day,account_id:alice,calls_reserved:1,expires_at:future(-86400_000)});
      s.roleCreation.operations.set('hold',{id:'hold',op_id:operationId,account_id:alice,phase:'UNKNOWN',usage_date:day,
        attempted:1,max_calls:2,call_reservation:await reserve(s,'moderation')});
    });
    assert.equal(await sweepRoleCreation(pool),0);
    await assert.rejects(access(bob,true,s=>reserve(s,'moderation')),{code:'CREATION_BUDGET_REACHED'});
    await access(alice,{mode:'session'},async s=>{
      const pending=s.roleCreation.usage.get(day);
      assert.equal(pending.calls_reserved,1);
      assert.ok(!pending.expires_at);
      const receipt=await reconcile({store:s,aid:alice,state:s.roleCreation,now:Date.now()},
        {operationId,reviewer:randomUUID(),ticket:randomUUID(),decision:'CHARGED'});
      assert.equal(receipt.phase,'FAILED');
      assert.equal(pending.calls_reserved,0);
    });
    assert.equal(await sweepRoleCreation(pool),1);
    await access(alice,true,s=>assert.equal(s.roleCreation.usage.has(day),false));
    await access(bob,true,async s=>assert.equal(await releaseRoleCall(s.client,await reserve(s,'moderation')),true));
  });

  await t.test('non-GET creation sessions can detect quarantined OC reuse, without returning the text on reads',async()=>{
    const id=randomUUID();
    await pool.query(`INSERT INTO oc_imports(import_id,account_id,source_bytes,declaration_version,state,proposed_persona,retention_expires_at)
      VALUES ($1,$2,convert_to('合成隔离资料','UTF8'),'test','QUARANTINED','{"name":"合成角色"}',$3)`,[id,alice,future()]);
    await access(alice,{mode:'session'},s=>{
      assert.equal(s.ocImports.get(id).source_text,'合成隔离资料');
      assert.equal(s.ocImports.get(id).proposed_persona,null);
    });
    await access(alice,{mode:'session',read:'role-imports'},s=>assert.ok(!s.ocImports.get(id).source_text));
    await access(alice,{mode:'session',read:'role-catalog'},s=>assert.equal(s.ocImports.size,0));
    await access(bob,{mode:'session'},s=>assert.equal(s.ocImports.size,0));
  });

  await t.test('late duplicate prefix rolls back the new character, conversation and receipt together', async () => {
    await assert.rejects(store.withAccountTransaction(alice, s => stageFormal(s, alice, target, { duplicate: true }), creation), { code: '23505' });
    await access(alice, true, s => {
      assert.equal(s.characters.has(characterId), false);
      assert.equal(s.conversations.has(conversationId), false);
      assert.equal(s.roleCreation.commits.has(draftId), false);
      stageFormal(s, alice, target);
      s.roleCreation.drafts.delete(draftId);
    });
  });

  await t.test('read projections omit unrelated drafts and conversations and export only authorized prefix rows', async () => {
    await access(alice, { mode: 'home' }, s => {
      assert.equal(s.roleCreation.presentations.size, 1);
      assert.equal(s.roleCreation.intro.size, 0);
      assert.equal(s.roleCreation.commits.size, 0);
    });
    // A stream URL cannot select the entire account before token validation.
    await access(alice, { mode: 'chat' }, s => {
      assert.equal(s.roleCreation.presentations.size, 0);
      assert.equal(s.roleCreation.intro.size, 0);
      assert.equal(s.roleCreation.commits.size, 0);
    });
    await access(alice, { mode: 'chat', conversationId }, s => {
      assert.equal(s.roleCreation.intro.size, 3);
      assert.equal(s.roleCreation.commits.size, 1);
      assert.equal(s.messages.size, 0);
      assert.equal(exportRoleCreation(s.roleCreation, alice).intro.length, 3);
      assert.equal(exportRoleCreation(s.roleCreation, bob).intro.length, 0);
    });
    await access(alice, { mode: 'chat', conversationId: randomUUID() }, s => assert.equal(s.roleCreation.intro.size, 0));
    await access(bob, { mode: 'chat', conversationId }, s => assert.equal(s.roleCreation.intro.size, 0));
    await access(alice, { mode: 'session' }, s => {
      assert.equal(s.characters.get(characterId).status, 'ACTIVE');
      assert.equal(s.characters.get(characterId).name, undefined);
      assert.equal(s.conversations.size, 0);
      assert.equal(s.roleCreation.intro.size, 0);
    });
  });

  await t.test('a delivery in flight blocks edits for its character and refuses stale outputs when preferences change', async () => {
    const { reserveDailyChatUsage } = require('../src/domain/daily-chat-usage');
    await pool.query("UPDATE accounts SET age_status='AGE_PASS' WHERE account_id=$1",[alice]);
    await pool.query("UPDATE required_notices SET displayed_at=now(),state='DISPLAYED' WHERE account_id=$1",[alice]);
    let checked = false;
    await assert.rejects(store.withAccountTransaction(alice, async s => {
      s.turnIdentity = { key:'a'.repeat(64), hash:'b'.repeat(64) };
      const reservation = reserveDailyChatUsage(s, {accountId:alice});
      await s.runMemoryProvider({conversationId, reservation}, async () => {
        await access(alice,true,probe => {
          assert.deepEqual([...probe.roleInFlightCharacters],[characterId]);
          checked = true;
        });
        const {rows:[ticket]} = await pool.query("SELECT character_id FROM memory_turn_dispatches WHERE account_id=$1 AND state='DISPATCHED'", [alice]);
        assert.equal(ticket.character_id, characterId);
        await pool.query('INSERT INTO user_preferences(account_id,character_id) VALUES ($1,$2)',[alice,characterId]);
        return 'obsolete reply';
      });
    }, {lockDailyUsage:true,roleCreationScope:{mode:'chat',conversationId}}), {code:'MEMORY_CONTEXT_CHANGED'});
    assert.equal(checked,true);
    await access(alice,true,s=>assert.equal(s.roleInFlightCharacters.size,0));
    const {rows:[turn]}=await pool.query('SELECT state FROM memory_turn_dispatches WHERE account_id=$1',[alice]);
    assert.equal(turn.state,'UNKNOWN');
  });

  await t.test('profile, intro and legacy preference updates advance the existing memory barrier', async () => {
    const revision = async () => Number((await pool.query('SELECT revision FROM memory_context_versions WHERE account_id=$1',[alice])).rows[0]?.revision||0);
    const changed = async (sql,params=[alice])=>{
      const before=await revision();
      await pool.query(sql,params);
      assert.ok((await revision())>before);
    };
    await changed("UPDATE character_presentation SET payload=payload||'{\"ext_rev\":2}'::jsonb WHERE account_id=$1");
    await changed("UPDATE conversation_intro_items SET payload=payload||'{\"context_disabled\":true}'::jsonb WHERE account_id=$1");
    await changed('UPDATE user_preferences SET version=version+1 WHERE account_id=$1');
  });

  await t.test('disabling text invalidates rehearsals and pending suggestions without erasing saved history', async () => {
    const id = randomUUID();
    await access(alice, true, async s => {
      await s.client.query("INSERT INTO companion_feature_access(account_id,feature,notice_version,enabled) VALUES ($1,'text','bailian-tencent-v1',true)", [alice]);
      s.roleCreation.drafts.set('d2',{...draft,id:'d2'});
      s.roleCreation.rehearsals.set(id,{id,account_id:alice,draft_id:'d2',state:'OPEN',expires_at:future()});
      s.roleCreation.turns.set('one',{id:'one',account_id:alice,rehearsal_id:id,seq:1,user_text:'synthetic',assistant_text:'synthetic'});
      s.roleCreation.proposals.set('candidate',{id:'candidate',account_id:alice,target_ref:'d2',expires_at:future()});
    });
    await pool.query("UPDATE companion_feature_access SET enabled=false WHERE account_id=$1 AND feature='text'", [alice]);
    for (const table of ['role_rehearsals','role_rehearsal_turns','role_proposals']) {
      assert.equal((await pool.query('SELECT id FROM '+table+' WHERE account_id=$1', [alice])).rowCount,0);
    }
    await access(alice,true,s=>assert.equal(s.roleCreation.intro.size,3));
  });

  await t.test('event intake is allowlisted, opt-in only, deduplicated, and removed when permission is turned off', async () => {
    const {record} = require('../src/role-creation/events');
    const insert = () => access(alice,{mode:'session'},s=>record(s,alice,'creation_view','visible',{origin:'official'}));
    assert.equal(await insert(),false);
    await pool.query('UPDATE accounts SET trial_behavior_enabled=true WHERE account_id=$1',[alice]);
    assert.equal(await insert(),false,'legacy opt-in cannot cover new analytics');
    await pool.query("INSERT INTO role_creation_consent(account_id,id,payload) VALUES ($1,'analytics',$2)",[alice,
      {account_id:alice,id:'analytics',version:'role-analytics-v1',enabled:true}]);
    assert.equal(await insert(),true);
    assert.equal(await insert(),false);
    const id='a'.repeat(64);
    await assert.rejects(access(alice,true,s=>s.client.query(
      'INSERT INTO role_creation_events(account_id,id,payload,expires_at) VALUES ($1,$2,$3,$4)',
      [alice,id,{account_id:alice,id,event:'creation_view',version:1,occurred_at:future(-10),text:'不得进入分析'},future()]
    )),{code:'23514'});
    await pool.query('UPDATE accounts SET trial_behavior_enabled=false WHERE account_id=$1',[alice]);
    assert.equal((await pool.query('SELECT id FROM role_creation_events WHERE account_id=$1',[alice])).rowCount,0);
  });

  await t.test('an isolated execute-only worker erases expired parents and children without reading their contents', async () => {
    const id = randomUUID();
    const expired = { ...draft, id, expires_at: future(-2000) };
    await pool.query('INSERT INTO role_drafts(account_id,id,payload,expires_at) VALUES ($1,$2,$3,$4)', [alice, id, expired, expired.expires_at]);
    await pool.query('INSERT INTO role_rehearsals(account_id,id,payload,expires_at) VALUES ($1,$2,$3,$4)',
      [alice,'child',{id:'child',account_id:alice,draft_id:id,state:'OPEN'},expired.expires_at]);
    await pool.query('INSERT INTO role_rehearsal_turns(account_id,id,payload,expires_at) VALUES ($1,$2,$3,$4)',
      [alice,'pair',{id:'pair',account_id:alice,rehearsal_id:'child',seq:1},expired.expires_at]);
    const worker = await pool.connect();
    try {
      await worker.query('CREATE ROLE isolated_role_cleanup NOLOGIN NOINHERIT; GRANT USAGE ON SCHEMA app TO isolated_role_cleanup; '+
        'GRANT EXECUTE ON FUNCTION app.sweep_role_creation(integer) TO isolated_role_cleanup; SET ROLE isolated_role_cleanup');
      await assert.rejects(worker.query('SELECT payload FROM role_rehearsal_turns'),{code:'42501'});
      await assert.rejects(sweepRoleCreation(worker,0),{code:'22023'});
      assert.equal(await sweepRoleCreation(worker), 1);
    } finally {
      await worker.query('RESET ROLE');
      worker.release();
    }
    assert.equal((await pool.query('SELECT id FROM role_drafts WHERE id=$1', [id])).rowCount, 0);
    assert.equal((await pool.query("SELECT id FROM role_rehearsal_turns WHERE id='pair'")).rowCount,0);
    assert.equal(await sweepRoleCreation(pool), 0);
  });

  await t.test('legacy shorter retention never lengthens a prefix, conversation and account deletion erase without enabling the new UI', async () => {
    await pool.query("UPDATE accounts SET retention_policy_id='RETENTION_90D' WHERE account_id=$1", [alice]);
    await store.withAccountTransaction(alice, s => { s.account(alice).raw_interaction_retention_days = 30; });
    await store.withAccountTransaction(alice, s => { s.account(alice).raw_interaction_retention_days = 90; });
    const { rows } = await pool.query('SELECT expires_at FROM conversation_intro_items WHERE account_id=$1', [alice]);
    assert.equal(rows.length, 3);
    assert.ok(rows.every(r => Date.parse(r.expires_at) <= Date.now() + 30 * 86400_000));
    await store.withAccountTransaction(alice, s => {
      Object.assign(s.conversations.get(conversationId), { status: 'DELETED', deleted_at: future(-100) });
    });
    assert.equal((await pool.query('SELECT * FROM conversation_intro_items WHERE account_id=$1', [alice])).rowCount, 0);
    await access(alice, true, s => s.roleCreation.drafts.set('temp', { ...draft, id: 'temp' }));
    await store.withAccountTransaction(alice, s => { s.account(alice).account_status = 'CLOSING'; });
    for (const table of ['role_drafts', 'character_presentation', 'role_commits']) {
      assert.equal((await pool.query('SELECT * FROM ' + table + ' WHERE account_id=$1', [alice])).rowCount, 0);
    }
  });
});
