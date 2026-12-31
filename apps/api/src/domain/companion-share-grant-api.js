'use strict';
const {createShareGrant,revokeShareGrant}=require('./companion-share-grants');
const invalid=()=>Object.assign(Error('INVALID_SHARE_REQUEST'),{code:'INVALID_SHARE_REQUEST',status:400});
function bodyFields(body,allowed){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>!allowed.includes(key)))throw invalid();
}
const identifier=value=>typeof value==='string'&&value.length>0&&value.length<=128&&value.trim()===value;
const version=value=>Number.isSafeInteger(value)&&value>=1;
// Explicit projection prevents source text and future internal fields from
// accidentally becoming part of the public authorization inventory.
function publicShareGrant(grant){
 return Object.fromEntries(['grant_id','domain','source_type','source_id','source_version','origin_character_id','origin_room_id','target_character_id','target_room_id','state','version','granted_at','revoked_at'].map(key=>[key,grant[key]]));
}
function validateCreateShareGrantBody(body){
 bodyFields(body,['source_type','source_id','expected_source_version','target_character_id','target_room_id']);
 const hasCharacter=Object.hasOwn(body,'target_character_id'),hasRoom=Object.hasOwn(body,'target_room_id');
 if(!['MESSAGE','RELATIONSHIP_ASSET','ROOM_MESSAGE'].includes(body.source_type)||!identifier(body.source_id)||!version(body.expected_source_version)||hasCharacter===hasRoom||!identifier(hasCharacter?body.target_character_id:body.target_room_id))throw invalid();
}
function createShareGrantFromBody(store,accountId,body){
 validateCreateShareGrantBody(body);
 return publicShareGrant(createShareGrant(store,{accountId,sourceType:body.source_type,sourceId:body.source_id,expectedSourceVersion:body.expected_source_version,targetCharacterId:body.target_character_id,targetRoomId:body.target_room_id}));
}
function listShareGrants(store,accountId){
 return [...(store.companionShareGrants?.values()||[])].filter(grant=>grant.account_id===accountId).sort((a,b)=>b.granted_at.localeCompare(a.granted_at)||a.grant_id.localeCompare(b.grant_id)).map(publicShareGrant);
}
function revokeShareGrantFromBody(store,accountId,grantId,body){
 bodyFields(body,['expected_version']);
 if(!identifier(grantId)||!version(body.expected_version))throw invalid();
 return publicShareGrant(revokeShareGrant(store,{accountId,grantId,expectedVersion:body.expected_version}));
}
module.exports={publicShareGrant,validateCreateShareGrantBody,createShareGrantFromBody,listShareGrants,revokeShareGrantFromBody};
