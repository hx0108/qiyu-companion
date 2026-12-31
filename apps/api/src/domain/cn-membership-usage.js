'use strict';

const { randomUUID } = require('node:crypto');
const { usageDate } = require('./daily-chat-usage');

const limits = {
  FREE:   { IMAGE:1, READING:3, ROOM:10, STORY:3, VOICE:120 },
  MEMBER: { IMAGE:5, READING:20, ROOM:90, STORY:20, VOICE:1200 }
};
const labels = { IMAGE:'今日图片消息', READING:'今日语音朗读', ROOM:'本期小客厅回复', STORY:'本期剧场开局', VOICE:'实时语音通话' };
const field = kind => kind==='VOICE' ? 'voice_seconds' : kind.toLowerCase();
const invalid = code => Object.assign(new Error(code), {code, status:409});

function policy(store) {
  const plan = store.cnMembership;
  if (!plan) return null;
  if (!store.client || plan.accountId !== store.accountId || !Object.hasOwn(limits,plan.tier) ||
      !(Date.parse(plan.periodEnd)>Date.parse(plan.periodStart))) throw invalid('CN_MEMBERSHIP_SCOPE_INVALID');
  const day = usageDate(new Date());
  const cycle = plan.tier + ':' + new Date(plan.periodStart).toISOString();
  // Day limits survive purchases. The free voice sample does not renew.
  return { plan, cap:limits[plan.tier], windows:{
    IMAGE:day, READING:day, ROOM:cycle, STORY:cycle, VOICE:plan.tier==='FREE' ? 'once' : cycle
  }};
}

async function totals(store, {cap,windows}) {
  const {rows} = await store.client.query(
    `SELECT kind,window_key,sum(units)::int AS used FROM cn_membership_usage
       WHERE account_id=$1 AND window_key=ANY($2::text[]) AND (state='SETTLED' OR held_until>clock_timestamp())
       GROUP BY kind,window_key`, [store.accountId,[...new Set(Object.values(windows))]]);
  const result = {};
  for (const [kind,limit] of Object.entries(cap)) {
    const used = rows.find(row=>row.kind===kind && row.window_key===windows[kind])?.used ?? 0;
    result[field(kind)] = {used,limit};
  }
  return result;
}

async function readUsage(store) {
  const current = policy(store);
  return current ? totals(store,current) : null;
}

function exhausted(kind) {
  return Object.assign(new Error(labels[kind]+'额度已用完。'),{
    code:'CN_MEMBERSHIP_QUOTA_EXCEEDED',status:409,expose:true,details:{kind}
  });
}

async function requireQuota(store,kind,current=policy(store)) {
  if (!current) return;
  if (!Object.hasOwn(current.cap,kind)) throw invalid('CN_MEMBERSHIP_SCOPE_INVALID');
  const {limit,used} = (await totals(store,current))[field(kind)];
  if (limit<=used) throw exhausted(kind);
  return limit-used;
}

// All admissions run under PostgresStore's existing per-account FOR UPDATE lock.
// The enclosing transaction also persists the corresponding idempotency record.
async function charge(store,kind,hold,maxSeconds) {
  const current = policy(store);
  if (!current) return null;
  const left = await requireQuota(store,kind,current);
  const units = kind==='VOICE' ? Math.min(left,maxSeconds) : 1;
  if (!Number.isSafeInteger(units) || units<1) throw exhausted(kind);
  const id = randomUUID();
  const ttl = kind==='VOICE' ? units+60 : 120;
  await store.client.query(
    `INSERT INTO cn_membership_usage(account_id,receipt_id,kind,window_key,units,state,held_until)
       VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+make_interval(secs=>$7))`,
    [store.accountId,id,kind,current.windows[kind],units,hold?'HELD':'SETTLED',ttl]);
  return {id,accountId:store.accountId,units};
}

const consumeQuota = (store,kind) => charge(store,kind,false);
const reserveQuota = (store,kind) => charge(store,kind,true);

async function settleQuota(store,ticket,used) {
  if (!ticket) return;
  if (!store.client || ticket.accountId!==store.accountId || !Number.isSafeInteger(used) || used<0 || used>ticket.units) {
    throw invalid('CN_MEMBERSHIP_RECEIPT_INVALID');
  }
  // A late worker may release its own hold, never charge a second time or
  // restore an expired hold after another request has spent that quota.
  const result = await store.client.query(
    `UPDATE cn_membership_usage SET state='SETTLED',units=$3
       WHERE account_id=$1 AND receipt_id=$2 AND
         ((state='HELD' AND units>=$3 AND ($3=0 OR held_until>clock_timestamp())) OR
          (state='SETTLED' AND units=$3))`, [ticket.accountId,ticket.id,used]);
  if (result.rowCount!==1) throw invalid('CN_MEMBERSHIP_RECEIPT_INVALID');
}

async function reserveVoice(store,maximumMs) {
  if (!store.cnMembership) return null;
  // The one-time sample is not tied to the free monthly counters. A member
  // session must end before the paid period expires.
  const availableMs = store.cnMembership.tier==='FREE' ? maximumMs :
    Math.min(maximumMs, Date.parse(store.cnMembership.periodEnd)-Date.now());
  const ticket = await charge(store,'VOICE',true,Math.floor(availableMs/1000));
  return {...ticket,maxDurationMs:ticket.units*1000,preview:store.cnMembership.tier==='FREE'};
}

async function settleVoice(store,ticket,elapsedMs) {
  if (!ticket) return;
  const used = elapsedMs<=0 ? 0 : ticket.preview ? ticket.units : Math.min(ticket.units,Math.ceil(elapsedMs/1000));
  await settleQuota(store,ticket,used);
}

// A long room reply is synthesized in segments. One successful segment entitles
// the user to its immediate successor once, never to arbitrary free synthesis.
async function reserveReading(store,segment) {
  const current = policy(store);
  if (!current) return null;
  if (segment) {
    const {rows} = await store.client.query(
      `UPDATE cn_membership_usage SET next_segment=NULL WHERE account_id=$1 AND receipt_id=(
         SELECT receipt_id FROM cn_membership_usage WHERE account_id=$1 AND kind='READING'
           AND window_key=$2 AND state='SETTLED' AND units=1 AND next_segment=$3
           ORDER BY created_at DESC LIMIT 1 FOR UPDATE
       ) RETURNING receipt_id`,[store.accountId,current.windows.READING,segment]);
    if (rows.length) return {id:rows[0].receipt_id,accountId:store.accountId,segment};
  }
  return reserveQuota(store,'READING');
}

async function settleReading(store,ticket,failed,nextSegment) {
  if (!ticket) return;
  if (store.accountId!==ticket.accountId) throw invalid('CN_MEMBERSHIP_SCOPE_INVALID');
  if (!ticket.segment) await settleQuota(store,ticket,failed?0:1);
  const next = failed ? ticket.segment : nextSegment;
  if (next) await store.client.query(
    "UPDATE cn_membership_usage SET next_segment=$3 WHERE account_id=$1 AND receipt_id=$2 AND kind='READING'",
    [store.accountId,ticket.id,next]);
}

module.exports = {readUsage, requireQuota, consumeQuota, reserveQuota, settleQuota, reserveVoice, settleVoice, reserveReading, settleReading};
