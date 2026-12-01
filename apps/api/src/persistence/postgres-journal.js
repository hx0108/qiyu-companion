'use strict';
const {loadRoomJournalSources}=require('./postgres-room-journal-sources');

// Caller owns the transaction and sets qiyu_app/account RLS context.
async function loadJournalState(client, store, accountId, { entryId } = {}) {
  if (!entryId) throw new TypeError('entryId required; use listJournalEntries for pagination');
  const result = await client.query('SELECT payload_json,version FROM companion_journal_entries WHERE account_id=$1 AND entry_id::text=$2', [accountId, entryId]);
  for (const row of result.rows) {
    const entry = { ...row.payload_json, version: Number(row.version) };
    store.companionJournalEntries.set(entry.entry_id, entry);
    await loadRoomJournalSources(client,store,accountId,entry);
  }
  if (!result.rows.length) return;
  const sources = await client.query('SELECT * FROM companion_journal_sources WHERE account_id=$1 AND entry_id::text=$2', [accountId, entryId]);
  for (const row of sources.rows) store.companionJournalSources.set(row.journal_source_id, {
    journal_source_id: row.journal_source_id, entry_id: row.entry_id, paragraph_id: row.paragraph_id,
    account_id: row.account_id, character_id: row.character_id, ...(row.room_id?{room_id:row.room_id}:{}), source_type: row.source_type,
    source_id: row.source_id, version: Number(row.source_version), revocation_epoch: Number(row.revocation_epoch),
  });
}

async function listJournalEntries(client, accountId, { characterId, roomId, limit = 20, before } = {}) {
  if ((!characterId&&!roomId)||(characterId&&roomId)) throw new TypeError('exactly one characterId or roomId required');
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new TypeError('limit must be 1..50');
  if (before && (!before.created_at || !before.entry_id)) throw new TypeError('complete cursor required');
  // Metadata only: callers must read/revalidate sources before displaying derived text.
  const result = await client.query(`SELECT entry_id,character_id,${roomId?'room_id':'NULL::uuid AS room_id'},domain,state,version,created_at::text AS created_at,updated_at
    FROM companion_journal_entries WHERE account_id=$1 AND state<>'DELETED' AND ${roomId?'room_id':'character_id'}::text=$5
    AND ($2::timestamptz IS NULL OR (created_at,entry_id)<($2::timestamptz,$3::uuid))
    ORDER BY created_at DESC,entry_id DESC LIMIT $4`, [accountId, before?.created_at ?? null, before?.entry_id ?? null, limit + 1, roomId||characterId]);
  return result.rows.map(row => ({ ...row, version: Number(row.version) }));
}

async function persistJournal(client, item, previous) {
  if (!previous) {
    if(item.room_id){await client.query(`INSERT INTO companion_journal_entries(entry_id,account_id,room_id,domain,state,version,payload_json,created_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,[item.entry_id,item.account_id,item.room_id,item.domain,item.state,item.version,JSON.stringify(item),item.created_at]);}
    else {
    await client.query(`INSERT INTO companion_journal_entries(entry_id,account_id,character_id,domain,state,version,payload_json,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`, [item.entry_id,item.account_id,item.character_id,item.domain,item.state,item.version,JSON.stringify(item),item.created_at]);
    }
  } else {
    if (item.account_id !== previous.account_id || item.character_id !== previous.character_id || item.room_id !== previous.room_id || item.domain !== previous.domain || item.version <= previous.version) throw Object.assign(new Error('Journal identity/version conflict'), { code: 'VERSION_CONFLICT', status: 409 });
    const result = await client.query(`UPDATE companion_journal_entries SET state=$3,version=$4,payload_json=$5::jsonb,updated_at=now()
      WHERE account_id=$1 AND entry_id=$2 AND version=$6 RETURNING entry_id`, [item.account_id,item.entry_id,item.state,item.version,JSON.stringify(item),previous.version]);
    if (result.rowCount !== 1) throw Object.assign(new Error('Journal version conflict'), { code: 'VERSION_CONFLICT', status: 409 });
  }
  // Replace in the same caller transaction so edits/deletion cannot leave stale indexes.
  await client.query('DELETE FROM companion_journal_sources WHERE account_id=$1 AND entry_id=$2', [item.account_id,item.entry_id]);
  if (item.state === 'DELETED') return;
  for (const paragraph of item.paragraphs) for (const key of paragraph.source_keys) {
    const source = item.sources.find(ref => `${ref.source_type}:${ref.source_id}` === key);
    if (!source) throw Object.assign(new Error('Journal source invalid'), { code: 'JOURNAL_SOURCE_INVALID', status: 400 });
    await persistJournalSource(client, { journal_source_id: `${item.entry_id}:${paragraph.paragraph_id}:${key}`, entry_id:item.entry_id,
      paragraph_id:paragraph.paragraph_id, account_id:item.account_id, character_id:item.character_id, room_id:item.room_id, ...source });
  }
}

async function persistJournalSource(client, item) {
  if(item.room_id){await client.query(`INSERT INTO companion_journal_sources(journal_source_id,entry_id,paragraph_id,account_id,room_id,source_type,source_id,source_version,revocation_epoch) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[item.journal_source_id,item.entry_id,item.paragraph_id,item.account_id,item.room_id,item.source_type,item.source_id,item.version,item.revocation_epoch??0]);return;}
  await client.query(`INSERT INTO companion_journal_sources(journal_source_id,entry_id,paragraph_id,account_id,character_id,source_type,source_id,source_version,revocation_epoch)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [item.journal_source_id,item.entry_id,item.paragraph_id,item.account_id,item.character_id,item.source_type,item.source_id,item.version,item.revocation_epoch ?? 0]);
}
module.exports = { loadJournalState, listJournalEntries, persistJournal, persistJournalSource };
