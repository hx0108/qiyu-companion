'use strict';
// Separate warm-up accounts from measurement accounts; never alter product quotas.
function createShardPlan({requests=200,warmup=20,limit=100}={}) {
 if (![requests,warmup,limit].every(Number.isSafeInteger) || requests<1 || warmup<0 || limit<1) throw new TypeError('INVALID_SHARD_PLAN');
 const make = (count, prefix) => Array.from({length:count},(_,i)=>`${prefix}${Math.floor(i/limit)}`);
 return {warmup:make(warmup,'warmup-'),measurement:make(requests,'measure-')};
}
// Bind account identity to the asynchronous request context, not global state.
function resolveShardAccount(context, allowedAccounts) {
 const accountId=context?.accountId;
 if(typeof accountId!=='string'||!allowedAccounts.has(accountId)) throw new Error('UNKNOWN_BENCHMARK_ACCOUNT');
 return accountId;
}
// Synthetic tokens are accepted only by the explicitly injected trialAuth fixture.
function createSyntheticAuth(entries) {
 const tokens=new Map(entries);
 if(tokens.size!==entries.length || [...tokens].some(([token,id])=>typeof token!=='string'||!token.startsWith('synthetic-bench-')||typeof id!=='string'||!id)) throw new TypeError('INVALID_BENCHMARK_IDENTITIES');
 return {resolveAccessToken:async token=>tokens.get(token)||null};
}
module.exports={createShardPlan,resolveShardAccount,createSyntheticAuth};
