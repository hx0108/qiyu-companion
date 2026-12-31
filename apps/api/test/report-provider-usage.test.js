'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {resolve}=require('node:path');
const script=resolve(__dirname,'../scripts/report-provider-usage.cjs');
const privateText='NEVER_SHOW_ACCOUNT_OR_PROMPT';
function report(...rows) {
  const input=rows.map(r=>typeof r==='string'?r:JSON.stringify(r)).join('\n');
  const proc=spawnSync(process.execPath,[script],{input,encoding:'utf8',timeout:10000});
  assert.equal(proc.status,0,proc.stderr.slice(0,200));
  assert.equal(proc.stderr,'');
  assert.ok(!proc.stdout.includes(privateText));
  for(const row of rows)if(row.receipt_id)assert.ok(!proc.stdout.includes(row.receipt_id));
  return JSON.parse(proc.stdout);
}
function model(overrides={}) {
  return {event:'qiyu.provider.usage',v:1,receipt_id:randomUUID(),scope:'formal',channel:'model',
    stage:'stream',provider:'qwen',outcome:'COMPLETED',latency_ms:40,
    evidence:'provider',input_tokens:17,output_tokens:5,...overrides};
}
const six={input_text_tokens:12,input_audio_tokens:6,cached_text_tokens:1,
  cached_audio_tokens:2,output_text_tokens:4,output_audio_tokens:5};
function voice(overrides={}) {
  return {event:'realtime.call.closed',v:1,receipt_id:randomUUID(),reason:'USER_HANGUP',
    completed_rounds:2,duration_ms:5000,input_bytes:1000,output_bytes:501,
    usage_reports:1,usage_evidence:'provider',usage:six,...overrides};
}

test('empty, invalid or legacy input supplies no evidence of zero consumption',()=>{
  for (const out of [report(),report(privateText,'{',{event:'realtime.call.closed',reason:'USER_HANGUP'},
    {event:'operation_metrics',unknown:privateText},model({receipt_id:null}),model({v:2}))]) {
    assert.equal(out.status,'no_data');
    assert.equal(out.model,null);
    assert.equal(out.moderation,null);
    assert.equal(out.voice,null);
    assert.equal(out.billing,'unknown');
    assert.equal(out.accounting,'observed_only_do_not_add_reservations_or_legacy_metrics');
  }
});

test('attempts retain failures, fallbacks, nearest-rank latency and separate receipt coverage by direction',()=>{
  const rows=Array.from({length:20},(_,i)=>model({latency_ms:i+1}));
  rows[0]=model({stage:'fallback',latency_ms:1,input_tokens:0,output_tokens:0});
  rows[1]=model({latency_ms:2,outcome:'FAILED',evidence:'unknown',input_tokens:null,output_tokens:null});
  rows[2]=model({stage:'repair',latency_ms:3,evidence:'partial',input_tokens:8,output_tokens:null});
  const out=report(...rows,rows[0]);
  assert.equal(out.status,'observed');
  assert.equal(out.model.attempts,20);
  assert.equal(out.model.outcomes.COMPLETED,19);
  assert.equal(out.model.outcomes.FAILED,1);
  assert.equal(out.model.latency_ms.p50,10);
  assert.equal(out.model.latency_ms.p95,19);
  assert.equal(out.model.tokens.known_input_tokens,17*17+8);
  assert.equal(out.model.tokens.known_output_tokens,17*5);
  assert.equal(out.model.tokens.incomplete_fraction,0.1);
  assert.equal(out.model.tokens.missing_input,1);
  assert.equal(out.model.tokens.missing_output,2);
  assert.equal(out.rows.duplicates,1);
  assert.equal(out.by_stage.find(g=>g.stage==='fallback').tokens.known_output_tokens,0);
  assert.equal(out.by_stage.find(g=>g.stage==='repair').tokens.known_output_tokens,null);
});

test('same ID with conflicting payloads is never counted and arbitrary data is never reflected',()=>{
  const source=model();
  const out=report(source,{...source,output_tokens:7},source,model({stage:privateText}),
    model({scope:privateText}),model({provider:privateText}),model({outcome:privateText}),
    model({channel:privateText}),model({evidence:privateText,input_tokens:'1'}),
    model({user_id:privateText,malformed:privateText}),voice({reason:privateText,provider_diagnostic:privateText}));
  assert.equal(out.rows.conflicting_ids,1);
  assert.equal(out.model.attempts,1);
  assert.equal(out.model.tokens.known_output_tokens,5);
});

