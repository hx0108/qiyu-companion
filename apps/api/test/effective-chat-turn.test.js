'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { effectiveChatSource, markEffectiveChatTurn } = require('../src/domain/effective-chat-turn');

test('终稿记录对应用户消息键，JSON 响应不暴露分析字段', () => {
  const source = { actor: 'USER', conversation_id: 'same', message_id: 'source', text: '👋 你好' };
  const reply = { actor: 'ASSISTANT', conversation_id: 'same', ai_generated: true, text: '你好' };
  markEffectiveChatTurn(source, reply);
  assert.equal(reply[effectiveChatSource], 'source');
  assert.deepEqual(JSON.parse(JSON.stringify(reply)), {
    actor: 'ASSISTANT', conversation_id: 'same', ai_generated: true, text: '你好'
  });
});

test('纯表情、空消息、安全替代和跨会话回复均不形成有效轮', () => {
  const source = { actor: 'USER', conversation_id: 'same', message_id: 'source', text: '你好' };
  const reply = { actor: 'ASSISTANT', conversation_id: 'same', ai_generated: true, text: '你好' };
  for (const [userFields, replyFields] of [
    [{ text: ' 👨‍👩‍👧‍👦 🇨🇳 1️⃣ 👍🏽 ' }, {}],
    [{ text: ' ' }, {}],
    [{ text: '' }, {}],
    [{}, { ai_generated: false }],
    [{}, { conversation_id: 'other' }],
    [{}, { text: '' }]
  ]) {
    const candidate = { ...reply, ...replyFields };
    markEffectiveChatTurn({ ...source, ...userFields }, candidate);
    assert.equal(candidate[effectiveChatSource], undefined);
  }
});
