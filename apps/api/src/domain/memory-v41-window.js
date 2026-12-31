'use strict';

const DAY=86400000;
const HOUR=3600000;

// A default 0 from account initialization is not a timezone declaration.
// PG loads an internal projection. In-memory sessions use the same explicit
// preference as soon as it has been saved.
function offsetFor(account) {
  const prefs=account?.proactive_preferences;
  const offset=prefs?.timezone_offset_confirmed===true ? prefs.timezone_offset_minutes : account?.memory_timezone_offset_minutes;
  return Number.isInteger(offset) && offset>=-720 && offset<=840 ? offset : null;
}
function eveningEnabled() {
  return process.env.QIYU_MEMORY_V41_MODE==='isolated' && process.env.QIYU_MEMORY_V41_EVENING==='isolated-18-22';
}
function calendarWindow(account,when,created) {
  if (!Number.isSafeInteger(created)) return null;
  if (when==='下次') return {trigger:'NEXT_VISIT',start:created,end:created+7*DAY};
  const offset=offsetFor(account);
  if (offset===null) return null;
  const localDay=Math.floor((created+offset*60000)/DAY);
  const midnight=localDay*DAY-offset*60000;
  const tomorrow=midnight+DAY;
  if (when==='明天') return {trigger:'TOMORROW',start:tomorrow,end:tomorrow+DAY,offset};
  // This named, opt-in schedule is for isolated tests only. Missing or
  // unrecognized policy never degrades to the whole day or to next visit.
  if (when==='明晚' && eveningEnabled()) {
    return {trigger:'TOMORROW_EVENING',start:tomorrow+18*HOUR,end:tomorrow+22*HOUR,offset};
  }
  if (!/^周[一二三四五六日天]$/u.test(when)) return null;
  const day='日一二三四五六'.indexOf(when[1]==='天'?'日':when[1]);
  const delta=(day-new Date(localDay*DAY).getUTCDay()+7)%7;
  // "周六" on Saturday does not identify this or next Saturday.
  if (!delta) return null;
  const start=midnight+delta*DAY;
  return {trigger:'WEEKDAY',start,end:start+DAY,offset};
}

function mayPrompt(account,row,state) {
  if (row.value?.trigger==='TOMORROW_EVENING' && !eveningEnabled()) return false;
  if (state.utc_offset!==undefined) return state.utc_offset===offsetFor(account);
  return !['TOMORROW','TOMORROW_EVENING','WEEKDAY'].includes(row.value?.trigger);
}

module.exports={calendarWindow,mayPrompt,offsetFor};
