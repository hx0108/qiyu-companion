'use strict';
// Read-only diagnostics: never print values, connect, or call providers.
function check(env) {
 const missing=[];
 if(env.NODE_ENV!=='development')missing.push('NODE_ENV=development');
 if(env.QIYU_TRIAL_AUTH==='invite')missing.push('QIYU_TRIAL_AUTH must not be invite');
 if(env.QIYU_LLM_PROVIDER!=='qwen')missing.push('QIYU_LLM_PROVIDER=qwen');
 if(!String(env.QWEN_API_KEY||env.DASHSCOPE_API_KEY||'').trim())missing.push('QWEN_API_KEY or DASHSCOPE_API_KEY');
 if(env.QIYU_TEXT_MODERATION_PROVIDER!=='tencent')missing.push('QIYU_TEXT_MODERATION_PROVIDER=tencent');
 for(const key of ['TENCENT_SECRET_ID','TENCENT_SECRET_KEY','TENCENT_TEXT_MODERATION_BIZ_TYPE'])if(!String(env[key]||'').trim())missing.push(key);
 const features={
  room: [...missing,...(env.QIYU_ROOM_QWEN_ENABLED==='true'?[]:['QIYU_ROOM_QWEN_ENABLED=true']),...(env.QIYU_ROOMS==='enabled'?[]:['QIYU_ROOMS=enabled'])],
  journal: [...missing,...(env.QIYU_INTERACTION_QWEN_ENABLED==='true'?[]:['QIYU_INTERACTION_QWEN_ENABLED=true']),...(env.QIYU_JOURNAL==='enabled'?[]:['QIYU_JOURNAL=enabled'])],
  chain: [...missing,...(env.QIYU_INTERACTION_QWEN_ENABLED==='true'?[]:['QIYU_INTERACTION_QWEN_ENABLED=true']),...(env.QIYU_ACTIVITIES==='enabled'?[]:['QIYU_ACTIVITIES=enabled'])]
 };
 return {missing,roomEnabled:env.QIYU_ROOM_QWEN_ENABLED==='true',interactionEnabled:env.QIYU_INTERACTION_QWEN_ENABLED==='true',features};
}
if(require.main===module){const result=check(process.env);process.stdout.write(JSON.stringify(result,null,2)+'\n');if(Object.values(result.features).some(items=>items.length))process.exitCode=1;}
module.exports={check};
