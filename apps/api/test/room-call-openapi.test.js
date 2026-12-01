'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../../../contracts/openapi.yaml'),'utf8').replace(/\r\n/g,'\n');
function block(name,indent){const prefix=' '.repeat(indent),start=source.indexOf(`${prefix}${name}:`);assert.notEqual(start,-1,`missing ${name}`);const tail=source.slice(start+prefix.length+name.length+1);const end=tail.search(new RegExp(`^${prefix}[^ ]`,'m'));return end<0?tail:tail.slice(0,end);}
test('M4 control paths match deployed verbs and response wrappers',()=>{
 const expectations=[['/api/v1/rooms/{roomId}/calls','post','201','RoomCallCreatedResponse'],['/api/v1/room-calls/{callId}','get','200','RoomCallResponse'],...['resume','end','lease'].map(m=>[`/api/v1/room-calls/{callId}/${m}`,'post','200','RoomCallResponse']),['/api/v1/room-calls/{callId}/interrupt','post','200','RoomCallInterruptResponse'],['/api/v1/calls/{callId}/played','post','200','RoomCallPlayedResponse']];
 for(const [route,method,status,response] of expectations){const value=block(route,2);assert.match(value,new RegExp(`    ${method}:`));assert.ok(value.includes(`'${status}':`));assert.ok(value.includes(`schemas/${response}`));if(method==='post')assert.ok(value.includes('parameters/RoomCallIdempotencyKey'));}
});
test('M4 snapshots and acknowledgements expose frozen authorization and required epoch identity',()=>{
 assert.match(block('RoomCallEpochInput',4),/required: \[expected_epoch\]/);
 assert.match(block('RoomCallPlayedInput',4),/required: \[turn_id, speaker_id, segment_seq\]/);
 assert.match(block('RoomCall',4),/authorization_version/);assert.match(block('RoomCall',4),/Server Unix milliseconds/);
 for(const input of ['voice_id','voiceId','voices'])assert.ok(block('RoomCallCreateInput',4).includes(`required: [${input}]`));
 assert.match(block('RoomCallCreatedResponse',4),/media_connected: \{ const: false \}/);
 assert.match(block('RoomCallInterruptResponse',4),/cancel_generation: \{ const: true \}/);
 assert.match(block('RoomCallIdempotencyKey',4),/maxLength: 128/);
 assert.equal(block('RoomCallEndInput',4).includes('expected_epoch'),false);
});

test('M4 synchronous media contract keeps binary transient and requires durable request identity',()=>{
 for(const [endpoint,input] of [['audio-turns','RoomCallAudioTurnInput'],['continue','RoomCallContinueInput']]){
  const value=block(`/api/v1/room-calls/{callId}/${endpoint}`,2);assert.match(value,/post:/);assert.ok(value.includes(`schemas/${input}`));assert.match(value,/ROOM_MEDIA_RESULT_NOT_RETAINED/);assert.match(value,/explicitly interrupt then resume/);assert.ok(value.includes('schemas/RoomCallMediaResponse'));assert.equal(value.includes('parameters/RoomCallIdempotencyKey'),false);
 }
 assert.match(block('RoomCallContinueInput',4),/required: \[expected_epoch, client_turn_id\]/);
 assert.match(block('RoomCallAudioTurnInput',4),/required: \[audio\]/);assert.match(block('RoomCallAudioTurnInput',4),/PCM16 mono 16000Hz/);assert.match(block('RoomCallAudioTurnInput',4),/60 seconds and 2000000 decoded bytes/);
 assert.match(block('RoomCallMediaResponse',4),/enum: \[audio\/wav, audio\/mpeg\]/);
 assert.match(block('RoomCallPlayedResponse',4),/next_speaker_pending:/);assert.match(block('RoomCallPlayedResponse',4),/RoomCallHeardMessage/);
 assert.doesNotMatch(block('RoomCallPlayedResponse',4),/required:.*next_speaker_pending/);
});
