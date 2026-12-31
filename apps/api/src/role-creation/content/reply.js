'use strict';
const {assessSafety}=require('../../domain/safety-policy');
const {validateFields,cleanText,error}=require('./fields');
const {task,checkShape,malformed,forModel}=require('./provider');

const {dialogueGuide}=require('../response-style');
const instructions='本次为私密试聊或同句预览。开头的角色档案只作背景，接着对话回复最后一条用户消息。双方在远程打字，不能假装在现场、见过或触碰过对方。不读取或声称写入其他记忆。nickname 是对用户的称呼。即使对方重复说，也别重问已知情况。';
const format='前面的对话是历史记录。最终只输出一个 JSON 对象，必须保留 schema 和 lines 两个字段，固定结构为 {"schema":"reply-preview.v1","lines":["在这里填完整回复"]}。只替换数组中的字符串。无分析或旁白，单段上限 500 字。';

async function reply(options) {
  const text=cleanText(options.text,2000,'text');
  const stop=assessSafety(text);
  if (stop) throw error(422,'POLICY_BLOCKED',stop.text,{reason:stop.code});
  const history=options.history||[];
  if (!Array.isArray(history)) throw error(400,'VALIDATION_ERROR','试聊记录格式不正确');
  const recent=history.slice(-12).map(item=>{
    if (!['assistant','user'].includes(item?.role)) throw error(400,'VALIDATION_ERROR','试聊消息来源无效');
    return {role:item.role,content:cleanText(item.content,2000,'content')};
  });
  // A direct replay after tuning should demonstrate the current preference.
  // Omit only the trailing matching pairs from the private model context.
  if(options.replayAfterTune===true){
    while(recent.at(-1)?.role==='assistant' && recent.at(-2)?.role==='user' &&
      recent.at(-2).content===text) recent.splice(-2);
  }
  // Drop old pairs atomically. Never split a user message from its answer.
  while(recent.length&&JSON.stringify(recent).length>6000) recent.splice(0,recent[0].role==='user'?2:1);
  const profile=validateFields(options.fields,{partial:options.kind==='tune',readLegacy:options.formal===true});
  const fields=forModel(profile);
  // A catalog scene is also present in example_behaviors on some cards.
  // Keep distinct user examples while excluding canned scene answers.
  if(profile.scenes && fields.example_behaviors){
    fields.example_behaviors=fields.example_behaviors.filter(line=>!profile.scenes.includes(line));
    if(!fields.example_behaviors.length) delete fields.example_behaviors;
  }
  return task(options,[instructions,dialogueGuide(fields,text,recent),format].join('\n'),{fields,history:recent,user_text:text},raw=>{
    checkShape(raw,['schema','lines']);
    if(raw.schema!=='reply-preview.v1'||!Array.isArray(raw.lines)||raw.lines.length<1||raw.lines.length>2) throw malformed();
    return {reply:raw.lines.map(line=>cleanText(line,500,'lines')).join('\n')};
  },{dialogue:true});
}

module.exports={reply};
