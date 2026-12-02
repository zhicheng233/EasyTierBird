use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        db.execute_unprepared("ALTER TABLE users ADD COLUMN oidc_issuer TEXT")
            .await?;
        db.execute_unprepared("ALTER TABLE users ADD COLUMN oidc_subject TEXT")
            .await?;
        db.execute_unprepared(
            "CREATE UNIQUE INDEX idx_users_oidc_identity ON users(oidc_issuer, oidc_subject) \
             WHERE oidc_issuer IS NOT NULL AND oidc_subject IS NOT NULL",
        )
        .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        db.execute_unprepared("DROP INDEX idx_users_oidc_identity")
            .await?;
        db.execute_unprepared("ALTER TABLE users DROP COLUMN oidc_subject")
            .await?;
        db.execute_unprepared("ALTER TABLE users DROP COLUMN oidc_issuer")
            .await?;
        Ok(())
    }
}
