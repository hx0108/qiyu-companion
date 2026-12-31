'use strict';
const { QwenAdapter } = require('./qwen-adapter');
const { interactionProvidersForAdapter } = require('./qwen-interaction-provider');
const { roomProviderForAdapter } = require('./qwen-room-provider');

// The signed-in companion sends private interaction context to its Bailian binding.
function createEmailInteractionProviders({ bailianKey, moderateText, fetchImpl = globalThis.fetch }) {
  if (!bailianKey?.trim() || typeof moderateText !== 'function') {
    throw new Error('EMAIL_INTERACTION_BINDINGS_REQUIRED');
  }
  const adapter = new QwenAdapter({
    apiKey: bailianKey, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    fetchImpl: (url, init) => fetchImpl(url, {...init, redirect:'error'})
  });
  return { ...interactionProvidersForAdapter(adapter, moderateText), room: roomProviderForAdapter(adapter, moderateText) };
}
module.exports = { createEmailInteractionProviders };
