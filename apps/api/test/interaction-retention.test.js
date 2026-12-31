'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {roomContext}=require('../src/domain/room-context');
const {applyInteractionRetention,retentionFields}=require('../src/domain/interaction-retention');
function fixture(){return {accounts:new Map([['a',{account_id:'a',raw_interaction_retention_days:30}]]),companionRooms:new Map([['r',{account_id:'a',participant_ids:['c','d']}]]),companionRoomMessages:new Map(),companionRoomActions:new Map(),companionRoomTurns:new Map(),companionActivities:new Map(),companionActivityMessages:new Map(),companionActivityActions:new Map(),companionJournalEntries:new Map(),companionJobs:new Map()};}
test('account policy stamps timestamps; expired room text is excluded before a sweep',()=>{
 const s=fixture(),fields=retentionFields(s,'a',new Date('2026-01-01'));
 assert.equal(fields.retention_expires_at,'2026-01-31T00:00:00.000Z');
 s.companionRoomMessages.set('m',{message_id:'m',account_id:'a',room_id:'r',domain:'ROOM_REAL',actor:'USER',state:'COMMITTED',seq:1,text:'expired',...fields});
 assert.deepEqual(roomContext(s,{accountId:'a',roomId:'r',speakerId:'c',now:Date.parse('2026-02-01')}),[]);
});
test('expiry removes original and duplicate payloads, invalidates edited journal paragraphs, preserves other accounts',()=>{
 const s=fixture(),old={created_at:'2026-01-01T00:00:00.000Z',retention_expires_at:'2026-01-31T00:00:00.000Z'};
 s.companionActivityMessages.set('m',{message_id:'m',activity_id:'g',account_id:'a',text:'private line',version:1,...old});
 s.companionActivities.set('g',{activity_id:'g',account_id:'a',state:'ACTIVE',version:2,checkpoint_json:{turns:[{text:'private line'}]},...old});
 s.companionActivityActions.set('g:x',{activity_id:'g',account_id:'a',fingerprint:'private line',result:{turns:[{text:'private line'}]}});
 s.companionJournalEntries.set('j',{account_id:'a',state:'SAVED',version:1,paragraphs:[{text:'edited text',source_keys:['ACTIVITY_MESSAGE:m']}]});
 s.companionActivityMessages.set('foreign',{account_id:'b',text:'untouched',...old});
 const result=applyInteractionRetention(s,s.accounts.get('a'),new Date('2026-02-01'));
 assert.equal(result.expired_activity_messages,1);
 assert.equal(s.companionActivities.get('g').state,'EXPIRED');
 assert.equal(s.companionActivityMessages.get('m').text,null);
 assert.equal(s.companionActivityMessages.get('foreign').text,'untouched');
 assert.equal(s.companionJournalEntries.get('j').paragraphs[0].text,null);
 assert.equal(s.companionJournalEntries.get('j').state,'NEEDS_REVIEW');
 assert.equal(JSON.stringify(s.companionActivityActions.get('g:x')).includes('private line'),false);
 assert.equal(JSON.stringify(s.companionActivities.get('g')).includes('private line'),false);
 assert.equal(applyInteractionRetention(s,s.accounts.get('a'),new Date('2026-02-01')).expired_activity_messages,0);
});

test('expired activity cancels a running chain lease before late generation can commit',()=>{
 const s=fixture();s.companionActivities.set('g',{activity_id:'g',account_id:'a',state:'ACTIVE',version:1,created_at:'2026-01-01'});
 s.companionJobs.set('j',{account_id:'a',activity_id:'g',kind:'CHAIN_GENERATE',state:'RUNNING',version:1,epoch:1,lease_token:'lease',lease_until:'2027-01-01',result:{text:'private'}});
 applyInteractionRetention(s,s.accounts.get('a'),new Date('2026-02-01'));
 const job=s.companionJobs.get('j');assert.equal(job.state,'CANCELLED');assert.equal(job.lease_token,null);assert.equal(job.lease_until,null);assert.equal(job.result,null);assert.equal(job.epoch,2);
});
