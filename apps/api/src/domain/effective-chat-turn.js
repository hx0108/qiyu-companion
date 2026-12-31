'use strict';

const effectiveChatSource = Symbol('effectiveChatSource');
const effectiveChatStartedAt = Symbol('effectiveChatStartedAt');
const effectiveChatSessionKey = Symbol('effectiveChatSessionKey');

function markEffectiveChatTurn(userMessage, assistantMessage, startedAt = null, sessionKey = null) {
  if (userMessage?.actor !== 'USER' || assistantMessage?.actor !== 'ASSISTANT' ||
      !assistantMessage.ai_generated || !assistantMessage.text?.trim() ||
      userMessage.conversation_id !== assistantMessage.conversation_id) return;
  const text = userMessage.text?.replace(/[0-9#*]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200D\uFE0F\u{E0020}-\u{E007F}]/gu, '').trim();
  if (text) {
    assistantMessage[effectiveChatSource] = userMessage.message_id;
    if (startedAt !== null) assistantMessage[effectiveChatStartedAt] = startedAt;
    if (sessionKey !== null) assistantMessage[effectiveChatSessionKey] = sessionKey;
  }
}

module.exports = { effectiveChatSource, effectiveChatStartedAt, effectiveChatSessionKey, markEffectiveChatTurn };
