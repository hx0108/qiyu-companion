'use strict';

const uuid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const identifier = new RegExp(uuid, 'gi');
const bracketedId = new RegExp('[(（]\\s*' + uuid + '\\s*[)）]', 'gi');

function roomReplyText(text, speakerName) {
  if (typeof text !== 'string') return text;
  let result = text.replace(bracketedId, '').replace(identifier, '').trim();
  const name = speakerName?.trim();
  if (name && result.startsWith(name)) {
    const after = result.slice(name.length).trimStart();
    if (/^[:：]/u.test(after)) result = after.slice(1).trimStart();
  }
  return result;
}

function roomParticipants(store, room) {
  return room.participant_ids.map(id => ({id, name: store.characters.get(id)?.name || '房间成员'}));
}

function collectiveAddress(text) {
  return /你们\s*(?:[二两三23]\s*(?:个|位|人|名)?|各自|每个|每位|都)|你[仨俩]|各位|大家|每(?:个|位|一位|一个)(?:角色|成员|人)|全体(?:成员|角色)|所有(?:人|成员|角色)|@全体/u.test(text);
}

// Parenthetical narration stays in the message but is never sent to the voice provider.
function roomSpokenText(text) {
  let depth = 0;
  let spoken = '';
  for (const char of text || '') {
    if (char === '(' || char === '（') {
      depth++;
    } else if (char === ')' || char === '）') {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      spoken += char;
    }
  }
  return spoken.trim();
}

module.exports = {roomSpokenText, roomReplyText, roomParticipants, collectiveAddress};
