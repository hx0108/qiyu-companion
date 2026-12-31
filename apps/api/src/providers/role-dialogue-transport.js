'use strict';

const { DEFAULT_MODEL, DEFAULT_BASE_URL, QwenProviderError, parseCompanionReply } = require('./qwen-adapter');
const { verifiedStream, validUsage, validId, KIMI_MODEL } = require('./kimi-stream');
const endpoint = `${DEFAULT_BASE_URL}/chat/completions`;
const invalid = () => new QwenProviderError('ROLE_RESPONSE_UNVERIFIED','回复未通过服务校验，请稍后再试。');
const denied = () => new QwenProviderError('CHAT_DATA_SCOPE','当前请求不适用该对话服务。',422);

function useKimi(dialogueModel) {
  if (dialogueModel == null || dialogueModel === DEFAULT_MODEL) return false;
  if (dialogueModel !== KIMI_MODEL) throw Error('Unsupported role dialogue model');
  return true;
}

// Keep the shared renderer, access checks and memory receipts. The supplier
// route is a server decision and cannot be set by model output or profile data.
function roleTransport(fetchImpl, { settings=false, formal=false, qwenText=false }={}) {
  const model = settings||qwenText ? DEFAULT_MODEL : KIMI_MODEL;
  return async (url,init) => {
    const input = JSON.parse(init.body);
    if (url !== endpoint || init.method !== 'POST' || input.model !== DEFAULT_MODEL ||
        input.enable_thinking !== false || !Array.isArray(input.messages) ||
        input.messages.some(m=>typeof m?.content !== 'string') ||
        (input.stream && (!formal || settings || input.stream_options?.include_usage !== true))) throw denied();
    const request = {model, messages:input.messages, enable_thinking:false, stream:input.stream===true,
      ...(input.stream ? {stream_options:{include_usage:true}} : {response_format:{type:'json_object'}}),
      ...(settings||qwenText ? {max_tokens:settings?2048:384,preserve_thinking:false} :
        {max_completion_tokens:384, temperature:1, top_p:0.95})};
    const body = JSON.stringify(request);
    if (Buffer.byteLength(body)>96*1024) throw denied();
    // The generic adapter allows 80 s on streams. Keep one deadline for the
    // whole new-role supplier response, including headers and stalled bodies.
    const budget=formal&&qwenText?AbortSignal.timeout(10_000):null;
    const signal=budget&&init.signal?AbortSignal.any([budget,init.signal]):budget||init.signal;
    try {
      signal?.throwIfAborted();
      const response = await fetchImpl(url,{...init,body,signal,redirect:'error'});
      if (!response.ok) {
        await response.body?.cancel();
        throw new QwenProviderError('QWEN_UPSTREAM_REJECTED','对话服务暂时不可用。',502,{upstream_status:response.status});
      }
      if (request.stream) return verifiedStream(response,{signal,expectedModel:model,abortError:qwenText?invalid:undefined});
      const data = await response.json();
      signal?.throwIfAborted();
      const choice = data?.choices?.[0];
      const message = choice?.message;
      if (data?.error || data?.model !== model || !validId(data.id) || !validUsage(data.usage) ||
          !Array.isArray(data.choices) || data.choices.length!==1 || choice?.finish_reason!=='stop' ||
          message?.tool_calls || message?.function_call || message?.reasoning_content ||
          typeof message?.content!=='string' || !message.content.trim()) throw invalid();
      // Fail before the shared structured-reply adapter can issue an unmetered
      // schema retry. Creation owns its own separately reserved repair policy.
      if (formal) parseCompanionReply(message.content);
      return Response.json(data);
    } catch (error) {
      if (error instanceof QwenProviderError && error.code==='QWEN_UPSTREAM_REJECTED') throw error;
      if (init.signal?.aborted) throw new QwenProviderError('QWEN_ABORTED','对话请求已中止。',499);
      // An interrupted request can already be billable. Never implicitly retry.
      throw invalid();
    }
  };
}

module.exports={roleTransport,useKimi,denied,KIMI_MODEL};
