'use strict';
// Runs inside the candidate container with only synthetic inputs, no database access.
const {createRequire} = require('node:module');
const api = createRequire('/app/apps/api/package.json');
const {randomUUID} = require('node:crypto');
async function verifyInteractionBindings(factory) {
  const e = process.env;
  const moderateText = api('./src/providers/tencent-moderation-adapter').createTencentTextModeratorFromEnvironment({...e,QIYU_TEXT_MODERATION_PROVIDER:'tencent'});
  const providers = factory({bailianKey:e.QIYU_BAILIAN_API_KEY || e.QWEN_API_KEY,moderateText});
  const accountId = randomUUID();
  const source = {source_type:'MESSAGE',source_id:randomUUID(),text:'今天看了一本书。'};
  const room = {domain:'ROOM_REAL',speaker:{name:'阅读伙伴'},messages:[{actor:'USER',text:'请用一句话介绍阅读。'}]};
  const inputCheck = await providers.room.inputModerator(room,{accountId});
  if (!inputCheck.allowed || inputCheck.reviews.length) throw Error('ROOM_INPUT_NOT_APPROVED');
  for (const [kind,input] of [['chain',{turns:['窗台上有一本书。']}],['journal',{domain:'PRIVATE_REAL',sources:[source]}],['room',room]]) {
    const start = Date.now();
    const result = await providers[kind].generator(input);
    if (kind==='journal' ? !result.paragraphs?.length : !result.text?.trim()) throw Error('EMPTY_'+kind);
    const approved = await providers[kind].moderator(kind==='journal'?result:result.text,{accountId});
    if (!approved.allowed) throw Error('OUTPUT_NOT_APPROVED_'+kind);
    console.log(JSON.stringify({kind,generated:true,moderated:true,elapsed_ms:Date.now()-start}));
  }
}
verifyInteractionBindings(api('./interaction-src/providers/email-interaction-providers').createEmailInteractionProviders).catch(error => {
  console.error(error.code || error.name);
  process.exitCode=1;
});

