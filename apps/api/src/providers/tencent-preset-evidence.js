'use strict';
const {createHash}=require('node:crypto');
const {isKnownTencentPresetVoice}=require('../domain/tencent-preset-voice-catalog');
const URL='https://cloud.tencent.com/document/product/1073/92668';
const MAX_BYTES=2*1024*1024;
// Catalogue presence is not account entitlement or an approval decision.
async function captureTencentPresetEvidence(voiceId,{fetchImpl=globalThis.fetch}={}){
 if(!isKnownTencentPresetVoice(voiceId))throw Error('VOICE_CATALOG_UNKNOWN');
 const response=await fetchImpl(URL,{redirect:'error',signal:AbortSignal.timeout(10000)});
 if(!response.ok||!response.body)throw Error('VOICE_CATALOG_UNAVAILABLE');
 const chunks=[];let size=0;
 for await(const chunk of response.body){size+=chunk.length;if(size>MAX_BYTES)throw Error('VOICE_CATALOG_TOO_LARGE');chunks.push(Buffer.from(chunk));}
 const bytes=Buffer.concat(chunks),html=bytes.toString('utf8');
 // Limit matching to a table row: unrelated numbers on the page are not evidence.
 const rows=html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)||[];
 if(!rows.some(row=>new RegExp('(?:^|>)\\s*'+voiceId+'\\s*(?:<|$)').test(row)))throw Error('VOICE_CATALOG_NOT_FOUND');
 return Object.freeze({provider:'TENCENT',kind:'OFFICIAL_CATALOG_PRESENCE',voice_id:voiceId,source_url:URL,sha256:createHash('sha256').update(bytes).digest('hex'),account_authorized:false,review_state:'PENDING'});
}
module.exports={captureTencentPresetEvidence};
