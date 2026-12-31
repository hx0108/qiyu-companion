'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEmailInteractionProviders } = require('../src/providers/email-interaction-providers');

test('email activities, journal and room use Bailian and preserve the moderation account', async () => {
  const requests = [];
  const owners = [];
  const providers = createEmailInteractionProviders({
    bailianKey:'fixture',
    moderateText:async ({accountId}) => { owners.push(accountId); return {decision:'PASS'}; },
    fetchImpl:async (url, init) => {
      requests.push({url,redirect:init.redirect});
      const journal = JSON.parse(init.body).messages.some(message=>message.content.includes('手记 JSON'));
      return Response.json({choices:[{message:{content:journal?'{"paragraphs":[{"text":"测试段落"}]}':'测试文本'}}],usage:{total_tokens:5}});
    }
  });
  for (const kind of ['chain','journal','room']) {
    const result = await providers[kind].generator(kind==='room'?{domain:'ROOM_REAL',speaker:{name:'角色'},messages:[]}:{});
    assert.deepEqual(await providers[kind].moderator(kind==='journal'?result:result.text,{accountId:'fixture-account'}),{allowed:true});
  }
  assert.deepEqual(owners,Array(3).fill('fixture-account'));
  assert.deepEqual(requests,Array(3).fill({url:'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',redirect:'error'}));
  assert.throws(()=>createEmailInteractionProviders({bailianKey:'fixture'}),/EMAIL_INTERACTION_BINDINGS_REQUIRED/);
});
