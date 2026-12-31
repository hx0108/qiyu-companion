'use strict';
// Only called under the existing account lock and qiyu_app RLS scope.
// Lifecycle lives in 084. The private checkpoint never enters publicActivity().
async function loadStory(client,store,owner){
  const rows=async sql=>(await client.query(sql,[owner])).rows;
  const [access]=await rows('SELECT * FROM story_access WHERE account_id=$1');
  const profile={revision:Number(access?.revision||0),decision:access?.decision||'UNKNOWN',notice:access?.notice,
    receipts:access?.receipts||{},tombstones:access?.stopped||{},runs:{},commands:{}};
  store.storyProfiles=new Map([[owner,profile]]);
  for(const row of await rows(`SELECT a.payload_json,a.state,a.version,s.data FROM companion_activities a
      LEFT JOIN story_runs s ON s.activity_id=a.activity_id AND s.account_id=a.account_id
      WHERE a.account_id=$1 AND (s.activity_id IS NOT NULL OR a.state IN ('ACTIVE','PAUSED','READY'))
      ORDER BY a.created_at`)){
    const a={...row.payload_json,state:row.state,version:Number(row.version)};
    store.companionActivities.set(a.activity_id,a);
    if(row.data)profile.runs[a.activity_id]=row.data;
  }
  for(const row of await rows('SELECT command_id,receipt FROM story_commands WHERE account_id=$1 ORDER BY status DESC'))
    profile.commands[row.command_id]=row.receipt;
  for(const row of await rows(`SELECT m.message_id,m.payload_json,m.version FROM companion_activity_messages m
    JOIN story_runs s USING(activity_id,account_id) WHERE m.account_id=$1 AND m.payload_json->>'state'='COMMITTED'`))
    store.companionActivityMessages.set(row.message_id,{...row.payload_json,version:Number(row.version)});
  for(const row of await rows(`SELECT entry_id,payload_json,version FROM companion_journal_entries
    WHERE account_id=$1 AND payload_json ? 'story_run' AND state<>'DELETED'`))
    store.companionJournalEntries.set(row.entry_id,{...row.payload_json,version:Number(row.version)});
  const dates=[...new Set(Object.values(profile.commands).map(c=>c.reservation?.usage_date).filter(x=>x&&!store.dailyChatUsage.has(owner+':'+x)))];
  if(dates.length){
    const old=await client.query('SELECT *,usage_date::text AS day FROM daily_chat_usage WHERE account_id=$1 AND usage_date=ANY($2::date[]) FOR UPDATE',[owner,dates]);
    for(const row of old.rows)store.dailyChatUsage.set(owner+':'+row.day,{account_id:owner,usage_date:row.day,chat_rounds:Number(row.chat_rounds),billed_input_tokens:Number(row.billed_input_tokens),reserved_input_tokens:Number(row.reserved_input_tokens),updated_at:row.updated_at.toISOString()});
  }
  store.storyBaseline=structuredClone(profile);
}
const accessData=({revision,decision,notice,receipts,tombstones})=>[revision,decision,notice,receipts,tombstones];
const changed=(a,b)=>JSON.stringify(a)!==JSON.stringify(b);
async function saveStory(client,store,owner){
  const profile=store.storyProfiles.get(owner),before=store.storyBaseline;
  if(changed(accessData(profile),accessData(before)))await client.query(`INSERT INTO story_access(account_id,revision,decision,notice,receipts,stopped)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(account_id) DO UPDATE SET revision=excluded.revision,decision=excluded.decision,
    notice=excluded.notice,receipts=excluded.receipts,stopped=excluded.stopped`,[owner,...accessData(profile)]);
  for(const id of Object.keys(before.runs))if(!profile.runs[id])await client.query('DELETE FROM story_runs WHERE account_id=$1 AND activity_id=$2',[owner,id]);
  for(const r of Object.values(profile.runs))if(changed(before.runs[r.id],r))
    await client.query(`INSERT INTO story_runs(activity_id,account_id,character_id,root_id,expires_at,data)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(activity_id) DO UPDATE SET expires_at=excluded.expires_at,data=excluded.data`,
      [r.id,owner,r.char,r.root,new Date(r.expires),r]);
  for(const c of Object.values(profile.commands))if(changed(before.commands[c.command_id],c))
    await client.query(`INSERT INTO story_commands(command_id,account_id,activity_id,status,receipt)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(command_id) DO UPDATE SET status=excluded.status,receipt=excluded.receipt`,
      [c.command_id,owner,c.run_id,c.status,c]);
}
module.exports={loadStory,saveStory};
