'use strict';

// Internal candidate: use only with a transaction-scoped store. The caller
// supplies the existing HTTP idempotency and room execution functions.
function makeRoomInputRouteAdapter({context,account,roomId,body,requestKey,idempotent,executeRoomMessage}) {
 if (!context || !account || typeof idempotent !== 'function' || typeof executeRoomMessage !== 'function' || typeof requestKey !== 'string' || !requestKey) throw new TypeError('ROOM_ROUTE_ADAPTER_INVALID');
 return async function execute(scoped) {
  if (!scoped || typeof scoped.onCommit !== 'function') throw new TypeError('ROOM_ROUTE_TRANSACTION_REQUIRED');
  const currentAccount=scoped.accounts?.get(account.account_id);
  if(!currentAccount || currentAccount.account_id!==account.account_id) throw new TypeError('ROOM_ROUTE_ACCOUNT_REQUIRED');
  const scopedContext={...context,store:scoped,body,req:{...context.req,headers:{...context.req.headers,'idempotency-key':requestKey}}};
  return idempotent(scopedContext,currentAccount,()=>executeRoomMessage(scopedContext,currentAccount,roomId,body));
 };
}
module.exports={makeRoomInputRouteAdapter};
