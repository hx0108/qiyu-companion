'use strict';

const { PostgresRepository } = require('./postgres-repository');
const trialBehaviorBatchLimit = 10;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validTrialBehaviorMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) || Object.keys(metadata).length !== 3 ||
      !['home', 'chat', 'profile', 'data', 'assets', 'subscription', 'other'].includes(metadata.entry_surface) ||
      typeof metadata.client_build !== 'string' || !/^(unversioned|[0-9]{8}-[a-z0-9-]{1,40})$/.test(metadata.client_build) ||
      typeof metadata.observed_at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(metadata.observed_at)) return false;
  const time = new Date(metadata.observed_at);
  return Number.isFinite(time.getTime()) && time.toISOString() === metadata.observed_at;
}

function validTrialBehaviorEvent(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return false;
  const relationship = event.event_type === 'relationship_action';
  const includesMetadata = Object.hasOwn(event, 'metadata');
  return (relationship || event.event_type === 'access_info_viewed') &&
    typeof event.event_id === 'string' && uuid.test(event.event_id) &&
    Object.keys(event).length === (relationship ? 3 : 2) + Number(includesMetadata) &&
    (!includesMetadata || validTrialBehaviorMetadata(event.metadata)) &&
    (relationship ? typeof event.character_id === 'string' && uuid.test(event.character_id) : !Object.hasOwn(event, 'character_id'));
}

async function trialBehavior(pool, accountId, { enabled, includeRelationshipActions, event, events } = {}) {
  const client = await pool.connect();
  const repository = new PostgresRepository(client);
  try {
    const batch = events ?? (event ? [event] : []);
    const writing = enabled !== undefined || batch.length > 0;
    await repository.beginAccountScope(accountId, undefined, { readOnly: !writing });
    const account = await client.query(`SELECT trial_behavior_enabled, trial_relationship_processing_enabled FROM accounts
      WHERE account_id = $1 AND account_status = 'OPEN' AND deleted_at IS NULL
      ${writing ? 'FOR UPDATE' : ''}`, [accountId]);
    const current = account.rows[0];
    if (!current) throw Object.assign(new Error('账户当前不可用'), { status: 403, code: 'ACCOUNT_NOT_OPEN' });

    let active = current.trial_behavior_enabled;
    let processing = current.trial_relationship_processing_enabled;
    let acceptedIds = [];
    if (enabled !== undefined) {
      const nextProcessing = enabled && (includeRelationshipActions === true || processing);
      if (enabled !== active || nextProcessing !== processing) {
        await client.query(`UPDATE accounts SET trial_behavior_enabled = $2, trial_relationship_processing_enabled = $3
          WHERE account_id = $1`, [accountId, enabled, nextProcessing]);
      }
      active = enabled;
      processing = nextProcessing;
    }
    if (batch.length && active) {
      const insertion = await client.query(`INSERT INTO trial_behavior_events
        (account_id, event_id, event_type, character_id, schema_version, entry_surface, client_build, client_observed_at)
        SELECT $1, (item->>'event_id')::uuid, item->>'event_type', (item->>'character_id')::uuid,
          CASE WHEN item ? 'metadata' THEN 2 ELSE 1 END,
          item->'metadata'->>'entry_surface', item->'metadata'->>'client_build', (item->'metadata'->>'observed_at')::timestamptz
        FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS batch(item, sequence)
        WHERE (item->>'character_id' IS NULL OR EXISTS (
          SELECT 1 FROM characters WHERE character_id = (item->>'character_id')::uuid AND account_id = $1
            AND status = 'ACTIVE' AND deleted_at IS NULL
        ))
        AND NOT EXISTS (SELECT 1 FROM trial_behavior_events
          WHERE account_id = $1 AND event_id = (item->>'event_id')::uuid)
        ORDER BY sequence
        LIMIT (SELECT GREATEST(0, 200 - COUNT(*)) FROM trial_behavior_events
          WHERE account_id = $1 AND action_kind = 'VIEW'
            AND received_at >= statement_timestamp() - INTERVAL '24 hours')
        ON CONFLICT (account_id, event_id) DO NOTHING
        RETURNING event_id`, [accountId, JSON.stringify(batch)]);
      acceptedIds = insertion.rows.map(row => row.event_id);
    }
    await repository.commit();
    if (event) return { accepted: acceptedIds.length === 1 };
    if (events) return { accepted_event_ids: acceptedIds };
    return { enabled: active, ...(processing ? { relationship_processing_enabled: true } : {}) };
  } catch (error) {
    await repository.rollback();
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { trialBehavior, validTrialBehaviorEvent, validTrialBehaviorMetadata, trialBehaviorBatchLimit };
