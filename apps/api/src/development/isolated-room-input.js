'use strict';
const {processRoomInputRequest}=require('../persistence/postgres-room-input-service');
const {makeRoomInputRouteAdapter}=require('../domain/room-input-route-adapter');
const {authorizeAction}=require('../domain/authorize-action');

// This runtime is restricted to disposable synthetic data; it does not grant
// permission to connect the moderation ledger to a real account database.
function createIsolatedRoomInputHandler(env,{store,moderate,idempotent,executeRoomMessage}) {
 if(env.QIYU_ROOM_INPUT_SYNTHETIC!=='true')return null;
 let url;try{url=new URL(env.DATABASE_URL);}catch{throw Error('ROOM_SYNTHETIC_DATABASE_INVALID');}
 if(env.NODE_ENV!=='development'||env.QIYU_PERSISTENCE!=='postgres'||!['postgres:','postgresql:'].includes(url.protocol)||url.username!=='qiyu_app'||url.hostname!=='127.0.0.1'||url.port!=='54381'||!/^\/qiyu_ledger_worker_synthetic[0-9]*$/.test(url.pathname)||url.search||url.hash||typeof moderate!=='function')throw Error('ROOM_SYNTHETIC_DATABASE_INVALID');
 return async ({context,accountId,roomId,body})=>{
  const requestKey=context.req.headers['idempotency-key'];
  if(typeof requestKey!=='string'||!requestKey)throw Object.assign(Error('IDEMPOTENCY_KEY_REQUIRED'),{status:400});
  if(Array.from(requestKey).length>128)throw Object.assign(Error('IDEMPOTENCY_KEY_INVALID'),{code:'IDEMPOTENCY_KEY_INVALID',status:400});
  const execute=makeRoomInputRouteAdapter({context,account:{account_id:accountId},roomId,body,requestKey,idempotent,executeRoomMessage});
  const result=await processRoomInputRequest({store,accountId,roomId,requestKey,body,execute,moderate:({text})=>moderate({text,accountId,direction:'INPUT'}),authorizeReplay:scoped=>authorizeAction(scoped.accounts.get(accountId),'SEND_MESSAGE',scoped)});
  if(result.blocked)throw Object.assign(Error('ROOM_INPUT_REJECTED'),{code:'ROOM_INPUT_REJECTED',status:409});
  if(result.safety)return {status:200,body:result};
  return result;
 };
}
module.exports={createIsolatedRoomInputHandler};
