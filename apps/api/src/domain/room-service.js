'use strict';
const {retentionFields,expired}=require('./interaction-retention');
const {recordRoomEvent}=require('./room-events');
const {collectiveAddress}=require('./room-dialogue');
const {randomUUID}=require('node:crypto');
function fail(code,status=409){throw Object.assign(new Error(code),{code,status});}
function activeMember(store,accountId,id){const c=store.characters.get(id);if(!c||c.account_id!==accountId||c.deleted_at||c.status!=='ACTIVE')fail('ROOM_MEMBER_UNAVAILABLE');return c;}
function accountEpoch(store,accountId){const a=store.accounts?.get(accountId);if(!a||a.account_status!=='OPEN')fail('ACCOUNT_UNAVAILABLE');return a.revocation_epoch;}
function checkMembers(store,r){try{r.participant_ids.forEach(id=>activeMember(store,r.account_id,id));}catch(e){stopRoom(store,{accountId:r.account_id,roomId:r.room_id});r.state='CANCELLED';throw e;}}
function own(store,accountId,id){const r=store.companionRooms.get(id);if(!r||r.account_id!==accountId)fail('RESOURCE_NOT_FOUND',404);return r;}
function createRoom(store,{accountId,characterIds}){
 if(!Array.isArray(characterIds)||characterIds.length<2||characterIds.length>3||new Set(characterIds).size!==characterIds.length)fail('ROOM_MEMBERS_INVALID',400);
 accountEpoch(store,accountId);
 characterIds.forEach(id=>activeMember(store,accountId,id));
 const room={room_id:randomUUID(),account_id:accountId,participant_ids:[...characterIds],domain:'ROOM_REAL',state:'ACTIVE',epoch:1,version:1,next_seq:1,rotation:0};
 store.companionRooms.set(room.room_id,room);recordRoomEvent(store,room,'room.created');return structuredClone(room);
}
function stopRoom(store,{accountId,roomId}){
 const r=own(store,accountId,roomId);r.epoch++;r.version++;
 for(const t of store.companionRoomTurns.values())if(t.room_id===roomId&&t.account_id===accountId&&!['COMPLETED','CANCELLED'].includes(t.state)){t.state='CANCELLED';t.lease_owner=null;t.lease_until=null;t.lease_token=null;recordRoomEvent(store,r,'turn.cancelled',t);}
 recordRoomEvent(store,r,'room.stopped');return structuredClone(r);
}
function acceptRoomInput(store,{accountId,roomId,clientActionId,text,mode='NATURAL',mentionedIds=[]}){
 const r=own(store,accountId,roomId);if(r.state!=='ACTIVE')fail('ROOM_NOT_ACTIVE');
 if(typeof clientActionId!=='string'||!clientActionId||typeof text!=='string'||!text.trim()||text.length>4000)fail('VALIDATION_ERROR',400);
 if(!['NATURAL','MENTION','DISCUSSION'].includes(mode))fail('MODE_INVALID',400);
 const key=`${roomId}:${clientActionId}`,fingerprint=JSON.stringify({text,mode,mentionedIds});const old=store.companionRoomActions.get(key);
 if(old){if(old.retention_redacted_at||expired(old.result?.message||{},store.accounts.get(accountId)))fail('ROOM_MESSAGE_EXPIRED');if(old.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT');return structuredClone(old.result);}
 checkMembers(store,r);
 if(!Array.isArray(mentionedIds)||new Set(mentionedIds).size!==mentionedIds.length||mentionedIds.some(id=>!r.participant_ids.includes(id)))fail('ROOM_MENTION_INVALID',400);
 if(mode==='MENTION'&&!mentionedIds.length)fail('ROOM_MENTION_INVALID',400);
 const rotation=[...r.participant_ids.slice(r.rotation),...r.participant_ids.slice(0,r.rotation)];
 if(mode==='NATURAL'&&!mentionedIds.length&&/(?:其他|其余|剩下|另外)(?:的)?(?:人|成员|角色|[一两二三123](?:位|个))/u.test(text)){
  const answered=new Set([...store.companionRoomMessages.values()].filter(m=>m.room_id===roomId&&m.epoch===r.epoch&&m.actor==='CHARACTER'&&m.state==='COMMITTED').map(m=>m.speaker_character_id));
  const remaining=rotation.filter(id=>!answered.has(id));
  if(answered.size&&remaining.length){mode='MENTION';mentionedIds=remaining;}
 }
 stopRoom(store,{accountId,roomId});
 // Addressing the entire room is an explicit mention of every member.
 if(mode==='NATURAL'&&!mentionedIds.length&&collectiveAddress(text)){mode='MENTION';mentionedIds=rotation;}
 const speakers=mentionedIds.length?mentionedIds.slice(0,mode==='MENTION'?3:mode==='DISCUSSION'?6:2):mode==='DISCUSSION'?[...rotation,...rotation]:rotation.slice(0,2);
 const input={...retentionFields(store,accountId),message_id:randomUUID(),account_id:accountId,room_id:roomId,domain:'ROOM_REAL',seq:r.next_seq++,actor:'USER',speaker_character_id:null,text:text.trim(),epoch:r.epoch,state:'COMMITTED'};
 const turn={turn_id:randomUUID(),account_id:accountId,room_id:roomId,input_message_id:input.message_id,mode,revocation_epoch:accountEpoch(store,accountId),generation_limit:mode==='MENTION'?3:mode==='DISCUSSION'?6:2,generation_attempts:0,epoch:r.epoch,state:'PENDING',speakers,index:0,lease_owner:null,lease_until:null,lease_token:null};
 store.companionRoomMessages.set(input.message_id,input);store.companionRoomTurns.set(turn.turn_id,turn);r.rotation=(r.rotation+1)%r.participant_ids.length;recordRoomEvent(store,r,'message.committed',input);
 recordRoomEvent(store,r,'accepted',{turn_id:turn.turn_id,message_id:input.message_id});
 const result={message:structuredClone(input),turn:structuredClone(turn)};store.companionRoomActions.set(key,{action_id:randomUUID(),account_id:accountId,room_id:roomId,client_action_id:clientActionId,fingerprint,result});return result;
}
function claimRoomTurn(store,{accountId,roomId,workerId,now=Date.now(),leaseMs=30000}){
 const r=own(store,accountId,roomId);if(!workerId||!Number.isFinite(now)||!Number.isInteger(leaseMs)||leaseMs<1||leaseMs>60000)fail('LEASE_INVALID',400);
 const t=[...store.companionRoomTurns.values()].find(t=>t.account_id===accountId&&t.room_id===roomId&&t.epoch===r.epoch&&['PENDING','LEASED'].includes(t.state));
 if(!t)return null;if(t.state==='LEASED'&&t.lease_until>now)return null;
 checkMembers(store,r);
 if(accountEpoch(store,accountId)!==t.revocation_epoch)fail('PERMISSION_REVOKED');
 if(t.generation_attempts>=t.generation_limit)fail('ROOM_BUDGET_EXHAUSTED');
 t.generation_attempts++;r.version++;
 t.state='LEASED';t.lease_owner=workerId;t.lease_until=now+leaseMs;t.lease_token=randomUUID();
 recordRoomEvent(store,r,'speaker.selected',{turn_id:t.turn_id,speaker_character_id:t.speakers[t.index]});
 return {...structuredClone(t),speaker_character_id:t.speakers[t.index]};
}
function commitRoomTurn(store,{accountId,turnId,workerId,leaseToken,epoch,text,moderation,now=Date.now()}){
 const t=store.companionRoomTurns.get(turnId);if(!t||t.account_id!==accountId)fail('RESOURCE_NOT_FOUND',404);const r=own(store,accountId,t.room_id);
 if(typeof text!=='string'||!text.trim()||text.length>4000)fail('OUTPUT_INVALID',400);
 if(accountEpoch(store,accountId)!==t.revocation_epoch)fail('PERMISSION_REVOKED');
 checkMembers(store,r);
 if(moderation?.allowed!==true||moderation.text!==text)fail('OUTPUT_NOT_APPROVED');
 const prior=t.commits?.[leaseToken];if(prior){if(prior.retention_redacted_at||expired(prior.message||{},store.accounts.get(accountId),now))fail('ROOM_MESSAGE_EXPIRED');if(prior.worker_id!==workerId||prior.epoch!==epoch||prior.text!==text.trim())fail('IDEMPOTENCY_CONFLICT');return structuredClone(prior.message);}
 if(t.state!=='LEASED'||t.epoch!==epoch||r.epoch!==epoch||t.lease_owner!==workerId||t.lease_token!==leaseToken||t.lease_until<=now)fail('ROOM_TURN_STALE');
 checkMembers(store,r);if(typeof text!=='string'||!text.trim()||text.length>4000)fail('OUTPUT_INVALID',400);
 const m={...retentionFields(store,accountId,new Date(now)),message_id:randomUUID(),account_id:accountId,room_id:r.room_id,domain:'ROOM_REAL',seq:r.next_seq++,actor:'CHARACTER',speaker_character_id:t.speakers[t.index],turn_id:turnId,epoch,state:'COMMITTED',text:text.trim()};
 t.commits??={};t.commits[leaseToken]={worker_id:workerId,epoch,text:text.trim(),message:structuredClone(m)};
 store.companionRoomMessages.set(m.message_id,m);r.version++;t.index++;t.state=t.index===t.speakers.length?'COMPLETED':'PENDING';t.lease_owner=null;t.lease_until=null;t.lease_token=null;recordRoomEvent(store,r,'message.committed',m);recordRoomEvent(store,r,'reply.committed',m);if(t.state==='COMPLETED')recordRoomEvent(store,r,'turn.completed',t);return structuredClone(m);
}
module.exports={createRoom,acceptRoomInput,stopRoom,claimRoomTurn,commitRoomTurn};
