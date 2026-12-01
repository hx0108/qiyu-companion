BEGIN;
-- References and authorization audit only: deliberately no text/payload column.
CREATE TABLE companion_share_grants (
 grant_id uuid PRIMARY KEY,
 account_id uuid NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
 domain text NOT NULL DEFAULT 'SHARED_REAL' CHECK(domain='SHARED_REAL'),
 source_type text NOT NULL CHECK(source_type IN ('MESSAGE','RELATIONSHIP_ASSET','ROOM_MESSAGE')),
 source_id uuid NOT NULL,
 source_version bigint NOT NULL CHECK(source_version>0),
 origin_character_id uuid,
 origin_room_id uuid,
 target_character_id uuid,
 target_room_id uuid,
 revocation_epoch bigint NOT NULL CHECK(revocation_epoch>=0),
 state text NOT NULL CHECK(state IN ('ACTIVE','REVOKED')),
 version bigint NOT NULL CHECK(version>0),
 granted_at timestamptz NOT NULL,
 revoked_at timestamptz,
 CHECK((target_character_id IS NULL)<>(target_room_id IS NULL)),
 CHECK((source_type='ROOM_MESSAGE' AND origin_room_id IS NOT NULL AND origin_character_id IS NULL) OR (source_type<>'ROOM_MESSAGE' AND origin_character_id IS NOT NULL AND origin_room_id IS NULL)),
 CHECK((state='ACTIVE' AND revoked_at IS NULL) OR (state='REVOKED' AND revoked_at IS NOT NULL)),
 FOREIGN KEY(origin_character_id,account_id) REFERENCES characters(character_id,account_id) ON DELETE CASCADE,
 FOREIGN KEY(origin_room_id,account_id) REFERENCES companion_rooms(room_id,account_id) ON DELETE CASCADE,
 FOREIGN KEY(target_character_id,account_id) REFERENCES characters(character_id,account_id) ON DELETE CASCADE,
 FOREIGN KEY(target_room_id,account_id) REFERENCES companion_rooms(room_id,account_id) ON DELETE CASCADE
);
CREATE INDEX companion_share_target_room ON companion_share_grants(account_id,target_room_id) WHERE target_room_id IS NOT NULL;
CREATE INDEX companion_share_target_character ON companion_share_grants(account_id,target_character_id) WHERE target_character_id IS NOT NULL;
CREATE INDEX companion_share_source ON companion_share_grants(account_id,source_type,source_id);
CREATE UNIQUE INDEX companion_share_active_unique ON companion_share_grants(account_id,source_type,source_id,source_version,revocation_epoch,COALESCE(target_character_id,'00000000-0000-0000-0000-000000000000'::uuid),COALESCE(target_room_id,'00000000-0000-0000-0000-000000000000'::uuid)) WHERE state='ACTIVE';
ALTER TABLE companion_share_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE companion_share_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY companion_share_grants_scope ON companion_share_grants FOR ALL TO qiyu_app USING(account_id=app.current_account_id()) WITH CHECK(account_id=app.current_account_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON companion_share_grants TO qiyu_app;
INSERT INTO schema_migrations(migration_id) VALUES('094_companion_share_grants.sql');
COMMIT;
