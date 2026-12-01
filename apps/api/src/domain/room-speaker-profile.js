'use strict';
const {createHash}=require('node:crypto');
const fail=()=>{throw Object.assign(new Error('ROOM_PERSONA_UNAVAILABLE'),{code:'ROOM_PERSONA_UNAVAILABLE',status:409});};
const textFields=['gender','worldview','age_setting','personality','expression_style'];
const listFields=['hard_boundaries','example_behaviors'];
function publicPersona(persona){
 if(!persona||typeof persona!=='object'||Array.isArray(persona))fail();
 const value={};
 for(const field of textFields)if(persona[field]!==undefined){if(typeof persona[field]!=='string')fail();value[field]=persona[field];}
 for(const field of listFields)if(persona[field]!==undefined){if(!Array.isArray(persona[field])||persona[field].some(item=>typeof item!=='string'))fail();value[field]=[...persona[field]];}
 return value;
}
function characterFor(store,accountId,characterId){
 const character=store.characters.get(characterId);
 if(!character||character.account_id!==accountId||character.status!=='ACTIVE'||character.deleted_at)fail();
 return character;
}
function fingerprint(value){return createHash('sha256').update(JSON.stringify(value)).digest('hex');}
function snapshotRoomSpeaker(store,{accountId,characterId}){
 const c=characterFor(store,accountId,characterId),version=c.active_persona_version;
 const record=c.persona_history?.find(entry=>entry.version===version);
 if(!Number.isSafeInteger(version)||version<1||!record||record.state!=='STABLE'||record.deleted_at||record.revoked_at)fail();
 return {character_id:characterId,name:c.name,persona_version:version,persona:publicPersona(record.persona)};
}
function assertRoomSpeakerSnapshot(store,{accountId,snapshot}){
 if(!snapshot)fail();const c=characterFor(store,accountId,snapshot.character_id);
 const record=c.persona_history?.find(entry=>entry.version===snapshot.persona_version);
 if(!record||!['STABLE','RETIRED'].includes(record.state)||record.deleted_at||record.revoked_at||fingerprint(publicPersona(record.persona))!==fingerprint(publicPersona(snapshot.persona)))fail();
 return snapshot;
}
module.exports={snapshotRoomSpeaker,assertRoomSpeakerSnapshot};
