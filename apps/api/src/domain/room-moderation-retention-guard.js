'use strict';
// Absence of a verified replay deadline or hold decision is not permission to delete.
function canPurgeRoomModeration({state, finalizedAt, replayUntil, hold, now=new Date()}) {
 if(!['APPROVED','REJECTED','STALE'].includes(state)||hold!==false)return false;
 const end=Date.parse(finalizedAt), replay=Date.parse(replayUntil), current=Date.parse(now);
 if(!Number.isFinite(end)||!Number.isFinite(replay)||!Number.isFinite(current)||end>current)return false;
 return current>=end+30*24*60*60*1000 && current>=replay;
}
module.exports={canPurgeRoomModeration};
