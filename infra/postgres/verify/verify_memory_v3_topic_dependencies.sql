-- Run with psql -v ON_ERROR_STOP=1 on a disposable migrated database.
BEGIN;
DO $$
DECLARE
  owner_id uuid := app.uuid_v7();
  stranger_id uuid := app.uuid_v7();
  role_id uuid := app.uuid_v7();
  other_role_id uuid := app.uuid_v7();
  conversation uuid := app.uuid_v7();
  source_message uuid := app.uuid_v7();
  source_asset uuid := app.uuid_v7();
  other_conversation uuid := app.uuid_v7();
  other_message uuid := app.uuid_v7();
  expired_asset uuid := app.uuid_v7();
  topic uuid := app.uuid_v7();
  message_topic uuid := app.uuid_v7();
  expired_topic uuid := app.uuid_v7();
  wrong_role_topic uuid := app.uuid_v7();
BEGIN
  INSERT INTO accounts (account_id) VALUES (owner_id), (stranger_id);
  INSERT INTO characters (character_id, account_id, status)
    VALUES (role_id, owner_id, 'ACTIVE'), (other_role_id, owner_id, 'ARCHIVED');
  INSERT INTO conversations (conversation_id, account_id, character_id, retention_expires_at)
    VALUES (conversation, owner_id, role_id, now() + interval '1 day'),
      (other_conversation, owner_id, other_role_id, now() + interval '1 day');
  INSERT INTO messages (message_id, conversation_id, actor, content_ciphertext, retention_expires_at)
    VALUES (source_message, conversation, 'USER', convert_to('synthetic', 'UTF8'), now() + interval '1 day'),
      (other_message, other_conversation, 'USER', convert_to('synthetic', 'UTF8'), now() + interval '1 day');
  INSERT INTO relationship_assets (asset_id, account_id, character_id, type, value_json, state, activation_actor)
    VALUES (source_asset, owner_id, role_id, 'PREFERENCE', '{}', 'ACTIVE', 'USER');
  INSERT INTO relationship_assets (asset_id, account_id, character_id, type, value_json, state, activation_actor, valid_from, valid_until)
    VALUES (expired_asset, owner_id, role_id, 'PREFERENCE', '{}', 'ACTIVE', 'USER', now() - interval '2 days', now() - interval '1 day');
  PERFORM set_config('app.account_id', owner_id::text, true);
  SET LOCAL ROLE qiyu_app;
  INSERT INTO memory_topic_views (topic_id, account_id, character_id, topic_key, summary, policy_version)
    VALUES (topic, owner_id, role_id, 'fixture', 'synthetic summary', 'v3-test'),
      (message_topic, owner_id, role_id, 'message', 'depends on message', 'v3-test'),
      (expired_topic, owner_id, role_id, 'expiry', 'expired evidence', 'v3-test'),
      (wrong_role_topic, owner_id, role_id, 'wrong-role', 'invalid role evidence', 'v3-test');
  INSERT INTO memory_derivations (topic_id, account_id, character_id, source_kind, source_id, source_version)
    SELECT topic, owner_id, role_id, 'ASSET', source_asset, version FROM relationship_assets WHERE asset_id = source_asset
    UNION ALL SELECT message_topic, owner_id, role_id, 'MESSAGE', source_message, version FROM messages WHERE message_id = source_message
    UNION ALL SELECT expired_topic, owner_id, role_id, 'ASSET', expired_asset, version FROM relationship_assets WHERE asset_id = expired_asset
    UNION ALL SELECT wrong_role_topic, owner_id, role_id, 'MESSAGE', other_message, version FROM messages WHERE message_id = other_message;
  IF (SELECT count(*) FROM recallable_memory_topics) <> 2 THEN
    RAISE EXCEPTION 'Expected exactly the two supported summaries';
  END IF;

  UPDATE relationship_assets SET display_text = 'corrected' WHERE asset_id = source_asset;
  IF EXISTS (SELECT 1 FROM memory_topic_views WHERE topic_id = topic AND summary IS NOT NULL)
    OR EXISTS (SELECT 1 FROM recallable_memory_topics WHERE topic_id = topic) THEN
    RAISE EXCEPTION 'Asset revision left a stale summary';
  END IF;
  UPDATE memory_topic_views SET summary = 'stale worker result' WHERE topic_id = topic;
  IF EXISTS (SELECT 1 FROM recallable_memory_topics WHERE topic_id = topic) THEN
    RAISE EXCEPTION 'Late write made a stale summary recallable';
  END IF;

  UPDATE messages SET deleted_at = now() WHERE message_id = source_message;
  IF EXISTS (SELECT 1 FROM memory_topic_views WHERE topic_id = message_topic AND summary IS NOT NULL)
    OR EXISTS (SELECT 1 FROM recallable_memory_topics WHERE topic_id = message_topic) THEN
    RAISE EXCEPTION 'Source deletion left a stale summary';
  END IF;

  PERFORM set_config('app.account_id', stranger_id::text, true);
  IF EXISTS (SELECT 1 FROM memory_topic_views) OR EXISTS (SELECT 1 FROM memory_derivations)
    OR EXISTS (SELECT 1 FROM recallable_memory_topics) THEN
    RAISE EXCEPTION 'Topic data crossed the account boundary';
  END IF;
  RESET ROLE;
END;
$$;
ROLLBACK;
