const {sharedDependencies}=require('./room-shared-provenance');
'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { claimRoomTurn, commitRoomTurn } = require('./room-service');
const { roomContext } = require('./room-context');
const {roomParticipants,roomReplyText}=require('./room-dialogue');
const { recordRoomEvent } = require('./room-events');
const { snapshotRoomSpeaker, assertRoomSpeakerSnapshot } = require('./room-speaker-profile');
const { reserveDailyChatUsage, commitDailyChatUsage, releaseDailyChatUsage, estimateInputTokens, inputTokensFromProviderUsage } = require('./daily-chat-usage');
const { reserveQuota, settleQuota } = require('./cn-membership-usage');
const { refundDailyRound } = require('./daily-chat-usage');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fault = code => Object.assign(new Error(code), { code, status: 409 });
function transaction(store, accountId, roomId, turnId, operation) {
  return store.withAccountTransaction
    ? store.withAccountTransaction(accountId, operation, { lockMemory: true, lockDailyUsage: true, roomScope: { roomId, turnId } })
    : operation(store);
}

// One bounded speaker per invocation. The host schedules the next invocation only
// after successful completion; no autonomous loop and no provider defaults.
async function executeRoomTurn({ store, accountId, roomId, turnId, generator, moderator, inputModerator=null, streamingGenerator=null, replyStreams=null, workerId = randomUUID() }) {
  if (typeof generator !== 'function' || typeof moderator !== 'function') throw fault('ROOM_PROVIDER_UNAVAILABLE');
  const prepared = await transaction(store, accountId, roomId, turnId ?? null, async scoped => {
    const room = scoped.companionRooms.get(roomId);
    if (!room || room.account_id !== accountId) throw fault('RESOURCE_NOT_FOUND');
    const candidate = [...scoped.companionRoomTurns.values()].find(turn => (!turnId || turn.turn_id === turnId) && turn.room_id === roomId && turn.account_id === accountId && turn.epoch === room.epoch && ['PENDING', 'LEASED'].includes(turn.state));
    if (!candidate) return null;
    // A prior paid attempt must settle or be explicitly reconciled before retry.
    if (Object.values(candidate.usage_receipts || {}).some(receipt => receipt.state === 'RESERVED')) throw fault('ROOM_USAGE_RECONCILIATION_REQUIRED');
    const messages = roomContext(scoped, { accountId, roomId, speakerId: candidate.speakers[candidate.index] });
    const speaker = snapshotRoomSpeaker(scoped, { accountId, characterId: candidate.speakers[candidate.index] });
    const participants=roomParticipants(scoped,room);
    const lease = claimRoomTurn(scoped, { accountId, roomId, workerId });
    if (!lease) return null;
    const turn = scoped.companionRoomTurns.get(lease.turn_id);
    let reservation, monthly;
    try {
      reservation = reserveDailyChatUsage(scoped, { accountId, estimatedInputTokens: estimateInputTokens(JSON.stringify({ speaker, participants, messages })) });
      monthly = await reserveQuota(scoped,'ROOM');
    } catch (error) {
      if(reservation)releaseDailyChatUsage(scoped,reservation);
      if(['DAILY_CHAT_LIMIT_REACHED','TOKEN_LIMIT_REACHED','CN_MEMBERSHIP_QUOTA_EXCEEDED'].includes(error.code)){
        turn.state='CANCELLED';turn.lease_token=null;turn.lease_owner=null;turn.lease_until=null;turn.error_code=error.code;
        recordRoomEvent(scoped,room,'turn.failed',{turn_id:turn.turn_id,error_code:error.code});
        // Return the failure so the terminal state commits before it is thrown.
        return {error:error.code};
      }
      // Memory stores have no transaction rollback; do not strand a leased turn.
      turn.state = 'PENDING'; turn.lease_token = null; turn.lease_owner = null; turn.lease_until = null;
      throw error;
    }
    turn.usage_receipts ||= {};
    turn.usage_receipts[lease.lease_token] = { state: 'RESERVED', reservation, ...(monthly?{monthly}:{}), expires_at: lease.lease_until };
    return { lease, speakerSnapshot: structuredClone(speaker), contextHash: digest(messages), input: { domain: 'ROOM_REAL', room_id: roomId,
      speaker, participants, messages } };
  });
  if (!prepared) return null;
  if (prepared.error) throw fault(prepared.error);

  let streamId;
  const assertCurrent=(reviews=null)=>transaction(store,accountId,roomId,prepared.lease.turn_id,scoped=>{
    const room=scoped.companionRooms.get(roomId),turn=scoped.companionRoomTurns.get(prepared.lease.turn_id);
    if(room?.epoch!==prepared.lease.epoch||turn?.state!=='LEASED'||turn.lease_token!==prepared.lease.lease_token||turn.lease_until<=Date.now()||digest(roomContext(scoped,{accountId,roomId,speakerId:prepared.lease.speaker_character_id}))!==prepared.contextHash)throw fault('ROOM_CONTEXT_CHANGED');
    assertRoomSpeakerSnapshot(scoped,{accountId,snapshot:prepared.speakerSnapshot});
    if(reviews?.length){if(!Array.isArray(reviews)||reviews.length>100||reviews.some(row=>row?.decision!=='REVIEW'||Object.keys(row).some(key=>!['decision','provider_request_id','policy_version'].includes(key))))throw fault('ROOM_MODERATION_METADATA_INVALID');turn.input_moderation_reviews=structuredClone(reviews);}
  });
  let output, decision, failure, providerStarted=false;
  try {
    if(inputModerator){const inputDecision=await inputModerator(prepared.input,{accountId});if(inputDecision?.allowed!==true)throw fault('ROOM_INPUT_REJECTED');await assertCurrent(inputDecision.reviews);}
    if(streamingGenerator&&replyStreams)streamId=replyStreams.open({account_id:accountId,room_id:roomId,turn_id:prepared.lease.turn_id,epoch:prepared.lease.epoch,speaker_id:prepared.lease.speaker_character_id,context_hash:prepared.contextHash});
    providerStarted=true;
    output = streamId ? await require('./room-reply-stream').generateRoomReplyStream({generator:streamingGenerator,input:prepared.input,moderator:text=>moderator(text,{accountId}),assertCurrent,onDelta:fragment=>replyStreams.append(streamId,accountId,fragment)}) : await generator(prepared.input);
    if (!output || typeof output.text !== 'string' || !output.text.trim() || output.text.length > 4000) throw fault('ROOM_OUTPUT_INVALID');
    output={...output,text:roomReplyText(output.text,prepared.input.speaker.name)};
    if (!output.text) throw fault('ROOM_OUTPUT_INVALID');
    decision = await moderator(output.text,{accountId});
    if (decision?.allowed !== true) throw fault('ROOM_OUTPUT_REJECTED');
  } catch (error) {
    failure = ['ROOM_INPUT_REJECTED', 'ROOM_OUTPUT_INVALID', 'ROOM_OUTPUT_REJECTED'].includes(error.code) ? error.code : 'ROOM_GENERATION_FAILED';
  }

  let result;
  try { result = await transaction(store, accountId, roomId, prepared.lease.turn_id, async scoped => {
    const turn = scoped.companionRoomTurns.get(prepared.lease.turn_id);
    const receipt = turn?.usage_receipts?.[prepared.lease.lease_token];
    if (!turn || turn.account_id !== accountId || !receipt) throw fault('ROOM_USAGE_RECONCILIATION_REQUIRED');
    const mustSettle = receipt.state==='RESERVED';
    if (mustSettle) {
      if(!providerStarted){releaseDailyChatUsage(scoped,receipt.reservation);receipt.reported_input_tokens=0;receipt.state='SETTLED';}
      else {
      // Unknown usage is conservatively charged against the existing reservation.
      // This is an internal token quota, not a fabricated monetary provider bill.
      const reported = inputTokensFromProviderUsage(output?.usage, receipt.reservation.reservation_tokens);
      receipt.reported_input_tokens = reported;
      if (reported > receipt.reservation.reservation_tokens) {
        receipt.usage_discrepancy = 'EXCEEDS_RESERVATION';
        failure = 'ROOM_USAGE_EXCEEDS_RESERVATION';
      }
      // Settle only the reserved internal quota. Keep the discrepancy visible;
      // this does not settle or assert the provider's actual monetary invoice.
      commitDailyChatUsage(scoped, receipt.reservation, { billedInputTokens: Math.min(reported, receipt.reservation.reservation_tokens) });
      receipt.state = 'SETTLED';
      }
    }
    let code = failure;
    if (!code) {
      try { assertRoomSpeakerSnapshot(scoped, { accountId, snapshot: prepared.speakerSnapshot }); }
      catch (error) { code = error.code; }
    }
    if (!code) {
      const current = roomContext(scoped, { accountId, roomId, speakerId: prepared.lease.speaker_character_id });
      if (digest(current) !== prepared.contextHash) code = 'ROOM_CONTEXT_CHANGED';
    }
    let message;
    if (!code) {
      try {
        message = commitRoomTurn(scoped, { accountId, turnId: turn.turn_id, workerId,
          leaseToken: prepared.lease.lease_token, epoch: prepared.lease.epoch, text: output.text,
          moderation: { allowed: true, text: output.text } });
        const dependencies=sharedDependencies(prepared.input.messages);
        message.shared_dependencies=dependencies;
        scoped.companionRoomMessages.get(message.message_id).shared_dependencies=dependencies;
        turn.commits[prepared.lease.lease_token].message.shared_dependencies=dependencies;
      } catch (error) { code = error.code || 'ROOM_CONTEXT_CHANGED'; }
    }
    if (mustSettle && receipt.monthly) {
      if (code && providerStarted) refundDailyRound(scoped,receipt.reservation);
      await settleQuota(scoped,receipt.monthly,code?0:1);
    }
    if (code && turn.lease_token === prepared.lease.lease_token) {
      turn.state = 'CANCELLED'; turn.lease_token = null; turn.lease_owner = null; turn.lease_until = null;
      turn.error_code = code;
      const room = scoped.companionRooms.get(roomId); room.version++;
      recordRoomEvent(scoped,room,'turn.failed',{turn_id:turn.turn_id,error_code:code});
    }
    // Return an error value so accounting and cancellation COMMIT before throwing.
    return code ? { error: code } : { message };
  }); } finally {
    if(streamId){try{replyStreams.close(streamId,accountId,{discard:true});}catch{}}
  }
  if (result.error) throw fault(result.error);
  return result.message;
}

