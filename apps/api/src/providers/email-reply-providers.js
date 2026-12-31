'use strict';

const { createQwenReplyGenerator, createQwenStreamingReplyGenerator } = require('./qwen-adapter');
const { roleTransport, useKimi, denied, KIMI_MODEL } = require('./role-dialogue-transport');
const { modelTransport } = require('../domain/chat-usage');
const grant = Symbol.for('qiyu.role-creation.kimi-granted');

// This binding intentionally ignores general-purpose model/base URL overrides.
// A role's text grant covers neither images nor unrelated extraction jobs.
function emailReplyProviders(env,roleCreation,{fetchImpl=globalThis.fetch}={}) {
  const model={QIYU_LLM_PROVIDER:'qwen',QWEN_API_KEY:env.QWEN_API_KEY};
  const qwen = modelTransport(fetchImpl,'qwen');
  const sync=createQwenReplyGenerator(model,{fetchImpl:qwen});
  const stream=createQwenStreamingReplyGenerator(model,{fetchImpl:qwen});
  const strict={fetchImpl:roleTransport(qwen,{formal:true,qwenText:true})};
  const qwenSync=createQwenReplyGenerator(model,strict);
  const qwenStream=createQwenStreamingReplyGenerator(model,strict);
  const enabled=useKimi(roleCreation?.dialogueModel);
  const dialogue=enabled && {fetchImpl:roleTransport(modelTransport(fetchImpl,'kimi'),{formal:true})};
  const kimiSync=enabled && createQwenReplyGenerator(model,dialogue);
  const kimiStream=enabled && createQwenStreamingReplyGenerator(model,dialogue);

  function route(context) {
    const granted=context?.[grant];
    const strictQwen=context?.[Symbol.for('qiyu.role-creation.qwen-text')];
    if(strictQwen!==undefined){
      if(strictQwen!==true||granted===true||context.ooc_repair||context.context_images?.length||
         context.room_context||context.interaction_journal) throw denied();
      return 'qwen';
    }
    if (granted===undefined || granted===false) return 'legacy';
    // A semantic repair is another paid completion. The persona guard is
    // responsible for its fixed, non-AI response when repair is disallowed.
    if (granted!==true || !enabled || context.ooc_repair || !context.role_style || context.context_images?.length ||
        context.room_context || context.interaction_journal || context.memory_consolidation ||
        context.automatic_memory_extraction || context.life_event_extraction || context.summary_request ||
        context[Symbol.for('qiyu.role-creation.prompt')]) throw denied();
    return 'kimi';
  }
  // The shared stream decoder uses the renderer's model label. Only the
  // transport that verifies every frame may supply a Kimi completion.
  function verified(reply) {
    if (!reply.ai_generated) throw denied();
    return {...reply,provider:'kimi',model_version:KIMI_MODEL,
      disclaimer:'这是由 Kimi K3 生成的 AI 内容，不代表真人或专业意见。'};
  }
  const replyGenerator=Object.assign(async (text,context)=>{
    const target=route(context);
    if(target==='kimi')return verified(await kimiSync(text,context));
    return (target==='qwen'?qwenSync:sync)(text,context);
  },sync);
  const streamingReplyGenerator={
    async generateStream(text,context,fragment,signal) {
      const target=route(context);
      if(target==='kimi')return verified(await kimiStream.generateStream(text,context,fragment,signal));
      return (target==='qwen'?qwenStream:stream).generateStream(text,context,fragment,signal);
    }
  };
  return {replyGenerator,streamingReplyGenerator};
}
module.exports={emailReplyProviders};
