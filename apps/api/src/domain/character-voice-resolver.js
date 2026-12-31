'use strict';
// Only rows loaded under the current account's database scope can authorize a voice.
function resolveCharacterVoice({scopedStore,accountId,characterId,voiceId,authorizationVersion}){
 const row=scopedStore?.characterVoiceBindings?.get(characterId);
 if(!row||row.account_id!==accountId||row.character_id!==characterId||row.state!=='APPROVED'||row.revoked_at||!row.authorization_record_id||!row.rights_review_id||!Number.isSafeInteger(row.authorization_version)||row.authorization_version<1)return null;
 if(voiceId!==undefined&&voiceId!==row.voice_id)return null;
 if(authorizationVersion!==undefined&&authorizationVersion!==row.authorization_version)return null;
 return {voice_id:row.voice_id,authorization_version:row.authorization_version,review_status:'APPROVED',authorized:true};
}
module.exports={resolveCharacterVoice};