async function reconcileRoomTurnUsage({ store, accountId, roomId, turnId, now = Date.now() }) {
  return transaction(store, accountId, roomId, turnId, async scoped => {
    const turn = scoped.companionRoomTurns.get(turnId);
    if (!turn || turn.account_id !== accountId || turn.room_id !== roomId) throw fault('RESOURCE_NOT_FOUND');
    let settled = 0;
    for (const [token, receipt] of Object.entries(turn.usage_receipts || {})) {
      if (receipt.state !== 'RESERVED' || receipt.expires_at > now) continue;
      commitDailyChatUsage(scoped, receipt.reservation, { billedInputTokens: receipt.reservation.reservation_tokens });
      if (receipt.monthly) {
        refundDailyRound(scoped,receipt.reservation);
        await settleQuota(scoped,receipt.monthly,0);
      }
      receipt.state = 'SETTLED'; receipt.reconciled = true; settled++;
      if (turn.lease_token === token) {
        turn.state = 'CANCELLED'; turn.lease_token = null; turn.lease_owner = null; turn.lease_until = null;
        turn.error_code = 'ROOM_LEASE_EXPIRED';
        scoped.companionRooms.get(roomId).version++;
        recordRoomEvent(scoped,scoped.companionRooms.get(roomId),'turn.failed',{turn_id:turn.turn_id,error_code:'ROOM_LEASE_EXPIRED'});
      }
    }
    return { settled };
  });
}

module.exports = { executeRoomTurn, reconcileRoomTurnUsage };
