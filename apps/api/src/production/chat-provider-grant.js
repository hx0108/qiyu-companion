'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');
const { createHash } = require('node:crypto');

const version = 'deepseek-text-20261127';
const privateVersion = 'bailian-private-text-20261128';
const context = new AsyncLocalStorage();
// A positive grammar limits the initially reviewed scope. Unrecognized free text stays local.
const ordinary = /^(?:你好|早上好|晚上好|晚安|谢谢|一起散步吗|一起看看窗外的树吧|(?:我们)?(?:聊聊|说说|讲讲)(?:春天|夏天|秋天|冬天|音乐|电影|美食|天气|星空|大海|花草)|(?:给我|请)?(?:讲个|讲一个)(?:笑话|小故事))[。！？!?～~]?$/u;
function deny(message) {
  throw Object.assign(new Error(message), { status: 422, code: 'CHAT_DATA_SCOPE', expose: true });
}
function approvedText(text) {
  if (typeof text !== 'string' || !ordinary.test(text) || /[\r\n]/.test(text)) deny('这句话超出了当前可发送范围。可以试试“聊聊音乐”或“讲个小故事”。');
  return text;
}
const hash = text => createHash('sha256').update(text).digest();
function grantedText(text, notice) {
  if (notice === version) return approvedText(text);
  if (notice === privateVersion && typeof text === 'string' && text.trim() && text.length <= 2000) return text;
  deny('请核对消息及本次发送说明。');
}
async function issue(client, account, conversation, text, notice, privateEnabled = false) {
  if (notice !== version && !(privateEnabled && notice === privateVersion)) deny('请先阅读并确认本次发送说明。');
  const result = await client.query('INSERT INTO chat_provider_grants(account_id,conversation_id,notice_version,text_hash) VALUES ($1,$2,$3,$4) RETURNING grant_id', [account,conversation,notice,hash(grantedText(text, notice))]);
  return result.rows[0];
}
function binding(account, conversation, text, grant, attachments, notice = version) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(grant || '') || attachments.length) deny('请重新确认本次文字发送。');
  return {account,conversation,text:grantedText(text, notice),grant,notice};
}
async function verify(client, b) {
  if (!b) deny('本次发送缺少授权。');
  const found = await client.query('SELECT 1 FROM chat_provider_grants WHERE grant_id=$1 AND account_id=$2 AND conversation_id=$3 AND notice_version=$4 AND text_hash=$5 AND revoked_at IS NULL AND expires_at>clock_timestamp()', [b.grant,b.account,b.conversation,b.notice,hash(b.text)]);
  if (!found.rowCount) deny('本次授权已撤回或过期，请重新确认。');
}
async function claim(client, b) {
  const result = await client.query('UPDATE chat_provider_grants SET claimed_at=clock_timestamp() WHERE grant_id=$1 AND account_id=$2 AND conversation_id=$3 AND notice_version=$4 AND text_hash=$5 AND revoked_at IS NULL AND claimed_at IS NULL AND expires_at>clock_timestamp()', [b.grant,b.account,b.conversation,b.notice,hash(b.text)]);
  if (!result.rowCount) deny('本次授权已使用、撤回或过期。');
}
function guardedFetch(fetchImpl, check, model) {
  const send = async (url, init) => {
    const b = context.getStore();
    if (!b || b.notice !== version || url !== 'https://api.deepseek.com/chat/completions') deny('模型请求缺少有效授权。');
    const source = JSON.parse(init.body);
    if (source.model !== model || source.messages?.at(-1)?.content !== approvedText(b.text)) deny('模型请求与本次授权不一致。');
    const stream = source.stream === true;
    const instruction = stream ? '你是栖语的 AI 陪伴角色。请用简短中文回答。' : '你是栖语的 AI 陪伴角色。用中文回答，仅返回 JSON，格式为 {"schema_version":"companion_reply.v1","reply_text":"...","style_tags":["gentle"],"emotion":"calm","speech":{"eligible":false,"style":null},"image_suggestion":{"eligible":false,"scene_code":null},"world_state_patch_candidate":null,"reality_action_candidate":null}。';
    const body = {model, stream, messages:[{role:'system',content:instruction},{role:'user',content:b.text}], thinking:{type:'disabled'}, ...(stream ? {stream_options:{include_usage:true}} : {response_format:{type:'json_object'}})};
    await check(b);
    return fetchImpl(url,{method:'POST',headers:init.headers,signal:init.signal,redirect:'error',body:JSON.stringify(body)});
  };
  // This transport replaces the entire conversation body on every attempt.
  return Object.assign(send, { currentSentenceOnly: true });
}
module.exports = { version, privateVersion, context, issue, binding, claim, verify, guardedFetch };
