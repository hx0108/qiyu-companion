'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { startNativeEmailDatabase } = require('./helpers/native-email-database');
const { join, resolve } = require('node:path');
const source = process.env.QIYU_EMAIL_TEST_API_SRC || resolve(__dirname, '../src');
const { createProductionEmailAuth } = require(join(source, 'production/email-auth-server'));
const { PostgresTrialInviteAuthRepository } = require('../src/persistence/postgres-trial-invite-auth-repository');
const { credentialHash, hashInitialSecret } = require('../src/domain/trial-invite-auth');

function fixtureBusinessEnvironment() {
  function capability(version) {
    return { version, region: 'ap-guangzhou', credentialRef: 'secret://fixture/test',
      deletion: { supported: true, receiptRequired: true, deleteSlaHours: 24 },
      dataPolicy: { approvalState: 'APPROVED', policyVersion: 'fixture', dpaVersion: 'fixture',
        effectiveAt: '2026-01-01T00:00:00Z', trainingUse: false, crossBorder: false, deleteSlaHours: 24 } };
  }
  const config = { featureFlags: { LLM_CHAT: true, TEXT_MODERATION: true },
    providerBindings: { LLM: 'deepseek', TEXT_MODERATION: 'tencent' },
    providers: [{ id: 'deepseek', capabilities: { LLM: capability('deepseek-flash') } },
      { id: 'qwen', capabilities: { LLM: capability('qwen3.8-flash') } },
      { id: 'tencent', capabilities: { TEXT_MODERATION: capability('TextModeration/2020-12-29') } }] };
  config.providers[0].capabilities.LLM.dataPolicy.trainingUse = true;
  return { NODE_ENV: 'production', QIYU_PROVIDER_CONFIG_JSON: JSON.stringify(config),
    QIYU_LLM_PROVIDER: 'qwen', QWEN_MODEL:'deepseek-flash', QWEN_BASE_URL: 'https://api.deepseek.com', QWEN_API_KEY: 'fixture', QIYU_BAILIAN_API_KEY:'bailian-fixture',
    QIYU_TEXT_MODERATION_PROVIDER: 'tencent', TENCENT_REGION: 'ap-guangzhou',
    TENCENT_TEXT_MODERATION_BIZ_TYPE: 'fixture', TENCENT_SECRET_ID: 'fixture', TENCENT_SECRET_KEY: 'fixture' };
}

