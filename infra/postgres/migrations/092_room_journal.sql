BEGIN;
ALTER TABLE companion_journal_entries ALTER COLUMN character_id DROP NOT NULL;
ALTER TABLE companion_journal_entries ADD COLUMN room_id uuid;
ALTER TABLE companion_journal_entries DROP CONSTRAINT companion_journal_entries_domain_check;
ALTER TABLE companion_journal_entries ADD CHECK(domain IN ('PRIVATE_REAL','FICTION','ROOM_REAL'));
ALTER TABLE companion_journal_entries ADD CHECK((domain='ROOM_REAL' AND room_id IS NOT NULL AND character_id IS NULL) OR (domain IN ('PRIVATE_REAL','FICTION') AND character_id IS NOT NULL AND room_id IS NULL));
ALTER TABLE companion_journal_entries ADD UNIQUE(entry_id,account_id);
ALTER TABLE companion_journal_entries ADD UNIQUE(entry_id,account_id,room_id);
ALTER TABLE companion_journal_entries ADD FOREIGN KEY(room_id,account_id) REFERENCES companion_rooms(room_id,account_id) ON DELETE CASCADE;
CREATE INDEX companion_journal_entries_room_page ON companion_journal_entries(account_id,room_id,created_at DESC,entry_id DESC) WHERE room_id IS NOT NULL;
ALTER TABLE companion_journal_sources ALTER COLUMN character_id DROP NOT NULL;
ALTER TABLE companion_journal_sources ADD COLUMN room_id uuid;
ALTER TABLE companion_journal_sources DROP CONSTRAINT companion_journal_sources_source_type_check;
ALTER TABLE companion_journal_sources ADD CHECK(source_type IN ('MESSAGE','RELATIONSHIP_ASSET','LIFE_EVENT','ACTIVITY_MESSAGE','ROOM_MESSAGE'));
ALTER TABLE companion_journal_sources ADD CHECK((source_type='ROOM_MESSAGE' AND room_id IS NOT NULL AND character_id IS NULL) OR (source_type<>'ROOM_MESSAGE' AND character_id IS NOT NULL AND room_id IS NULL));
ALTER TABLE companion_journal_sources ADD FOREIGN KEY(entry_id,account_id) REFERENCES companion_journal_entries(entry_id,account_id) ON DELETE CASCADE;
ALTER TABLE companion_journal_sources ADD FOREIGN KEY(entry_id,account_id,room_id) REFERENCES companion_journal_entries(entry_id,account_id,room_id) ON DELETE CASCADE;
ALTER TABLE companion_room_messages ADD UNIQUE(message_id,account_id,room_id);
ALTER TABLE companion_journal_sources ADD FOREIGN KEY(source_id,account_id,room_id) REFERENCES companion_room_messages(message_id,account_id,room_id) ON DELETE CASCADE;
ALTER TABLE companion_jobs ALTER COLUMN character_id DROP NOT NULL;
ALTER TABLE companion_jobs ADD COLUMN room_id uuid;
ALTER TABLE companion_jobs ADD FOREIGN KEY(room_id,account_id) REFERENCES companion_rooms(room_id,account_id) ON DELETE CASCADE;
ALTER TABLE companion_jobs ADD CHECK((room_id IS NOT NULL AND character_id IS NULL AND kind='JOURNAL_GENERATE' AND payload_json->>'domain'='ROOM_REAL') OR (room_id IS NULL AND character_id IS NOT NULL));
-- Redact derived paragraphs before the FK removes their reverse index.
CREATE FUNCTION app.redact_deleted_room_journal_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry_row record; updated_payload jsonb; next_version bigint;
BEGIN
 FOR entry_row IN SELECT e.entry_id,e.payload_json,e.version FROM companion_journal_entries e
  WHERE e.account_id=OLD.account_id AND e.state<>'DELETED' AND EXISTS
   (SELECT 1 FROM companion_journal_sources s WHERE s.entry_id=e.entry_id AND s.account_id=e.account_id
    AND s.source_type='ROOM_MESSAGE' AND s.source_id=OLD.message_id) FOR UPDATE
 LOOP
  next_version := entry_row.version+1;
  SELECT jsonb_agg(CASE WHEN p->'source_keys' ? ('ROOM_MESSAGE:'||OLD.message_id::text)
   THEN p||'{"text":null,"invalidated":true}'::jsonb ELSE p END ORDER BY ord)
   INTO updated_payload FROM jsonb_array_elements(entry_row.payload_json->'paragraphs') WITH ORDINALITY AS a(p,ord);
  UPDATE companion_journal_entries SET state='NEEDS_REVIEW',version=next_version,updated_at=now(),
   payload_json=entry_row.payload_json||jsonb_build_object('paragraphs',updated_payload,'state','NEEDS_REVIEW','version',next_version,'updated_at',now())
   WHERE entry_id=entry_row.entry_id AND account_id=OLD.account_id;
 END LOOP;
 RETURN OLD;
END $$;
CREATE TRIGGER room_journal_source_delete BEFORE DELETE ON companion_room_messages
 FOR EACH ROW EXECUTE FUNCTION app.redact_deleted_room_journal_source();
INSERT INTO schema_migrations(migration_id) VALUES('092_room_journal.sql');
COMMIT;
