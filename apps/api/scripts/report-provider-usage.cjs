'use strict';

// Offline only. Read a bounded window of JSON Lines from stdin. Never echo log
// lines, receipt IDs, errors or arbitrary field names. Latency is per dispatch,
// not time to first token. Voice duration is reported separately.
const {createInterface}=require('node:readline');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const count=n=>Number.isSafeInteger(n)&&n>=0;
const voiceFields=['input_text_tokens','input_audio_tokens','cached_text_tokens',
  'cached_audio_tokens','output_text_tokens','output_audio_tokens'];

function project(row) {
  if(row.event==='realtime.call.closed') {
    const {duration_ms,usage_reports,usage_evidence,usage}=row;
    if(!count(duration_ms)||!count(usage_reports)||!['provider','multiple','unknown'].includes(usage_evidence)) return;
    const known=usage_reports===1&&usage_evidence==='provider'&&usage&&
      Object.keys(usage).length===voiceFields.length&&voiceFields.every(k=>count(usage[k]));
    const valid=known||(usage===null&&usage_evidence===(usage_reports>1?'multiple':'unknown'));
    return {channel:'voice',duration_ms,usage_reports,user_hangup:row.reason==='USER_HANGUP',
      invalid:!valid,usage:known?Object.fromEntries(voiceFields.map(k=>[k,usage[k]])):null};
  }
  const {scope,channel,stage,provider,outcome,latency_ms,evidence,input_tokens,output_tokens}=row;
  if(!['formal','realtime'].includes(scope)||!['COMPLETED','FAILED','FALLBACK','BLOCKED'].includes(outcome)||
    !count(latency_ms)) return;
  const base={scope,channel,stage,provider,outcome,latency_ms};
  if(channel==='moderation'&&['input','output','fragment'].includes(stage)&&
    ['tencent-tms','unknown'].includes(provider)&&evidence==='request') {
    const timeout=typeof row.timeout==='boolean'&&(!row.timeout||outcome==='FAILED')?row.timeout:null;
    return {...base,timeout};
  }
  if(channel!=='model'||!['sync','stream','repair','fallback'].includes(stage)||
    !['qwen','kimi','unknown'].includes(provider)||!['provider','partial','unknown'].includes(evidence)) return;
  const valid=evidence==='provider'?count(input_tokens)&&count(output_tokens):
    evidence==='partial'?(count(input_tokens)&&output_tokens===null)||(input_tokens===null&&count(output_tokens)):
    input_tokens===null&&output_tokens===null;
  return {...base,invalid:!valid,input_tokens:valid?input_tokens:null,output_tokens:valid?output_tokens:null};
}

function percentiles(samples) {
  samples.sort((a,b)=>a-b);
  const rank=p=>samples[Math.ceil(samples.length*p/100)-1];
  return {p50:rank(50),p95:rank(95)};
}

function attempts(events) {
  if(!events.length) return null;
  const outcomes={COMPLETED:0,FAILED:0,FALLBACK:0,BLOCKED:0};
  const summary={attempts:events.length,outcomes,latency_ms:percentiles(events.map(e=>e.latency_ms))};
  for(const e of events) outcomes[e.outcome]++;
  if(events[0].channel==='model') {
    let missing_input=0,missing_output=0,incomplete=0,input=0,output=0;
    for(const e of events) {
      if(e.input_tokens===null) missing_input++; else input+=e.input_tokens;
      if(e.output_tokens===null) missing_output++; else output+=e.output_tokens;
      if(e.input_tokens===null||e.output_tokens===null) incomplete++;
    }
    summary.tokens={missing_input,missing_output,incomplete_fraction:incomplete/events.length,
      known_input_tokens:missing_input<events.length&&count(input)?input:null,
      known_output_tokens:missing_output<events.length&&count(output)?output:null,
      overflow:!count(input)||!count(output)};
  } else {
    summary.timeout_unknown=events.filter(e=>e.timeout===null).length;
    summary.timeouts=summary.timeout_unknown===events.length?null:events.filter(e=>e.timeout).length;
  }
  return summary;
}

function voice(events) {
  if(!events.length) return null;
  const known=events.filter(e=>e.usage);
  const multiple=events.filter(e=>e.usage_reports>1).length;
  // Do not add cached tokens to other counters. The six provider fields have
  // separate meanings and are not a tariff or a confirmed bill.
  const sums=voiceFields.map(k=>[k,known.reduce((n,e)=>n+e.usage[k],0)]);
  const overflow=sums.some(([,n])=>!count(n));
  return {closed:events.length,user_hangups:events.filter(e=>e.user_hangup).length,
    duration_ms:percentiles(events.map(e=>e.duration_ms)),multiple,unknown:events.length-known.length-multiple,
    missing_fraction:(events.length-known.length)/events.length,overflow,
    known_tokens:known.length&&!overflow?Object.fromEntries(sums):null};
}

async function main() {
  const receipts=new Map();
  const rows={ignored:0,duplicates:0,conflicting_ids:0,invalid_evidence:0};
  for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
    if(line.length>16384) { rows.ignored++; continue; }
    let raw;
    try { raw=JSON.parse(line); } catch { rows.ignored++; continue; }
    const id=raw?.receipt_id;
    if(raw?.v!==1||!['qiyu.provider.usage','realtime.call.closed'].includes(raw.event)||
      typeof id!=='string'||!uuid.test(id)) { rows.ignored++; continue; }
    const event=project(raw);
    // Keep a tombstone even for malformed v1 events. A valid row reusing the
    // same ID must not become countable by changing the order of input lines.
    if(!receipts.has(id)) {
      if(!event) rows.ignored++;
      receipts.set(id,event);
    }
    else if(receipts.get(id)===null) rows.ignored++;
    else if(JSON.stringify(receipts.get(id))===JSON.stringify(event)) rows.duplicates++;
    else { receipts.set(id,null); rows.conflicting_ids++; }
  }
  const events=[...receipts.values()].filter(Boolean);
  const groups=new Map();
  for(const e of events) {
    if(e.invalid) rows.invalid_evidence++;
    if(e.channel==='voice') continue;
    const key=[e.scope,e.channel,e.stage,e.provider].join('/');
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(e);
  }
  const by_stage=Array.from(groups.values(),group=>{
    const {scope,channel,stage,provider}=group[0];
    return {scope,channel,stage,provider,...attempts(group)};
  });
  console.log(JSON.stringify({status:events.length?'observed':'no_data',billing:'unknown',
    accounting:'observed_only_do_not_add_reservations_or_legacy_metrics',rows,
    model:attempts(events.filter(e=>e.channel==='model')),
    moderation:attempts(events.filter(e=>e.channel==='moderation')),by_stage,
    voice:voice(events.filter(e=>e.channel==='voice'))}));
}

main().catch(()=>{
  process.exitCode=1;
  console.error('usage_report_failed');
});
