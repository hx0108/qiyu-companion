'use strict';

// Only sources changed by this transaction are considered. No account-wide source scan.
function changedJournalSources(before, store) {
  const refs = [];
  for (const [collection, type] of [['messages', 'MESSAGE'], ['assets', 'RELATIONSHIP_ASSET'], ['lifeEvents', 'LIFE_EVENT'], ['companionActivityMessages', 'ACTIVITY_MESSAGE'], ['companionRoomMessages', 'ROOM_MESSAGE']]) {
    for (const [id, previous] of before[collection] ?? []) {
      const current = store[collection]?.get(id);
      if (!current || JSON.stringify(previous) !== JSON.stringify(current)) refs.push({ source_type: type, source_id: id });
    }
  }
  const assets = new Set(refs.filter(ref => ref.source_type === 'RELATIONSHIP_ASSET').map(ref => ref.source_id));
  for (const [id, event] of before.lifeEvents ?? []) {
    if (assets.has(event.current_asset_id)) refs.push({ source_type: 'LIFE_EVENT', source_id: id });
  }
  return refs;
}

async function invalidateJournalSources(client, accountId, refs) {
  if (!refs.length) return;
  const exists = await client.query("SELECT to_regclass('public.companion_journal_sources') AS table_name");
  if (!exists.rows[0]?.table_name) return;
  // Row locks and the caller's account memory lock serialize source deletion with generation commit.
  const rows = await client.query(`SELECT DISTINCT e.entry_id FROM companion_journal_entries e
    JOIN companion_journal_sources s ON s.entry_id=e.entry_id AND s.account_id=e.account_id
    JOIN jsonb_to_recordset($2::jsonb) AS r(source_type text,source_id text)
      ON s.source_type=r.source_type AND s.source_id::text=r.source_id
    WHERE e.account_id=$1 AND e.state <> 'DELETED'`, [accountId, JSON.stringify(refs)]);
  const keys = new Set(refs.map(ref => `${ref.source_type}:${ref.source_id}`));
  for (const row of rows.rows) {
    const locked = await client.query('SELECT payload_json,version FROM companion_journal_entries WHERE account_id=$1 AND entry_id=$2 FOR UPDATE', [accountId, row.entry_id]);
    if (!locked.rows.length) continue;
    const entry = locked.rows[0].payload_json;
    if (entry.state === 'DELETED') continue;
    let changed = false;
    for (const paragraph of entry.paragraphs) {
      if (paragraph.source_keys.some(key => keys.has(key))) {
        paragraph.text = null;
        paragraph.invalidated = true;
        changed = true;
      }
    }
    if (!changed) continue;
    entry.state = 'NEEDS_REVIEW';
    entry.version = Number(locked.rows[0].version) + 1;
    entry.updated_at = new Date().toISOString();
    await client.query(`UPDATE companion_journal_entries SET state=$3,version=$4,payload_json=$5::jsonb,updated_at=now()
      WHERE account_id=$1 AND entry_id=$2`, [accountId, row.entry_id, entry.state, entry.version, JSON.stringify(entry)]);
  }
}
module.exports = { changedJournalSources, invalidateJournalSources };
