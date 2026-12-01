'use strict';
// Selection catalogue snapshot, not an authorization or reviewer decision.
// Source: https://cloud.tencent.com/document/product/1073/92668 (2026-11-04).
const voices=Object.freeze([
 Object.freeze({voice_id:'402000',name:'云晓芙'}),
 Object.freeze({voice_id:'402001',name:'云小团'}),
 Object.freeze({voice_id:'402002',name:'云大围'})
]);
function listTencentPresetVoices(){return voices;}
function isKnownTencentPresetVoice(id){return typeof id==='string'&&voices.some(voice=>voice.voice_id===id);}
module.exports={listTencentPresetVoices,isKnownTencentPresetVoice};