test('different event types or a malformed v1 event with the same receipt exclude that receipt in either order',()=>{
  const source=model();
  const bad={...source,stage:privateText};
  for(const out of [report(source,bad),report(bad,source),report(source,voice({receipt_id:source.receipt_id}))]) {
    assert.equal(out.status,'no_data');
    assert.equal(out.rows.conflicting_ids,1);
  }
});

test('moderation uses outcomes without fabricating tokens, missing model data is unknown',()=>{
  const event=model({channel:'moderation',scope:'realtime',provider:'tencent-tms',stage:'output',
    outcome:'BLOCKED',evidence:'request',input_tokens:null,output_tokens:null});
  const result=report(event,{...event,receipt_id:randomUUID(),scope:'formal',stage:'fragment',outcome:'FAILED'},
    model({evidence:'unknown',input_tokens:null,output_tokens:null,outcome:'FAILED'}));
  assert.equal(result.moderation.attempts,2);
  assert.equal(result.moderation.outcomes.BLOCKED,1);
  assert.equal(result.moderation.outcomes.FAILED,1);
  assert.equal(result.moderation.timeouts,null);
  assert.equal(result.moderation.timeout_unknown,2);
  assert.equal(result.moderation.tokens,undefined);
  assert.equal(result.model.tokens.known_input_tokens,null);
  assert.equal(result.model.tokens.known_output_tokens,null);
  assert.equal(result.model.tokens.incomplete_fraction,1);
});

test('review timeouts count only explicit flags and distinguish zero from missing coverage per stage',()=>{
  const review=overrides=>model({channel:'moderation',provider:'tencent-tms',stage:'fragment',
    outcome:'FAILED',evidence:'request',input_tokens:null,output_tokens:null,...overrides});
  const failed=review({timeout:true});
  const out=report(failed,failed,review({timeout:false}),review({timeout:privateText}),review({}),
    review({stage:'output',timeout:false,outcome:'COMPLETED'}),model({timeout:true}));
  assert.equal(out.moderation.timeouts,1);
  assert.equal(out.moderation.timeout_unknown,2);
  assert.equal(out.moderation.attempts,5);
  assert.equal(out.by_stage.find(g=>g.stage==='fragment').timeouts,1);
  assert.equal(out.by_stage.find(g=>g.stage==='output').timeouts,0);
  assert.equal(out.model.timeouts,undefined);
});

test('only one complete six-field voice receipt can contribute, repeated or missing reports remain unresolved',()=>{
  const known=voice();
  const none=voice({usage_reports:0,usage_evidence:'unknown',usage:null});
  const multi=voice({usage_reports:3,usage_evidence:'multiple',usage:null});
  const invalid=voice({usage_reports:1,usage_evidence:'unknown',usage:null});
  const out=report(known,known,none,multi,invalid);
  assert.equal(out.voice.closed,4);
  assert.equal(out.voice.duration_ms.p95,5000);
  assert.equal(out.voice.unknown,2);
  assert.equal(out.voice.multiple,1);
  assert.equal(out.voice.missing_fraction,0.75);
  assert.deepEqual(out.voice.known_tokens,six);
  assert.equal(report(none,multi).voice.known_tokens,null);
  assert.equal(report(voice({usage_reports:3})).voice.known_tokens,null);
});

test('invalid evidence cannot make zeros, overflow or duplicate cached counts into billable totals',()=>{
  const out=report(model({input_tokens:0,output_tokens:0,evidence:'unknown'}),
    model({input_tokens:-1}),model({output_tokens:1.5}),model({input_tokens:0,output_tokens:0,latency_ms:privateText}),
    voice({usage:{...six,input_audio_tokens:null}}),voice({usage:{...six,input_audio_tokens:-1}}));
  assert.equal(out.model.tokens.known_input_tokens,null);
  assert.equal(out.model.tokens.known_output_tokens,null);
  assert.equal(out.voice.known_tokens,null);
  assert.equal(out.rows.invalid_evidence,5);
  const overflow=report(model({input_tokens:Number.MAX_SAFE_INTEGER}),model({input_tokens:1}));
  assert.equal(overflow.model.tokens.known_input_tokens,null);
  assert.equal(overflow.model.tokens.overflow,true);
  const audioOverflow=report(voice({usage:{...six,input_audio_tokens:Number.MAX_SAFE_INTEGER}}),voice());
  assert.equal(audioOverflow.voice.known_tokens,null);
  assert.equal(audioOverflow.voice.overflow,true);
});
