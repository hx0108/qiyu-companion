'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createApp}=require('../src/app'),{DevelopmentStore}=require('../src/domain/store');
test('share HTTP rejects trusted fields, exposes metadata only, isolates owners and revokes',async t=>{
 const old=process.env.QIYU_ROOMS;process.env.QIYU_ROOMS='enabled';t.after(()=>{if(old===undefined)delete process.env.QIYU_ROOMS;else process.env.QIYU_ROOMS=old;});
 const store=new DevelopmentStore(),account=store.accounts.get('acct_dev_alice');account.age_status='AGE_PASS';account.required_notice.displayed_at=new Date().toISOString();
 for(const id of ['a','b'])store.characters.set(id,{character_id:id,account_id:account.account_id,status:'ACTIVE',version:1});
 store.conversations.set('chat',{account_id:account.account_id,character_id:'a'});store.messages.set('source',{message_id:'source',conversation_id:'chat',actor:'USER',text:'PRIVATE SECRET',version:1});
 const server=createApp({store});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});let seq=0;
 const request=async(path,body,token='dev-alice-token')=>{const r=await fetch(`http://127.0.0.1:${server.address().port}/api/v1/share-grants${path}`,{method:body?'POST':'GET',headers:{authorization:`Bearer ${token}`,'content-type':'application/json','idempotency-key':`share-${++seq}`},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};};
 const body={source_type:'MESSAGE',source_id:'source',expected_source_version:1,target_character_id:'b'};
 assert.equal((await request('',body)).status,428);
 account.required_notice.state='DISPLAYED';
 for(const key of ['state','domain','account_id','granted_at','text'])assert.equal((await request('',{...body,[key]:'spoof'})).status,400);
 const made=await request('',body);assert.equal(made.status,201,JSON.stringify(made));assert.equal(JSON.stringify(made).includes('PRIVATE SECRET'),false);assert.equal('account_id'in made.data.grant,false);
 assert.equal((await request('')).data.grants.length,1);assert.equal((await request('',undefined,'dev-bob-token')).data.grants.length,0);
 const path=`/${made.data.grant.grant_id}/revoke`;assert.equal((await request(path,{expected_version:1},'dev-bob-token')).status,404);
 assert.equal((await request(path,{expected_version:1,state:'ACTIVE'})).status,400);
 const revoked=await request(path,{expected_version:1});assert.equal(revoked.status,200);assert.equal(revoked.data.grant.state,'REVOKED');assert.equal(store.messages.get('source').text,'PRIVATE SECRET');
});
test('private HTTP consumes exact shared source and excludes derived summary after revocation',async t=>{
 const store=new DevelopmentStore(),account=store.accounts.get('acct_dev_alice');account.age_status='AGE_PASS';account.required_notice.displayed_at=new Date().toISOString();
 account.required_notice.state='DISPLAYED';
 const target={character_id:'target',account_id:account.account_id,status:'ACTIVE',version:1,name:'小栖',persona:{personality:'温和'}};store.characters.set(target.character_id,target);
 store.characters.set('origin',{character_id:'origin',account_id:account.account_id,status:'ACTIVE'});store.conversations.set('origin-chat',{conversation_id:'origin-chat',account_id:account.account_id,character_id:'origin'});store.messages.set('source',{message_id:'source',conversation_id:'origin-chat',actor:'USER',text:'SHARED_SECRET',version:1});
 const {createShareGrant,revokeShareGrant}=require('../src/domain/companion-share-grants');const grant=createShareGrant(store,{accountId:account.account_id,sourceType:'MESSAGE',sourceId:'source',expectedSourceVersion:1,targetCharacterId:target.character_id});
 const packs=[];const server=createApp({store,replyGenerator:async(text,context)=>{packs.push(context);return{reply_text:'合成回答',provider:'test',model_version:'test',ai_generated:true};}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});let seq=0;
 const post=async(path,body)=>{const response=await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,{method:'POST',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':`private-${++seq}`},body:JSON.stringify(body)});const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data;};
 const made=await post('/conversations',{character_id:target.character_id});const conversation=made.conversation||made;
 const firstReply=await post(`/conversations/${conversation.conversation_id}/messages`,{content:{text:'你好'}});
 assert.equal(packs[0].shared_sources[0].source_id,'source');
 const messages=[...store.messages.values()].filter(m=>m.conversation_id===conversation.conversation_id);assert.ok(messages.find(m=>m.actor==='ASSISTANT').shared_dependencies.length);
 const {createSummary}=require('../src/domain/conversation-summary');store.conversationSummaries.set('summary',createSummary({summaryId:'summary',accountId:account.account_id,conversationId:conversation.conversation_id,messages,revocationEpoch:account.revocation_epoch,text:'DERIVED_SECRET',modelRouteId:'test',promptVersion:'test',retentionExpiresAt:new Date(Date.now()+86400000).toISOString()}));
 revokeShareGrant(store,{accountId:account.account_id,grantId:grant.grant_id,expectedVersion:1});
 await post(`/conversations/${conversation.conversation_id}/messages`,{content:{text:'再聊聊'}});
 assert.equal(packs[1].shared_sources,undefined);assert.equal(packs[1].conversation_summary,null);assert.equal(packs[1].recent_context.some(m=>m.actor==='ASSISTANT'),false);
 const assistant=messages.find(m=>m.actor==='ASSISTANT');store.mediaJobs.set('shared-audio-job',{job_id:'shared-audio-job',account_id:account.account_id,source_message_id:assistant.message_id});store.mediaAssets.set('shared-audio',{asset_id:'shared-audio',account_id:account.account_id,job_id:'shared-audio-job',state:'AVAILABLE',type:'TTS_AUDIO',mime_type:'audio/mpeg'});
 const mediaBefore=await fetch(`http://127.0.0.1:${server.address().port}/api/v1/media-assets/shared-audio`,{headers:{authorization:'Bearer dev-alice-token'}});assert.equal(mediaBefore.status,200);
 store.messages.delete('source');
 const cachedReply=await fetch(`http://127.0.0.1:${server.address().port}/api/v1/conversations/${conversation.conversation_id}/messages`,{method:'POST',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':'private-2'},body:JSON.stringify({content:{text:'你好'}})});
 assert.equal(cachedReply.status,410,'幂等缓存不能重放已失效的派生正文');assert.equal((await cachedReply.text()).includes('合成回答'),false);assert.equal(packs.length,2,'失效重放不能重新付费生成');
 const invalidatedCache=[...store.idempotency.entries()].find(([key])=>key.includes('private-2'))?.[1];assert.equal(invalidatedCache.result.status,410);assert.equal(JSON.stringify(invalidatedCache.result).includes('合成回答'),false,'缓存副本本身必须移除旧正文');
 for(const suffix of ['', '/content']){const mediaAfter=await fetch(`http://127.0.0.1:${server.address().port}/api/v1/media-assets/shared-audio${suffix}`,{headers:{authorization:'Bearer dev-alice-token'}});assert.equal(mediaAfter.status,410);}

 const replay=await fetch(`http://127.0.0.1:${server.address().port}${firstReply.stream.stream_url}`,{headers:{authorization:'Bearer dev-alice-token'}});assert.equal(replay.status,410);assert.equal((await replay.text()).includes('合成回答'),false);
});
