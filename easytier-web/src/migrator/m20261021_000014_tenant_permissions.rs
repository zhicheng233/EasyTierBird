use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

const PERMISSIONS: &str = "'network:read','network:write','device:read','device:approve','device:revoke','policy:read','policy:write','relay:read','relay:write','audit:read'";

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        for name in [
            "network:read",
            "network:write",
            "device:read",
            "device:approve",
            "device:revoke",
            "policy:read",
            "policy:write",
            "relay:read",
            "relay:write",
            "audit:read",
        ] {
            db.execute_unprepared(&format!(
                "INSERT OR IGNORE INTO permissions(name) VALUES ('{name}')"
            ))
            .await?;
        }
        // Every local account owns its tenant; admins retain the same capabilities.
        db.execute_unprepared(&format!(
            "INSERT INTO groups_permissions(group_id, permission_id) \
             SELECT g.id, p.id FROM groups g CROSS JOIN permissions p \
             WHERE g.name IN ('users', 'admins') AND p.name IN ({PERMISSIONS}) \
             AND NOT EXISTS (SELECT 1 FROM groups_permissions gp \
                 WHERE gp.group_id = g.id AND gp.permission_id = p.id)"
        ))
        .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        db.execute_unprepared(&format!("DELETE FROM groups_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE name IN ({PERMISSIONS}))")).await?;
        db.execute_unprepared(&format!(
            "DELETE FROM permissions WHERE name IN ({PERMISSIONS})"
        ))
        .await?;
        Ok(())
    }
}
