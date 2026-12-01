'use strict';
// One controlled synthetic turn. Do not retry an uncertain paid request.
const fs=require('node:fs'),path=require('node:path');
const {buildEnvironment}=require('./start-local-real-interactions');
const {createTencentTextModeratorFromEnvironment}=require('../src/providers/tencent-moderation-adapter');
const {createQwenRoomProvider}=require('../src/providers/qwen-room-provider');
async function runProbe(provider,{qwenOnly=false}={}){
 const input={domain:'ROOM_REAL',speaker:{name:'测试角色'},messages:[{actor:'USER',text:'你好，请简短介绍今天的天气话题。'}]},accountId='synthetic-room-verification';
 if(!qwenOnly){const inputResult=await provider.inputModerator(input,{accountId});if(inputResult.allowed!==true)throw Error('INPUT_NOT_ALLOWED');}
 const output=await provider.generator(input);if(typeof output.text!=='string'||!output.text.trim())throw Error('MODEL_OUTPUT_EMPTY');
 if(!qwenOnly){const outputResult=await provider.moderator(output.text,{accountId});if(outputResult.allowed!==true)throw Error('OUTPUT_NOT_ALLOWED');}
 return qwenOnly?{model:'nonempty'}:{input:'allowed',model:'nonempty',output:'allowed'};
}
async function main(){
 if(!process.argv.includes('--once'))throw Error('EXPLICIT_ONCE_REQUIRED');
 const qwenOnly=process.argv.includes('--qwen-only');
 const env=buildEnvironment(fs.readFileSync(path.resolve(__dirname,'../../..','.env'),'utf8'),undefined,{deepSeek:process.argv.includes('--deepseek')});
 const moderateText=qwenOnly?async()=>{throw Error('MODERATOR_NOT_USED');}:createTencentTextModeratorFromEnvironment(env);if(!moderateText)throw Error('MODERATOR_NOT_CONFIGURED');
 const provider=createQwenRoomProvider(env,{moderateText,diagnosticErrorCode:true});if(!provider)throw Error('ROOM_PROVIDER_NOT_CONFIGURED');
 process.stdout.write(JSON.stringify(await runProbe(provider,{qwenOnly}))+'\n');
}
function formatFailure(error){
 const code=typeof error?.code==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)?error.code:'ERROR';
 const status=error?.details?.upstream_status;
 const upstream=error?.details?.upstream_code;
 return 'ROOM_REAL_CHECK_FAILED '+code+(Number.isInteger(status)&&status>=100&&status<=599?' upstream_http_status='+status:'')+(require('../src/providers/qwen-safe-error').isSafeQwenErrorCode(upstream)?' upstream_code='+upstream:'');
}
if(require.main===module)main().catch(error=>{process.stderr.write(formatFailure(error)+'\n');process.exitCode=1;});
module.exports={formatFailure,runProbe};