test('production email HTTP isolates identity writes and validates new and migrated sessions', {
  skip: process.env.QIYU_EMAIL_NATIVE_PG_TEST !== '1' && 'requires isolated PostgreSQL 16 container', timeout: 180_000
}, async t => {
  const { admin, mailer, reader, businessPool } = await startNativeEmailDatabase(t);
  const inbox = new Map();
  const options = { pool: mailer, key: randomBytes(32).toString('hex'), delivery: async ({ email, code }) => inbox.set(email, code) };
  await assert.rejects(createProductionEmailAuth({ ...options, pool: admin }), /Restricted email database role/);
  const inviteCode = 'EMAIL-TRANSFER-TEST';
  await admin.query('INSERT INTO trial_invites (invite_code_hash,initial_secret_hash,label) VALUES ($1,$2,$3)',
    [credentialHash(inviteCode), await hashInitialSecret(randomBytes(32).toString('hex')), 'production-role-fixture']);
  const legacy = await new PostgresTrialInviteAuthRepository({ pool: admin }).createSession({ inviteCode });

  const identity = (await mailer.query('SELECT session_user, current_user')).rows[0];
  assert.deepEqual(identity, { session_user: 'fixture_mailer', current_user: 'fixture_mailer' });
  await assert.rejects(mailer.query('SELECT * FROM trial_invites LIMIT 0'), { code: '42501' });
  await assert.rejects(mailer.query('SELECT * FROM characters LIMIT 0'), { code: '42501' });
  const server = await createProductionEmailAuth(options);
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => server.close(done)));
  const base = 'http://127.0.0.1:' + server.address().port;
  async function request(path, fields, expected) {
    const response = await fetch(base + path, fields ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields)
    } : {});
    const body = await response.json();
    assert.equal(response.status, expected, path + ' ' + (body.error?.code || ''));
    return body;
  }
  const loginPath = '/api/v1/auth/email-sessions';
  async function challenge(email) {
    const result = await request('/api/v1/auth/email-challenges', { email }, 200);
    return { email, challenge_id: result.challenge_id, code: inbox.get(email) };
  }
  await request('/health', null, 200);
  await request('/api/v1/auth/trial-sessions', { invite_code: inviteCode }, 404);
  await request('/api/v1/auth/sms-challenges', { phone: 'invalid' }, 404);
  const accountLogin = await challenge('fresh@example.test');
  const fresh = await request(loginPath, accountLogin, 201);
  await request(loginPath, accountLogin, 401);
  const refresh = { refresh_token: fresh.tokens.refresh_token };
  const rotated = await request(loginPath + '/refresh', refresh, 200);
  await request(loginPath + '/refresh', refresh, 401);
  assert.equal(rotated.account.account_id, fresh.account.account_id);
  const extraDevice = await request(loginPath, await challenge('another-device@example.test'), 201);
  await admin.query("UPDATE email_login_challenges SET expires_at=now() WHERE email_key IN (SELECT email_key FROM email_login_identities WHERE account_id=$1)",[extraDevice.account.account_id]);
  const secondDevice = await request(loginPath, await challenge('another-device@example.test'), 201);
  await admin.query("UPDATE email_device_sessions SET expires_at=now()-interval '60 days' WHERE account_id=$1",[extraDevice.account.account_id]);
  const remembered = await request(loginPath+'/refresh',{refresh_token:extraDevice.tokens.refresh_token},200);
  await request(loginPath+'/logout',{refresh_token:remembered.tokens.refresh_token},200);
  await request(loginPath+'/refresh',{refresh_token:remembered.tokens.refresh_token},401);
  const returningDevice = await request(loginPath+'/refresh',{refresh_token:secondDevice.tokens.refresh_token},200);
  const migrated = await request(loginPath, {
    ...await challenge('legacy@example.test'), legacy_refresh_token: legacy.tokens.refresh_token
  }, 201);
  assert.equal(migrated.account.account_id, legacy.account_id);

  await assert.rejects(reader.query('SELECT * FROM email_login_sessions LIMIT 0'), { code: '42501' });
  await assert.rejects(reader.query('DELETE FROM email_login_challenges WHERE false'), { code: '42501' });
  async function resolveToken(token) {
    return (await reader.query('SELECT * FROM app.resolve_email_session($1)', [credentialHash(token)])).rows;
  }
  assert.deepEqual(await resolveToken(fresh.tokens.access_token), []);
  assert.deepEqual(await resolveToken(rotated.tokens.access_token), [{account_id: fresh.account.account_id, has_trial_access: false}]);
  assert.deepEqual(await resolveToken(migrated.tokens.access_token), [{account_id: legacy.account_id, has_trial_access: true}]);

  if (process.env.QIYU_EMAIL_TEST_API_SRC) {
    await t.test('companion feature choices persist per account, kind and notice version', async companion => {
      const { createApp } = require(join(source, 'app'));
      const { PostgresStore } = require(join(source, 'persistence/postgres-store'));
      const { createEmailSessionReader } = require(join(source, 'production/email-session-reader'));
      const app = createApp({store: new PostgresStore({pool:businessPool}), emailSessionReader:await createEmailSessionReader(reader),
        publicProfile:'email-companion', publicRequestPolicy:()=>true});
      await new Promise(done=>app.listen(0,'127.0.0.1',done));
      async function request(path, session, body) {
        const response = await fetch('http://127.0.0.1:'+app.address().port+'/api/v1'+path,{method:body?'POST':'GET',
          headers:{'Idempotency-Key':randomBytes(16).toString('hex'),authorization:'Bearer '+session.tokens.access_token,'content-type':'application/json'},body:JSON.stringify(body)});
        return {status:response.status, data:await response.json()};
      }
      const pref='/privacy/companion-features';
      const change=(feature,version,enabled)=>request(pref,rotated,{feature,version,enabled});
      const read=async(session=rotated)=>(await request(pref,session)).data;
      try {
        assert.equal((await request('/home-bootstrap',{tokens:{access_token:'invalid'}})).status,401);
        const before = (await request('/home-bootstrap',returningDevice)).data;
        assert.equal(before.character,undefined);
        for(const n of before.notices) await request('/required-notices/'+n.notice_id+'/displayed',returningDevice,{notice_version:n.notice_version});
        await request('/age/declarations',returningDevice,{date_of_birth:'1992-02-29'});
        const role=(await request('/characters',returningDevice,{name:'首页角色'})).data.character;
        await request('/conversations',returningDevice,{character_id:role.character_id});
        const start=performance.now();
        const combined=await request('/home-bootstrap',returningDevice);
        assert.equal(combined.status,200);
        assert.equal(combined.data.character.character_id,role.character_id);
        assert.equal(combined.data.conversation.character_id,role.character_id);
        assert.deepEqual(combined.data.messages,[]);
        assert.deepEqual(combined.data.characters,[{character_id:role.character_id,name:role.name}]);
        const selected=await request('/home-bootstrap?character_id='+role.character_id,returningDevice);
        assert.equal(selected.data.conversation.conversation_id,combined.data.conversation.conversation_id);
        assert.equal((await request('/home-bootstrap?character_id=unknown',returningDevice)).status,404);
        assert.deepEqual(combined.data.features,{text:false,voice:false});
        assert.equal((await request('/home-bootstrap',rotated)).data.character,undefined);
        console.log('Authenticated home snapshot including isolation check:',Math.round(performance.now()-start),'ms');
        assert.deepEqual(await read(),{text:false,voice:false});
        for (const endpoint of ['messages','realtime-calls']) {
          assert.equal((await request('/conversations/test/'+endpoint,rotated,{})).data.error.code,'FEATURE_NOT_ENABLED');
        }
        assert.equal((await change('voice','outdated',true)).status,400);
        assert.equal((await change('text','bailian-tencent-v1',true)).status,200);
        assert.deepEqual(await read(),{text:true,voice:false});
        assert.deepEqual(await read(migrated),{text:false,voice:false});
        assert.equal((await change('voice','volcengine-tencent-v1',true)).status,200);
        assert.equal((await change('text','bailian-tencent-v1',false)).status,200);
        assert.deepEqual(await read(),{text:false,voice:true});
        assert.equal((await request('/conversation-streams/test',rotated)).data.error.code,'FEATURE_NOT_ENABLED');
        await companion.test('email cohort can create three independent chats after the slot migration', async stage => {
          const {readdir,readFile} = require('node:fs/promises');
          const dir=resolve(__dirname,'../../../infra/postgres/migrations');
          for (const name of (await readdir(dir)).filter(name=>/^08[0-3]_/.test(name)).sort()) {
            await admin.query(await readFile(join(dir,name),'utf8'));
          }
          for (const name of ['QIYU_THREE_CHARACTERS','QIYU_THREE_CHARACTER_EMAIL_ROLLOUT']) {
            const previous=process.env[name];
            stage.after(()=>{if(previous===undefined) delete process.env[name]; else process.env[name]=previous;});
            process.env[name]='enabled';
          }
          const creates=await Promise.all(['二','三','四'].map(name=>request('/characters',returningDevice,{name})));
          assert.deepEqual(creates.map(r=>r.status).sort(),[201,201,409]);
          assert.equal(creates.find(r=>r.status===409).data.error.code,'CHARACTER_CAPACITY_REACHED');
          const roles=(await request('/home-bootstrap',returningDevice)).data;
          assert.equal(roles.character_management.available_slots,0);
          assert.equal(roles.characters.length,3);
          const reminder={type:'CONFIRMED_APPOINTMENT',title:'合成提醒'};
          const ambiguous=await request('/proactive-events',returningDevice,reminder);
          assert.equal(ambiguous.data.error.code,'CHARACTER_SCOPE_REQUIRED');
          const unknown=await request('/proactive-events',returningDevice,{...reminder,character_id:require('node:crypto').randomUUID()});
          assert.equal(unknown.status,404);
          for (const {character_id} of roles.characters.filter(r=>r.character_id!==role.character_id)) {
            const reminderResult=await request('/proactive-events',returningDevice,{...reminder,character_id});
            assert.equal(reminderResult.status,201);
            const saved=await admin.query('SELECT character_id FROM proactive_events WHERE event_id=$1',[reminderResult.data.event.event_id]);
            assert.equal(saved.rows[0].character_id,character_id);
            const created=await request('/conversations',returningDevice,{character_id});
            assert.equal(created.status,201);
            const snapshot=await request('/home-bootstrap?character_id='+character_id,returningDevice);
            assert.equal(snapshot.data.character.character_id,character_id);
            assert.equal(snapshot.data.conversation.character_id,character_id);
            assert.notEqual(snapshot.data.conversation.conversation_id,combined.data.conversation.conversation_id);
          }
          await stage.test('upgraded email account generates and saves a scoped journal; other accounts cannot read it', async journal => {
            for (const name of (await readdir(dir)).filter(name=>/^(08[4-9]|09\d|10\d|11[01])_/.test(name)).sort()) {
              await admin.query(await readFile(join(dir,name),'utf8'));
            }
            await journal.test('production voice charges share a ceiling across accounts and only the owner can settle a reservation', async () => {
              const { randomUUID } = require('node:crypto');
              const { createRoomVoiceBudget } = require('../src/persistence/postgres-room-voice-budget');
              const budget = createRoomVoiceBudget({NODE_ENV:'production'});
              await admin.query(await readFile(join(dir,'129_room_voice_budget_api.sql'),'utf8'));
              async function scoped(account, operation) {
                const client = await businessPool.connect();
                try {
                  await client.query('BEGIN');
                  await client.query('SET LOCAL ROLE qiyu_app');
                  await client.query("SELECT set_config('app.account_id',$1,true)", [account]);
                  await operation({client});
                  await client.query('COMMIT');
                } catch (error) {
                  await client.query('ROLLBACK');
                  throw error;
                } finally { client.release(); }
              }
              const accounts = [randomUUID(), randomUUID()];
              const requests = [randomUUID(), randomUUID()];
              const reserve = i => scoped(accounts[i], store => budget.reserve(store,{requestId:requests[i],kind:'ASR'}));
              await assert.rejects(reserve(0), /CONFIGURATION_REQUIRED/);
              await assert.rejects(scoped(accounts[0], store => store.client.query(
                'SELECT count(*) FROM public.room_voice_cost_reservations')), {code:'42501'});
              await assert.rejects(scoped(accounts[0], store => store.client.query(
                "INSERT INTO public.room_voice_budget_limits VALUES ('ASR',1)")), {code:'42501'});
              await admin.query("INSERT INTO public.room_voice_budget_limits SELECT unnest(ARRAY['ASR','TTS','LLM','REVIEW']),600");
              const results = await Promise.allSettled([reserve(0),reserve(1)]);
              const winner = results.findIndex(r => r.status==='fulfilled');
              assert.ok(winner>=0);
              const other = 1-winner;
              assert.match(results[other].reason.message,/BUDGET_EXCEEDED/);
              const settle = i => scoped(accounts[i], store => budget.settle(store,{requestId:requests[winner],notStarted:true}));
              await assert.rejects(settle(other), /SETTLEMENT_CONFLICT/);
              await settle(winner);
              await assert.rejects(settle(winner), /SETTLEMENT_CONFLICT/);
              await assert.rejects(reserve(other), /BUDGET_EXCEEDED/);
              const ledger = await admin.query('SELECT account_id,state,reserved_fen FROM public.room_voice_cost_reservations WHERE request_id=$1',[requests[winner]]);
              assert.deepEqual(ledger.rows,[{account_id:accounts[winner],state:'UNVERIFIED',reserved_fen:600}]);
            });
            const previous=process.env.QIYU_JOURNAL;
            process.env.QIYU_JOURNAL='enabled';
            journal.after(()=>{if(previous===undefined) delete process.env.QIYU_JOURNAL; else process.env.QIYU_JOURNAL=previous;});
            const {createEmailInteractionServer}=require('../src/production/email-interaction-server');
            const text='今天读了一本书。';
            const sourceMessage=await admin.query("INSERT INTO messages (conversation_id,actor,content_ciphertext,retention_expires_at) VALUES ($1,'USER',$2,now()+interval '1 day') RETURNING message_id",
              [combined.data.conversation.conversation_id,Buffer.from(text)]);
            const messageId=sourceMessage.rows[0].message_id;
            let suggestion="Pass";
            const roomPrompts=[];
            const providerCalls=[];
            const host=await createEmailInteractionServer({pool:businessPool,readerPool:reader,environment:{...fixtureBusinessEnvironment(),QIYU_ROOM_CALLS:'enabled'},
              fetchImpl:async(target,init)=>{
                const domain=new URL(target).host;
                providerCalls.push(domain);
                if (domain==='tms.tencentcloudapi.com') return Response.json({Response:{Suggestion:suggestion,RequestId:'fixture-request'}});
                assert.equal(domain,'dashscope.aliyuncs.com');
                const sent=JSON.parse(init.body);
                if(sent.stream) {
                  roomPrompts.push(sent.messages);
                  const frame=JSON.stringify({choices:[{delta:{content:'一起读书。'}}]});
                  return new Response('data: '+frame+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
                }
                return Response.json({choices:[{message:{content:JSON.stringify({paragraphs:[{kind:'FACT',text,source_keys:['MESSAGE:'+messageId]}]})}}],usage:{total_tokens:6}});
              }});
            await new Promise(done=>host.listen(0,'127.0.0.1',done));
            journal.after(()=>new Promise(done=>host.close(done)));
            const url='http://127.0.0.1:'+host.address().port+'/api/v1/journal-entries/catalog';
            assert.equal((await fetch(url)).status,401);
            const catalog=await fetch(url,{headers:{authorization:'Bearer '+returningDevice.tokens.access_token}});
            const data=await catalog.json();
            assert.equal(catalog.status,200,JSON.stringify(data.error));
            assert.equal(data.development,false);
            assert.equal(data.generation_enabled,true);
            assert.deepEqual(providerCalls,[]);
            const root=url.slice(0,-'/journal-entries/catalog'.length);
            const send=(suffix,body,method='POST',session=returningDevice)=>fetch(root+suffix,{
              method,headers:{authorization:'Bearer '+session.tokens.access_token,'Content-Type':'application/json','Idempotency-Key':randomBytes(16).toString('hex')},
              body:body===undefined?undefined:JSON.stringify(body)});
            const input={character_id:role.character_id,domain:'PRIVATE_REAL',source_ids:[{source_type:'MESSAGE',source_id:messageId}]};
            const denied=await send('/journal-entries',input);
            assert.equal(denied.status,403);
            await request(pref,returningDevice,{feature:'text',version:'bailian-tencent-v1',enabled:true});
            const accepted=await send('/journal-entries',input);
            const job=await accepted.json();
            assert.equal(accepted.status,202,JSON.stringify(job));
            await host.interactionRuntime.drain();
            const stored=await admin.query("SELECT entry_id FROM companion_journal_entries WHERE character_id=$1",[role.character_id]);
            assert.equal(stored.rowCount,1,JSON.stringify(providerCalls));
            assert.deepEqual(providerCalls,['dashscope.aliyuncs.com','tms.tencentcloudapi.com']);
            const path='/journal-entries/'+stored.rows[0].entry_id;
            assert.equal((await send(path,undefined,'GET',rotated)).status,404);
            const saved=await send(path,{expected_version:1,save:true},'PATCH');
            assert.equal(saved.status,200,await saved.text());
            await journal.test('email users can start each approved game and finish each approved story',async activityTest=>{
              const prev=process.env.QIYU_ACTIVITIES;
              process.env.QIYU_ACTIVITIES='enabled';
              activityTest.after(()=>{if(prev===undefined)delete process.env.QIYU_ACTIVITIES;else process.env.QIYU_ACTIVITIES=prev;});
              const catalog=await (await send('/activities/catalog',undefined,'GET')).json();
              assert.equal(catalog.development,false);
              assert.equal(catalog.catalog.length,6);
              assert.equal((await send('/activities',{type:'CHOICE',character_id:role.character_id,content_id:'choice-dev-v1'})).status,404);
              for(const item of catalog.catalog){
                const created=await send('/activities',{type:item.type,content_id:item.content_id,character_id:role.character_id});
                const data=await created.json();
                assert.equal(created.status,201,JSON.stringify(data));
                let activity=data.activity;
                const url='/activities/'+activity.activity_id;
                assert.equal((await send(url,undefined,'GET',rotated)).status,404);
                const act=async(action,payload={})=>{
                  const response=await send(url+'/actions',{expected_version:activity.version,client_action_id:randomBytes(12).toString('hex'),action,payload});
                  const next=await response.json();
                  assert.equal(response.status,200,JSON.stringify(next));
                  activity=next.activity;
                };
                if(item.type==='STORY'){
                  for(let step=0;step<20&&activity.state==='ACTIVE';step++)await act('CHOOSE',{choice_id:activity.node.choices[0].id});
                  assert.equal(activity.state,'COMPLETED');
                }else{
                  await act('START');assert.equal(activity.state,'ACTIVE');
                  await act('CANCEL');assert.equal(activity.state,'CANCELLED');
                }
              }
            });
            await journal.test('email room rejects blocked inputs before storage, then answers within its members',async roomTest=>{
              await admin.query(await readFile(join(dir,'130_room_voice_feature_access.sql'),'utf8'));
              const beforeRooms=process.env.QIYU_ROOMS;
              process.env.QIYU_ROOMS='enabled';
              await roomTest.test('room microphone consent is versioned, account-scoped and independent of private calls',async()=>{
                const preference = async session=>(await (await send('/rooms/catalog',undefined,'GET',session)).json()).voice_preference;
                const version='room-tencent-bailian-v1';
                assert.deepEqual(await preference(returningDevice),{version,enabled:false});
                const save=(v,enabled)=>send('/rooms/voice-preference',{version:v,enabled});
                assert.equal((await save('volcengine-tencent-v1',true)).status,400);
                const granted=await save(version,true);
                assert.equal(granted.status,200);
                assert.deepEqual(await granted.json(),{version,enabled:true});
                assert.deepEqual(await preference(returningDevice),{version,enabled:true});
                assert.deepEqual(await preference(rotated),{version,enabled:false});
                assert.equal((await save(version,false)).status,200);
                assert.deepEqual(await preference(returningDevice),{version,enabled:false});
              });
              roomTest.after(()=>{if(beforeRooms===undefined)delete process.env.QIYU_ROOMS;else process.env.QIYU_ROOMS=beforeRooms;});
              const memberIds=roles.characters.slice(0,2).map(c=>c.character_id);
              const created=await send('/rooms',{member_character_ids:memberIds});
              const roomData=await created.json();
              assert.equal(created.status,201,JSON.stringify(roomData));
              const roomPath='/rooms/'+roomData.room.room_id;
              assert.equal((await send(roomPath,undefined,'GET',rotated)).status,404);
              await roomTest.test('email room calls require the room grant and each member binding, and isolate control by account',async voiceTest=>{
                const beforeCalls=process.env.QIYU_ROOM_CALLS;
                process.env.QIYU_ROOM_CALLS='enabled';
                voiceTest.after(()=>{if(beforeCalls===undefined)delete process.env.QIYU_ROOM_CALLS;else process.env.QIYU_ROOM_CALLS=beforeCalls;});
                const createCall=()=>send(roomPath+'/calls',{});
                const grant=enabled=>send('/rooms/voice-preference',{version:'room-tencent-bailian-v1',enabled});
                const voiceCatalog=async()=>(await send('/rooms/catalog',undefined,'GET')).json();
                assert.equal((await voiceCatalog()).voice_enabled,true);
                assert.equal((await voiceCatalog()).voice_minutes_available,false);
                assert.equal((await (await createCall()).json()).error.code,'ROOM_VOICE_CONSENT_REQUIRED');
                assert.equal((await grant(true)).status,200);
                assert.equal((await (await createCall()).json()).error.code,'ROOM_VOICE_MINUTES_REQUIRED');
                await admin.query(await readFile(join(dir,'132_room_voice_acceptance_credit.sql'),'utf8'));
                await voiceTest.test('operator acceptance credit binds the pair and grants exactly 180 metered seconds once',async()=>{
                  const creditSql=await readFile(resolve(dir,'../../../deploy/email-pilot/grant-room-acceptance.sql'),'utf8');
                  const client=await admin.connect();
                  try {
                    await client.query('BEGIN');
                    for(const [i,id] of memberIds.entries()){
                      await client.query('UPDATE characters SET display_name=$1 WHERE character_id=$2',[['验收小禾','验收阿澈'][i],id]);
                    }
                    await client.query("SELECT set_config('qiyu_ops.qa_pair','wrong',true)");
                    await client.query('SAVEPOINT wrong_pair');
                    await assert.rejects(client.query(creditSql),e=>e.code==='P0002');
                    await client.query('ROLLBACK TO SAVEPOINT wrong_pair');
                    const digest=require('node:crypto').createHash('sha256').update([...memberIds].sort().join(',')).digest('hex');
                    await client.query("SELECT set_config('qiyu_ops.qa_pair',$1,true)",[digest]);
                    await client.query(creditSql);
                    await client.query(creditSql);
                    const rows=(await client.query(`SELECT capability,quantity FROM entitlement_ledgers
                      WHERE source_event_id LIKE 'room-voice-acceptance:%' ORDER BY capability`)).rows;
                    assert.deepEqual(rows,[{capability:'SYNTHESIZE_TTS',quantity:120},{capability:'TRANSCRIBE_ASR',quantity:60}]);
                  } finally {
                    await client.query('ROLLBACK');
                    client.release();
                  }
                });
                const subscription=(await admin.query(`INSERT INTO subscriptions(subscription_id,account_id,sku,channel,state,disclosure_version,period_start,period_end)
                  SELECT gen_random_uuid(),account_id,'synthetic','ALIPAY_H5','ACTIVE','test',now(),now()+interval '1 day' FROM characters WHERE character_id=$1
                  RETURNING subscription_id,account_id`,[memberIds[0]])).rows[0];
                const {PostgresStore}=require('../src/persistence/postgres-store');
                const {MediaEntitlementService}=require('../src/domain/media-entitlement-service');
                await new PostgresStore({pool:businessPool}).withAccountTransaction(subscription.account_id,s=>
                  new MediaEntitlementService({store:s}).grantSubscriptionCycle({subscription:s.subscriptions.get(subscription.subscription_id),
                    product:{image_quota:1,asr_minutes:3,tts_minutes:3},sourceEventId:subscription.subscription_id}),{lockMemory:true});
                assert.equal((await voiceCatalog()).voice_minutes_available,true);
                assert.equal((await (await createCall()).json()).error.code,'ROOM_VOICE_NOT_AUTHORIZED');
                for(const [index,id] of memberIds.entries()){
                  await admin.query(`INSERT INTO character_voice_bindings(account_id,character_id,voice_id,authorization_version,authorization_record_id,rights_review_id,state)
                    SELECT account_id,character_id,$2,1,'fixture-entitlement','fixture-review','APPROVED' FROM characters WHERE character_id=$1`,[id,String(402000+index)]);
                }
                const made=await createCall();
                const data=await made.json();
                assert.equal(made.status,201,JSON.stringify(data));
                const callPath='/room-calls/'+data.call.call_id;
                assert.deepEqual(data.call.members.map(member=>member.voice_id).sort(),['402000','402001']);
                assert.equal((await send(callPath,undefined,'GET',rotated)).status,404);
                const wrongAccountEnd=await send(callPath+'/end',{},'POST',rotated);
                assert.equal(wrongAccountEnd.status,404,await wrongAccountEnd.text());
                assert.equal((await grant(false)).status,200);
                assert.equal((await (await send(callPath+'/resume',{expected_epoch:data.call.epoch})).json()).error.code,'ROOM_VOICE_CONSENT_REQUIRED');
                assert.equal((await send(callPath+'/end',{})).status,200);
              });
              suggestion='Block';
              const rejected=await send(roomPath+'/messages',{client_message_id:'rejection',mode:'NATURAL',text:'审核夹具拒绝的消息'});
              assert.equal(rejected.status,409,await rejected.text());
              const afterBlock=await (await send(roomPath,undefined,'GET')).json();
              assert.equal(afterBlock.messages.length,0);
              assert.equal(roomPrompts.length,0);
              suggestion='Pass';
              const accepted=await send(roomPath+'/messages',{client_message_id:'accepted',mode:'NATURAL',text:'一起读书吗？'});
              const acceptedData=await accepted.json();
              assert.equal(accepted.status,202,JSON.stringify(acceptedData));
              await host.interactionRuntime.drain();
              const result=await (await send(roomPath,undefined,'GET')).json();
              assert.ok(result.messages.some(m=>m.actor==='CHARACTER'&&m.text==='一起读书。'),JSON.stringify(result.last_turn));
              assert.ok(roomPrompts.length>0);
              for(const prompt of roomPrompts){
                assert.match(JSON.stringify(prompt),/一起读书吗/);
                assert.ok(!JSON.stringify(prompt).includes(text),'private journal source was sent to room');
              }
            });

          });
        });
      } finally { await new Promise(done=>app.close(done)); }
    });
  }
  const { createProductionEmailBusiness } = require(join(source, 'production/email-business-server'));
  const providerCalls = [];
  let retryFirstModelCall = true;
  async function providerFixture(url, init) {
    const host = new URL(url).host;
    providerCalls.push(host);
    if (host === 'tms.tencentcloudapi.com') return Response.json({ Response: { Suggestion: 'Pass', RequestId: 'fixture' } });
    if (host === 'dashscope.aliyuncs.com') {
      assert.ok(JSON.stringify(init.headers).includes('bailian-fixture'));
      assert.ok(init.body.includes('公司楼下的桂花开了'));
      const delta = JSON.stringify({choices:[{delta:{content:'桂花的香气一定很好闻。'},finish_reason:null}]});
      return new Response('data: '+delta+'\n\ndata: [DONE]\n\n', {headers:{'content-type':'text/event-stream'}});
    }
    assert.equal(host, 'api.deepseek.com');
    const posted = JSON.parse(init.body);
    assert.equal(posted.messages.length, 2);
    assert.deepEqual(posted.messages[1], {role:'user',content:'一起散步吗？'});
    assert.ok(!init.body.includes('验收角色'));
    if (retryFirstModelCall) {
      retryFirstModelCall = false;
      return new Response('', {status:503});
    }
    if (posted.stream) {
      const delta = JSON.stringify({choices:[{delta:{content:'一起看看窗外的树吧。'},finish_reason:null}]});
      const stop = JSON.stringify({choices:[{delta:{},finish_reason:'stop'}]});
      return new Response('data: '+delta+'\n\ndata: '+stop+'\n\ndata: [DONE]\n\n', {headers:{'content-type':'text/event-stream'}});
    }
    const content = { schema_version: 'companion_reply.v1', reply_text: '一起看看窗外的树吧。', style_tags: ['gentle'],
      emotion: 'calm', speech: {eligible:false, style:null}, image_suggestion:{eligible:false, scene_code:null},
      world_state_patch_candidate:null, reality_action_candidate:null };
    return Response.json({id:'fixture', model:'deepseek-flash', choices:[{message:{content: JSON.stringify(content)}}], usage:{}});
  }
  const business = await createProductionEmailBusiness({
    pool: businessPool,
    readerPool: reader,
    environment: { ...fixtureBusinessEnvironment(), QIYU_REALTIME_CALL_ENABLED: '1', VOLCENGINE_REALTIME_API_KEY: 'fixture' },
    fetchImpl: providerFixture
  });
  await new Promise((resolve, reject) => business.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(done => business.close(done)));
  async function businessRequest(path, token, body) {
    const response = await fetch('http://127.0.0.1:' + business.address().port + '/api/v1' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': randomBytes(16).toString('hex') },
      body: JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
  }
  assert.equal((await businessRequest('/age/status', 'dev-alice-token')).status, 401);
  assert.equal((await businessRequest('/age/status', legacy.tokens.access_token)).status, 401);
  const admitted = await businessRequest('/age/declarations', migrated.tokens.access_token, { date_of_birth: '1992-02-29' });
  assert.equal(admitted.status, 200, JSON.stringify(admitted.data));
  assert.equal((await businessRequest('/age/status', migrated.tokens.access_token)).data.status, 'AGE_PASS');
  const restricted = await businessRequest('/age/declarations', rotated.tokens.access_token, { date_of_birth: '2020-01-01' });
  assert.equal(restricted.status, 200, JSON.stringify(restricted.data));
  assert.equal((await businessRequest('/age/status', rotated.tokens.access_token)).data.status, 'AGE_DENIED_MINOR');
  const token = migrated.tokens.access_token;
  const notices = (await businessRequest('/required-notices', token)).data.notices;
  for (const notice of notices) {
    assert.equal((await businessRequest('/required-notices/' + notice.notice_id + '/displayed', token,
      { notice_version: notice.notice_version })).status, 200);
  }
  const character = await businessRequest('/characters', token, {name: '验收角色'});
  assert.equal(character.status, 201, JSON.stringify(character.data));
  const characterId = character.data.character.character_id;
  const conversation = await businessRequest('/conversations', token, {character_id:characterId});
  assert.equal(conversation.status, 201, JSON.stringify(conversation.data));
  const conversationId = conversation.data.conversation.conversation_id;
  for (const path of ['/characters/' + characterId + '/world-state', '/characters/' + characterId + '/reference-images',
    '/conversations', '/memory-candidates', '/relationship-assets', '/timeline', '/trial-feedback']) {
    const response = await businessRequest(path, token);
    assert.equal(response.status, 200, path + ' ' + JSON.stringify(response.data));
  }
  assert.equal((await businessRequest('/trial-access', rotated.tokens.access_token)).data.realtime_call.enabled, true);
  assert.equal((await businessRequest('/trial-access', '')).data.realtime_call.enabled, false);
  assert.equal((await businessRequest('/trial-access', token)).data.realtime_call.enabled, true);
  const call = await businessRequest('/conversations/' + conversationId + '/realtime-calls', token, {});
  assert.equal(call.status, 201, JSON.stringify(call.data.error));
  assert.ok(call.data.audio_socket_ticket);
  const end = await businessRequest('/realtime-calls/' + call.data.session_id + '/end', token, {});
  assert.ok([200, 202].includes(end.status), JSON.stringify(end.data.error));
  const grants = '/chat-provider-grants';
  const notice = (await businessRequest('/trial-access', token)).data.chat_training_notice;
  assert.equal(notice, 'deepseek-text-20261127');
  const text = '一起散步吗？';
  const messagePath = '/conversations/' + conversationId + '/messages';
  const authorize = (value, v = notice) => businessRequest(grants, token, {text:value, conversation_id:conversationId, notice_version:v});
  const send = grant_id => businessRequest(messagePath, token, {content:{text},grant_id});
  const before = providerCalls.length;
  assert.equal((await send()).status, 422);
  assert.equal((await authorize(text,'old-notice')).status,422);
  assert.equal((await authorize('我最近在接受治疗')).status,422);
  const revoked = await authorize(text);
  assert.equal(revoked.status,201, JSON.stringify(revoked.data));
  assert.equal((await businessRequest(grants+'/revoke',token,{})).status,200);
  assert.equal((await send(revoked.data.grant_id)).status,422);
  assert.equal(providerCalls.length,before);
  const approved = await authorize(text);
  const sent = await send(approved.data.grant_id);
  assert.equal(sent.status, 201, JSON.stringify(sent.data));
  assert.ok(providerCalls.includes('api.deepseek.com'));
  assert.ok(providerCalls.includes('tms.tencentcloudapi.com'));
  assert.equal(providerCalls.filter(host => host === 'api.deepseek.com').length,2);
  const callsAfterSuccess = providerCalls.length;
  assert.equal((await send(approved.data.grant_id)).status,422);
  const streamGrant = await authorize(text);
  const deferred = await businessRequest(messagePath, token, {content:{text},grant_id:streamGrant.data.grant_id,stream:true});
  assert.equal(deferred.status,202, JSON.stringify(deferred.data.error));
  await businessRequest(grants+'/revoke', token, {});
  const beforeRead = providerCalls.length;
  const stream = await fetch('http://127.0.0.1:'+business.address().port+deferred.data.stream.stream_url,{headers:{Authorization:'Bearer '+token}});
  assert.match(await stream.text(),/message.failed/);
  assert.equal(providerCalls.length,beforeRead);
  assert.ok(callsAfterSuccess <= beforeRead);
  const active = await authorize(text);
  const accepted = await businessRequest(messagePath,token,{content:{text},grant_id:active.data.grant_id,stream:true});
  assert.equal(accepted.status,202);
  const beforeStream = providerCalls.filter(host => host === 'api.deepseek.com').length;
  const response = await fetch('http://127.0.0.1:'+business.address().port+accepted.data.stream.stream_url,{headers:{Authorization:'Bearer '+token}});
  assert.match(await response.text(),/message.completed/);
  assert.equal(providerCalls.filter(host => host === 'api.deepseek.com').length,beforeStream+1);
  const messages = await businessRequest('/conversations/' + conversationId + '/messages', token);
  assert.equal(messages.status, 200);
  assert.ok(JSON.stringify(messages.data).includes('一起看看窗外的树吧。'));
  const privateNotice = (await businessRequest('/trial-access', token)).data.private_chat_notice;
  assert.equal(privateNotice, 'bailian-private-text-20261128');
  const freeText = '公司楼下的桂花开了，我想聊聊今天的感受。';
  const privateGrant = await authorize(freeText, privateNotice);
  assert.equal(privateGrant.status, 201);
  const beforePrivate = providerCalls.length;
  const body = {content:{text:freeText}, grant_id:privateGrant.data.grant_id, stream:true};
  assert.equal((await businessRequest(messagePath, token, body)).status,422);
  assert.equal(providerCalls.length,beforePrivate);
  const privateMessage = await businessRequest(messagePath, token, {...body, notice_version:privateNotice});
  assert.equal(privateMessage.status,202);
  const freeStream = await fetch('http://127.0.0.1:'+business.address().port+privateMessage.data.stream.stream_url,{headers:{Authorization:'Bearer '+token}});
  assert.match(await freeStream.text(), /message.completed/);
  assert.ok(providerCalls.slice(beforePrivate).includes('dashscope.aliyuncs.com'));
  assert.ok(!providerCalls.slice(beforePrivate).includes('api.deepseek.com'));
  // Withdrawing a private grant after POST but before opening SSE must stop
  // both model dispatch and any further moderation calls.
  const pendingGrant = await authorize(freeText, privateNotice);
  assert.equal(pendingGrant.status, 201);
  const pending = await businessRequest(messagePath, token, {
    ...body, grant_id:pendingGrant.data.grant_id, notice_version:privateNotice
  });
  assert.equal(pending.status, 202);
  assert.equal((await businessRequest(grants+'/revoke', token, {})).status, 200);
  const callsAtRevocation = providerCalls.length;
  const withdrawn = await fetch('http://127.0.0.1:'+business.address().port+pending.data.stream.stream_url,
    {headers:{Authorization:'Bearer '+token}});
  assert.match(await withdrawn.text(), /message.failed/);
  assert.equal(providerCalls.length, callsAtRevocation);
  const durations = [];
  for (let i = 0; i < 12; i++) {
    const started = performance.now();
    assert.equal((await businessRequest('/age/status', migrated.tokens.access_token)).data.status, 'AGE_PASS');
    durations.push(performance.now() - started);
  }
  durations.sort((a, b) => a - b);
  t.diagnostic('GET age/status after warmup (12 serial requests) p50=' + durations[5].toFixed(1) +
    'ms p95=' + durations[11].toFixed(1) + 'ms');
});

