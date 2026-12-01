export function consumeRoomEvents(text,{roomId,afterSeq=0}={}) {
 let cursor=afterSeq,changed=false,more=false,last=afterSeq;const events=[];
 for(const block of text.replace(/\r\n/g,'\n').split('\n\n')){
  const lines=block.split('\n'),type=lines.find(x=>x.startsWith('event:'))?.slice(6).trim(),data=lines.filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trim()).join('\n');if(!data)continue;const item=JSON.parse(data);
  if(type==='room.replay.completed'){more=item.has_more===true;last=item.last_event_seq;continue;}
  if(item.room_id!==roomId||!Number.isSafeInteger(item.event_seq)||item.event_seq<=cursor)continue;
  if(item.event_seq!==cursor+1)throw Error('ROOM_EVENT_GAP');cursor=item.event_seq;
  if(['room.created','message.committed','room.stopped','accepted','speaker.selected','reply.committed','turn.cancelled','turn.failed','turn.completed'].includes(type)){events.push({type,...item});changed=true;}
 }
 return {cursor,changed,more,last,events};
}
