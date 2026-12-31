'use strict';
const {evaluateAccess}=require('./access-policy');
function authorizeAction(account,action,store){
 const notice=account && store.noticeFor(account.account_id);
 const decision=evaluateAccess(account,action,{noticeDisplayed:currentNoticeDisplayed(notice)});
 if(!decision.allowed)throw Object.assign(new Error(decision.message),{status:decision.status,code:decision.code,expose:true});
}
function currentNoticeDisplayed(notice) {
 return notice?.state==='DISPLAYED' && notice.notice_version==='ai_identity_m1.0' &&
   Boolean(notice.displayed_at) && Number.isFinite(Date.parse(notice.displayed_at));
}
module.exports={authorizeAction,currentNoticeDisplayed};
