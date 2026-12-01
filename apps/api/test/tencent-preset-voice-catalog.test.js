'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {listTencentPresetVoices,isKnownTencentPresetVoice}=require('../src/domain/tencent-preset-voice-catalog');
test('preset catalogue offers distinct official voice IDs and rejects unknown IDs',()=>{
 const voices=listTencentPresetVoices();
 assert.equal(new Set(voices.map(v=>v.voice_id)).size,3);
 for(const voice of voices)assert.equal(isKnownTencentPresetVoice(voice.voice_id),true);
 assert.equal(isKnownTencentPresetVoice('not-a-preset'),false);
 assert.equal(isKnownTencentPresetVoice(402000),false);
 assert.equal(Object.isFrozen(voices),true);
});
