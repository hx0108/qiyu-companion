'use strict';
// Run in the network namespace of the disconnected restore rehearsal database.
const {createRequire}=require('node:module');
const api=createRequire('/app/apps/api/package.json');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {Pool}=api('pg');
const {createProductionEmailAuth}=api('./src/production/email-auth-server');
const {createEmailSessionReader}=api('./src/production/email-session-reader');
const {createApp}=api('./src/app');
const {PostgresStore}=api('./src/persistence/postgres-store');
async function run(){
  const pools=[];
  const db=user=>{
    const pool=new Pool({user,host:'127.0.0.1',database:'qiyu_restore_check',connectionTimeoutMillis:5000});
    pools.push(pool);return pool;
  };
  const servers=[];
  const listen=async s=>{servers.push(s);await new Promise((ok,fail)=>s.once('error',fail).listen(0,'127.0.0.1',ok));return 'http://127.0.0.1:'+s.address().port+'/api/v1/';};
  try{
    let delivered,token;
    const auth=await listen(await createProductionEmailAuth({pool:db('restore_mailer'),key:randomBytes(32).toString('hex'),delivery:async m=>{delivered=m.code;}}));
    async function request(root,path,body,status=200) {
      const r=await fetch(root+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','idempotency-key':randomUUID(),...(token?{authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});
      const data=await r.json();assert.equal(r.status,status,path+': '+(data.error?.code||''));return data;
    }
    const email='restore-'+randomUUID()+'@example.com';
    const ch=await request(auth,'auth/email-challenges',{email});
    const session=await request(auth,'auth/email-sessions',{email,challenge_id:ch.challenge_id,code:delivered},201);
    token=session.tokens.access_token;
    const store=new PostgresStore({pool:db('restore_business')});
    const reader=await createEmailSessionReader(db('restore_reader'));
    const boot=()=>listen(createApp({store,emailSessionReader:reader,publicRequestPolicy:()=>true,publicProfile:'email-companion'}));
    const first=await boot();
    for(const n of (await request(first,'home-bootstrap')).notices) await request(first,'required-notices/'+n.notice_id+'/displayed',{notice_version:n.notice_version});
    await request(first,'age/declarations',{date_of_birth:'1992-02-29'});
    const roles=[];
    for(const name of ['A','B','C']){
      const {character}=await request(first,'characters',{name},201);
      const {conversation}=await request(first,'conversations',{character_id:character.character_id},201);
      roles.push([character.character_id,conversation.conversation_id]);
    }
    await new Promise(done=>servers.pop().close(done));
    process.env.QIYU_THREE_CHARACTER_EMAIL_ROLLOUT='disabled';
    const rollback=await boot();
    for(const [id,chat] of roles){
      const result=await request(rollback,'home-bootstrap?character_id='+id);
      assert.equal(result.characters.length,3);
      assert.equal(result.character.character_id,id);
      assert.equal(result.conversation.conversation_id,chat);
    }
    console.log('PASS isolated OTP session, three independent roles and chats, restart with creation disabled, all three selections retained');
  }finally{await Promise.all(servers.map(s=>new Promise(done=>s.close(done))));await Promise.all(pools.map(p=>p.end()));}
}
run().catch(err=>{console.error(err.message);process.exitCode=1;});
