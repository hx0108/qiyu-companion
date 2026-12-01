'use strict';
const {evaluateAccess}=require('./access-policy');
function authorizeAction(account,action,store){
 const notice=account && store.noticeFor(account.account_id);
 const decision=evaluateAccess(account,action,{noticeDisplayed:Boolean(notice?.displayed_at)});
 if(!decision.allowed)throw Object.assign(new Error(decision.message),{status:decision.status,code:decision.code,expose:true});
}
module.exports={authorizeAction};
