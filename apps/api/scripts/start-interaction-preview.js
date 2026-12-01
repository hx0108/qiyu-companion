'use strict';

// Explicit disposable synthetic preview. Never loads environment provider keys,
// production persistence, microphones or external generation services.
const { createApp } = require('../src/app');
async function startInteractionPreview({ port = 4315, host = '127.0.0.1' } = {}) {
  if (!/^(127\.0\.0\.1|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})$/.test(host)) {
    throw new Error('INTERACTION_PREVIEW_PRIVATE_HOST_REQUIRED');
  }
  process.env.QIYU_ACTIVITIES = 'enabled';
  process.env.QIYU_JOURNAL = 'enabled';
  process.env.QIYU_ROOMS = 'enabled';
  process.env.QIYU_CHARACTER_LIFECYCLE = 'enabled';
  process.env.QIYU_THREE_CHARACTERS = 'enabled';
  process.env.QIYU_THREE_CHARACTER_ACCOUNTS = 'acct_dev_alice';
  const moderator = async () => ({ allowed: true }); // Synthetic fixture, not content review evidence.
  const server = createApp({ interactionProviders: {
    journal: {
      generator: async input => input.sources.slice(0, 3).map(source => {
        const roomCharacter = source.source_type === 'ROOM_MESSAGE' && source.actor !== 'USER';
        return {
          kind: roomCharacter ? 'REFLECTION' : 'FACT',
          text: roomCharacter ? '感受：我想记下这次房间里的交流。' : source.text.slice(0, 150),
          source_keys: [`${source.source_type}:${source.source_id}`]
        };
      }),
      moderator
    },
    chain: { generator: async () => ({ text:'他们把信小心收好，决定先问问书店的主人。',usage:{input_tokens:10} }), moderator },
    roomSummary: { generator: async input => ({text:'本地合成房间摘要：'+input.messages.map(m=>m.text).join('；').slice(0,500),usage:{input_tokens:10}}), moderator },
    room: { generator: async input => ({ text:`我是${input.speaker.name}，这是一条本地合成体验回复。我们可以一起聊聊周末的安排。`,usage:{input_tokens:10} }), moderator }
  } });
  await new Promise((resolve,reject) => { server.once('error',reject);server.listen(port,host,resolve); });
  const origin=`http://${host}:${server.address().port}`;
  let sequence=0;
  const api=async(path,body)=>{
    const response=await fetch(`${origin}/api/v1${path}`,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':`preview-${++sequence}`},body:body?JSON.stringify(body):undefined});
    const result=await response.json();if(!response.ok)throw new Error(`SYNTHETIC_SETUP_FAILED ${path} ${response.status} ${result.error?.code || 'UNKNOWN'}`);return result;
  };
  try {
    for(const notice of (await api('/required-notices')).notices)await api(`/required-notices/${notice.notice_id}/displayed`,{notice_version:notice.notice_version});
    await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
    for(const name of ['林默','沈知遥','许星澄']) {
      const {character}=await api('/characters',{name});
      const {conversation}=await api('/conversations',{character_id:character.character_id});
      await api(`/conversations/${conversation.conversation_id}/messages`,{content:{text:'今天去了公园散步，看到了一棵开花的树。'}});
    }
    return {server,origin};
  } catch(error) {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));throw error;}
}
if(require.main===module)startInteractionPreview().then(({origin})=>{
  process.stdout.write(`Interaction preview: ${origin}\nSynthetic data and fixture generators only; no paid provider, no durable database.\n`);
}).catch(()=>{process.stderr.write('INTERACTION_PREVIEW_FAILED\n');process.exitCode=1;});
module.exports={startInteractionPreview};

