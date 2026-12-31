'use strict';
// Explicit local, disposable development launch. Existing deployment config is
// never inherited; requests can incur provider charges after the user acts.
const fs=require('node:fs');
const path=require('node:path');
const {parseEnv}=require('node:util');
const {spawn}=require('node:child_process');
const root=path.resolve(__dirname,'../../..');
const keys=['QWEN_API_KEY','DASHSCOPE_API_KEY','QWEN_BASE_URL','DASHSCOPE_BASE_URL','TENCENT_SECRET_ID','TENCENT_SECRET_KEY','TENCENT_TEXT_MODERATION_BIZ_TYPE','TENCENT_REGION'];
function buildEnvironment(contents,port='4319', { deepSeek = false } = {}){
 if(!['4319','4320','4321','4322','4325'].includes(String(port)))throw Error('LOCAL_PORT_INVALID');
 const source=parseEnv(contents),env={};
 for(const key of keys)if(source[key])env[key]=source[key];
 if (deepSeek) {
   if (!source.DEEPSEEK_API_KEY?.trim()) throw Error('DEEPSEEK_API_KEY_REQUIRED');
   env.QWEN_API_KEY = source.DEEPSEEK_API_KEY;
   env.QWEN_BASE_URL = 'https://api.deepseek.com';
   delete env.DASHSCOPE_API_KEY;
   delete env.DASHSCOPE_BASE_URL;
 }
 Object.assign(env,{NODE_ENV:'development',HOST:'127.0.0.1',PORT:'4319',QIYU_PERSISTENCE:'memory',QIYU_LLM_PROVIDER:'qwen',QIYU_TEXT_MODERATION_PROVIDER:'tencent',QIYU_ROOM_QWEN_ENABLED:'true',QIYU_INTERACTION_QWEN_ENABLED:'true',QIYU_ROOMS:'enabled',QIYU_JOURNAL:'enabled',QIYU_ACTIVITIES:'enabled',QIYU_CHARACTER_LIFECYCLE:'enabled',QIYU_THREE_CHARACTERS:'enabled',QIYU_THREE_CHARACTER_ACCOUNTS:'acct_dev_alice'});
 env.PORT=String(port);
 for(const name of ['SystemRoot','WINDIR','PATH','Path','TEMP','TMP'])if(process.env[name])env[name]=process.env[name];
 return env;
}
if(require.main===module){
 if(!process.argv.includes('--start')){console.error('Explicit --start required');process.exitCode=2;}
 else {
  try{
   const port = ['4319','4320','4321','4322','4325'].find(value => process.argv.includes(`--port-${value}`)) || '4325';
   const env=buildEnvironment(fs.readFileSync(path.join(root,'.env'),'utf8'),port,{deepSeek:true});
   const missing=[];if(!env.QWEN_API_KEY&&!env.DASHSCOPE_API_KEY)missing.push('QWEN_API_KEY');
   for(const key of ['TENCENT_SECRET_ID','TENCENT_SECRET_KEY','TENCENT_TEXT_MODERATION_BIZ_TYPE'])if(!env[key])missing.push(key);
   if(missing.length){console.error('Missing configuration: '+missing.join(', '));process.exitCode=2;}
   else {const child=spawn(process.execPath,[path.join(root,'apps/api/src/server.js')],{env,stdio:'inherit',windowsHide:true});child.on('error',()=>{console.error('Local server failed to start');process.exitCode=1;});child.on('exit',code=>{process.exitCode=code??1;});}
  }catch{console.error('Cannot read local development configuration');process.exitCode=2;}
 }
}
module.exports={buildEnvironment};
