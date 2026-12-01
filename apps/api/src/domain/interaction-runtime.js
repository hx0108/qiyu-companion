'use strict';
const { randomUUID } = require('node:crypto');
const { executeJournalJob } = require('./interaction-journal-runner');
const { executeChainJob } = require('./interaction-chain-jobs');
const { executeRoomTurn } = require('./room-turn-runner');

// Optional host runtime: persistence happens before schedule(), and all tasks
// remain recoverable by the separate bounded worker after a process restart.
function createInteractionRuntime({ store, providers = {} }) {
  const replyStreams=new (require('./room-reply-stream').RoomReplyStreams)();
  const controller = new AbortController(), tasks = new Map();
  const capabilities = Object.fromEntries(['journal', 'chain', 'room', 'roomSummary'].map(kind => [kind,
    typeof providers[kind]?.generator === 'function' && typeof providers[kind]?.moderator === 'function']));
  const guarded = (kind, method) => async (input, metadata) => {
    if (controller.signal.aborted) throw new Error('INTERACTION_STOPPED');
    let result;
    try { result = await providers[kind][method](input, { ...metadata, signal: controller.signal }); }
    catch { throw Object.assign(new Error('INTERACTION_PROVIDER_FAILED'), { code: 'INTERACTION_PROVIDER_FAILED' }); }
    if (controller.signal.aborted) throw new Error('INTERACTION_STOPPED');
    return result;
  };
  async function recordFailure(kind, { accountId, jobId, roomId, turnId }) {
    const write = scoped => {
      if (kind !== 'room') {
        const job = scoped.companionJobs.get(jobId);
        if (job?.account_id === accountId && job.state === 'PENDING') {
          job.state = 'FAILED'; job.version++; job.error_code = 'INTERACTION_EXECUTION_FAILED';
          job.updated_at = new Date().toISOString();
        }
      } else {
        const turn = scoped.companionRoomTurns.get(turnId);
        if (turn?.account_id === accountId && turn.state === 'PENDING') {
          turn.state = 'CANCELLED'; turn.error_code = 'INTERACTION_EXECUTION_FAILED';
          scoped.companionRooms.get(roomId).version++;
        }
      }
    };
    return store.withAccountTransaction ? store.withAccountTransaction(accountId, write, {
      lockMemory: true, companionJobScope: jobId ? { jobId } : null,
      roomScope: roomId ? { roomId, turnId } : null
    }) : write(store);
  }
  function schedule(kind, { accountId, jobId, roomId, turnId }) {
    if (kind==='roomSummary' || !capabilities[kind] || controller.signal.aborted) return false;
    const key = `${kind}:${accountId}:${jobId || turnId}`;
    if (tasks.has(key)) return true;
    const task = new Promise(resolve => setImmediate(resolve)).then(async () => {
      if (controller.signal.aborted) return;
      if (kind === 'journal') return executeJournalJob({ store, accountId, jobId,
        generator: guarded(kind, 'generator'), moderator: guarded(kind, 'moderator') });
      if (kind === 'chain') return executeChainJob({ store, accountId, jobId, workerId: randomUUID(),
        generateLine: guarded(kind, 'generator'), moderateLine: guarded(kind, 'moderator') });
      // The original turn, never a later user turn; its state machine fixes the
      // speaker count. Six is a hard upper bound, including discussion mode.
      for (let index = 0; index < 6 && !controller.signal.aborted; index++) {
        const message = await executeRoomTurn({ store, accountId, roomId, turnId,
          generator: guarded(kind, 'generator'), moderator: guarded(kind, 'moderator'),inputModerator:typeof providers.room?.inputModerator==='function'?(input,meta)=>providers.room.inputModerator(input,{...meta,signal:controller.signal}):null,replyStreams,streamingGenerator:typeof providers.room?.streamingGenerator==='function'?(input,push)=>providers.room.streamingGenerator(input,push,{signal:controller.signal}):null });
        if (!message) break;
      }
    }).catch(async () => {
      // Runners persist post-claim failures; this also handles pre-claim rejection.
      try { await recordFailure(kind, { accountId, jobId, roomId, turnId }); }
      catch { process.stderr.write('INTERACTION_FAILURE_RECEIPT_UNAVAILABLE\n'); }
    }).finally(() => tasks.delete(key));
    tasks.set(key, task);
    return true;
  }
  return { capabilities, schedule, readReplyStreams(scoped,{accountId,roomId}){
      replyStreams.prune();const result=[];const room=scoped.companionRooms.get(roomId);
      for(const row of replyStreams.streams.values())if(row.account_id===accountId&&row.room_id===roomId){
        const turn=scoped.companionRoomTurns.get(row.turn_id);
        const hash=require('node:crypto').createHash('sha256').update(JSON.stringify(require('./room-context').roomContext(scoped,{accountId,roomId,speakerId:row.speaker_id}))).digest('hex');
        if(room?.epoch!==row.epoch||turn?.state!=='LEASED'||turn.lease_until<=Date.now()||hash!==row.context_hash){replyStreams.streams.delete(row.stream_id);continue;}
        result.push(replyStreams.read(row.stream_id,accountId));
      }return result;
    }, async runRoomSummary({accountId,roomId,sourceIds,requestId,expectedEpoch,sourceVersions}) {
      if(!capabilities.roomSummary||controller.signal.aborted)throw Object.assign(Error('ROOM_SUMMARY_PROVIDER_UNAVAILABLE'),{code:'ROOM_SUMMARY_PROVIDER_UNAVAILABLE',status:503});
      return require('./room-summary').executeRoomSummary({store,accountId,roomId,sourceIds,requestId,expectedEpoch,sourceVersions,generator:guarded('roomSummary','generator'),moderator:guarded('roomSummary','moderator')});
    }, async drain() { await Promise.all([...tasks.values()]); },
    close() { controller.abort(); } };
}
module.exports = { createInteractionRuntime };



