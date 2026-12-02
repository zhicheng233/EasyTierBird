use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(
                "ALTER TABLE networks ADD COLUMN acl_groups TEXT NOT NULL DEFAULT '[]'",
            )
            .await?;
        manager.get_connection().execute_unprepared("ALTER TABLE networks ADD COLUMN transport_profile TEXT NOT NULL DEFAULT 'balanced'").await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared("ALTER TABLE networks DROP COLUMN transport_profile")
            .await?;
        manager
            .get_connection()
            .execute_unprepared("ALTER TABLE networks DROP COLUMN acl_groups")
            .await?;
        Ok(())
    }
}
