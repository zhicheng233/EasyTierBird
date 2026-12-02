use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        for sql in [
            "CREATE TABLE enrollment_keys (
                id TEXT PRIMARY KEY NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                network_id TEXT, token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL,
                max_uses INTEGER NOT NULL CHECK (max_uses > 0),
                used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count BETWEEN 0 AND max_uses),
                default_groups_json TEXT NOT NULL, created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                created_at INTEGER NOT NULL, revoked_at INTEGER
            )",
            "CREATE TABLE device_credentials (
                id TEXT PRIMARY KEY NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                machine_id TEXT, enrollment_key_id TEXT REFERENCES enrollment_keys(id),
                token_hash TEXT NOT NULL UNIQUE,
                status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'revoked', 'expired')),
                expires_at INTEGER, created_at INTEGER NOT NULL, approved_at INTEGER, revoked_at INTEGER,
                last_seen_at INTEGER
            )",
            "CREATE INDEX credentials_machine ON device_credentials(user_id, machine_id)",
            "ALTER TABLE devices ADD COLUMN status TEXT NOT NULL DEFAULT 'legacy'
                CHECK (status IN ('legacy', 'pending', 'active', 'revoked', 'expired'))",
            "ALTER TABLE devices ADD COLUMN credential_id TEXT REFERENCES device_credentials(id)",
            "ALTER TABLE devices ADD COLUMN approved_at INTEGER",
            "ALTER TABLE devices ADD COLUMN revoked_at INTEGER",
            "ALTER TABLE devices ADD COLUMN last_auth_error TEXT",
            "CREATE TABLE audit_events (
                id TEXT PRIMARY KEY NOT NULL, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                event_type TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL,
                details TEXT NOT NULL, request_metadata TEXT NOT NULL, created_at INTEGER NOT NULL
            )",
            "CREATE INDEX audit_events_tenant_time ON audit_events(user_id, created_at DESC, id)",
        ] {
            db.execute_unprepared(sql).await?;
        }
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        for sql in [
            "DROP TABLE audit_events",
            "ALTER TABLE devices DROP COLUMN last_auth_error",
            "ALTER TABLE devices DROP COLUMN revoked_at",
            "ALTER TABLE devices DROP COLUMN approved_at",
            "ALTER TABLE devices DROP COLUMN credential_id",
            "ALTER TABLE devices DROP COLUMN status",
            "DROP TABLE device_credentials",
            "DROP TABLE enrollment_keys",
        ] {
            db.execute_unprepared(sql).await?;
        }
        Ok(())
    }
}
