use std::collections::HashSet;

use axum_login::{AuthUser, AuthnBackend, AuthzBackend, UserId};
use password_auth::verify_password;
use sea_orm::{
    ColumnTrait, EntityTrait, FromQueryResult, IntoActiveModel, JoinType, QueryFilter,
    QuerySelect as _, RelationTrait, Set,
};
use serde::{Deserialize, Serialize};
use tokio::task;

use crate::db::{self, entity};

#[derive(Clone, Serialize, Deserialize)]
pub struct User {
    pub(crate) db_user: entity::users::Model,
    pub tokens: Vec<String>,
}

// Here we've implemented `Debug` manually to avoid accidentally logging the
// password hash.
impl std::fmt::Debug for User {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("User")
            .field("id", &self.db_user.id)
            .field("username", &self.db_user.username)
            .field("password", &"[redacted]")
            .finish()
    }
}

impl AuthUser for User {
    type Id = i32;

    fn id(&self) -> Self::Id {
        self.db_user.id
    }

    fn session_auth_hash(&self) -> &[u8] {
        self.db_user.password.as_bytes() // We use the password hash as the auth
        // hash--what this means
        // is when the user changes their password the
        // auth session becomes invalid.
    }
}

// This allows us to extract the authentication fields from forms. We use this
// to authenticate requests with the backend.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Credentials {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RegisterNewUser {
    pub credentials: Credentials,
    pub captcha: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ChangePassword {
    pub new_password: String,
}

#[derive(Debug, Clone)]
pub struct Backend {
    db: db::Db,
}

impl Backend {
    pub fn new(db: db::Db) -> Self {
        Self { db }
    }

    pub fn db(&self) -> &db::Db {
        &self.db
    }

    pub async fn register_new_user(&self, new_user: &RegisterNewUser) -> anyhow::Result<()> {
        let hashed_password = password_auth::generate_hash(new_user.credentials.password.as_str());
        self.db
            .create_user_and_join_users_group(&new_user.credentials.username, hashed_password)
            .await?;
        Ok(())
    }

    /// Resolve verified identities by issuer and subject without implicitly linking local accounts.
    pub async fn find_or_create_oidc_user(
        &self,
        issuer: &str,
        subject: &str,
        username: &str,
    ) -> anyhow::Result<User> {
        use entity::users;

        let pool = self.db.inner();
        let existing_id: Option<i32> =
            sqlx::query_scalar("SELECT id FROM users WHERE oidc_issuer = ? AND oidc_subject = ?")
                .bind(issuer)
                .bind(subject)
                .fetch_optional(&pool)
                .await?;

        let db_user = if let Some(id) = existing_id {
            sqlx::query("UPDATE users SET display_username = ? WHERE id = ? AND (display_username IS NULL OR display_username != ?)")
                .bind(username)
                .bind(id)
                .bind(username)
                .execute(&pool)
                .await?;
            users::Entity::find_by_id(id)
                .one(self.db.orm_db())
                .await?
                .ok_or_else(|| anyhow::anyhow!("OIDC user no longer exists"))?
        } else {
            let password = tokio::task::spawn_blocking(|| {
                password_auth::generate_hash(uuid::Uuid::new_v4().to_string())
            })
            .await?;
            let mut tx = pool.begin().await?;
            let id = sqlx::query(
                "INSERT INTO users (username, password, oidc_issuer, oidc_subject, display_username) VALUES (?, ?, ?, ?, ?)",
            )
            .bind(username)
            .bind(password)
            .bind(issuer)
            .bind(subject)
            .bind(username)
            .execute(&mut *tx)
            .await?
            .last_insert_rowid();
            sqlx::query("INSERT INTO users_groups (user_id, group_id) SELECT ?, id FROM groups WHERE name = 'users'")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            users::Entity::find_by_id(id as i32)
                .one(self.db.orm_db())
                .await?
                .ok_or_else(|| anyhow::anyhow!("OIDC user no longer exists"))?
        };
        Ok(User {
            tokens: vec![db_user.username.clone()],
            db_user,
        })
    }

    /// Replace only memberships in the reserved OIDC namespace, atomically.
    pub async fn sync_oidc_groups(&self, user_id: i32, groups: &[String]) -> anyhow::Result<()> {
        let pool = self.db.inner();
        let mut tx = pool.begin().await?;
        sqlx::query("DELETE FROM users_groups WHERE user_id = ? AND group_id IN (SELECT id FROM groups WHERE substr(name, 1, 5) = 'oidc:')")
            .bind(user_id).execute(&mut *tx).await?;
        for group in groups
            .iter()
            .filter(|group| !group.is_empty())
            .collect::<HashSet<_>>()
        {
            let name = format!("oidc:{group}");
            sqlx::query("INSERT INTO groups (name) VALUES (?) ON CONFLICT(name) DO NOTHING")
                .bind(&name)
                .execute(&mut *tx)
                .await?;
            sqlx::query("INSERT INTO users_groups (user_id, group_id) SELECT ?, id FROM groups WHERE name = ?")
                .bind(user_id).bind(&name).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn change_password(
        &self,
        id: <User as AuthUser>::Id,
        req: &ChangePassword,
    ) -> anyhow::Result<()> {
        let hashed_password = password_auth::generate_hash(req.new_password.as_str());

        use entity::users;

        let mut user = users::Entity::find_by_id(id)
            .one(self.db.orm_db())
            .await?
            .ok_or(anyhow::anyhow!("User not found"))?
            .into_active_model();
        user.password = Set(hashed_password.clone());

        entity::users::Entity::update(user)
            .exec(self.db.orm_db())
            .await?;

        Ok(())
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Sqlx(#[from] sea_orm::DbErr),

    #[error(transparent)]
    TaskJoin(#[from] task::JoinError),
}

impl AuthnBackend for Backend {
    type User = User;
    type Credentials = Credentials;
    type Error = Error;

    async fn authenticate(
        &self,
        creds: Self::Credentials,
    ) -> Result<Option<Self::User>, Self::Error> {
        let user = entity::users::Entity::find()
            .filter(entity::users::Column::Username.eq(creds.username))
            .one(self.db.orm_db())
            .await?;
        task::spawn_blocking(|| {
            // We're using password-based authentication--this works by comparing our form
            // input with an argon2 password hash.
            Ok(user
                .filter(|user| verify_password(creds.password, &user.password).is_ok())
                .map(|user| User {
                    db_user: user.clone(),
                    tokens: vec![user.username.clone()],
                }))
        })
        .await?
    }

    async fn get_user(&self, user_id: &UserId<Self>) -> Result<Option<Self::User>, Self::Error> {
        let mut user = entity::users::Entity::find()
            .filter(entity::users::Column::Id.eq(*user_id))
            .one(self.db.orm_db())
            .await?;

        if let Some(u) = &mut user {
            let mut user = User {
                db_user: u.clone(),
                tokens: vec![],
            };
            // username is a token
            user.tokens.push(u.username.clone());
            Ok(Some(user))
        } else {
            Ok(None)
        }
    }
}

#[derive(Debug, Clone, Eq, PartialEq, Hash, FromQueryResult)]
pub struct Permission {
    pub name: String,
}

impl From<&str> for Permission {
    fn from(name: &str) -> Self {
        Permission {
            name: name.to_string(),
        }
    }
}

impl AuthzBackend for Backend {
    type Permission = Permission;

    async fn get_group_permissions(
        &self,
        user: &Self::User,
    ) -> Result<HashSet<Self::Permission>, Self::Error> {
        let permissions = entity::users::Entity::find()
            .filter(entity::users::Column::Id.eq(user.id()))
            .column_as(entity::permissions::Column::Name, "name")
            .join(
                JoinType::InnerJoin,
                entity::users::Relation::UsersGroups.def(),
            )
            .join(
                JoinType::InnerJoin,
                entity::users_groups::Relation::Groups.def(),
            )
            .join(
                JoinType::InnerJoin,
                entity::groups::Relation::GroupsPermissions.def(),
            )
            .join(
                JoinType::InnerJoin,
                entity::groups_permissions::Relation::Permissions.def(),
            )
            .into_model::<Self::Permission>()
            .all(self.db.orm_db())
            .await?;

        Ok(permissions.into_iter().collect())
    }
}

// We use a type alias for convenience.
//
// Note that we've supplied our concrete backend here.
pub type AuthSession = axum_login::AuthSession<Backend>;

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn oidc_identity_is_stable_and_cannot_claim_another_subject() {
        let backend = Backend::new(db::Db::memory_db().await);
        let first = backend
            .find_or_create_oidc_user("https://issuer", "sub", "alice")
            .await
            .unwrap();
        let renamed = backend
            .find_or_create_oidc_user("https://issuer", "sub", "renamed")
            .await
            .unwrap();
        // Username remains the legacy bearer identity, not a mutable display claim.
        assert_eq!(renamed.db_user.username, "alice");
        let display: String = sqlx::query_scalar("SELECT display_username FROM users WHERE id = ?")
            .bind(first.id())
            .fetch_one(&backend.db.inner())
            .await
            .unwrap();
        assert_eq!(display, "renamed");
        assert_eq!(first.id(), renamed.id());
        assert!(
            backend
                .find_or_create_oidc_user("https://other", "sub", "alice")
                .await
                .is_err()
        );
        let other = backend
            .find_or_create_oidc_user("https://other", "sub", "bob")
            .await
            .unwrap();
        assert_ne!(first.id(), other.id());
    }

    #[tokio::test]
    async fn renamed_oidc_claim_cannot_claim_a_local_account_or_change_memberships() {
        let backend = Backend::new(db::Db::memory_db().await);
        let user = backend
            .find_or_create_oidc_user("issuer", "subject", "original")
            .await
            .unwrap();
        backend
            .sync_oidc_groups(user.id(), &["staff".into()])
            .await
            .unwrap();
        backend
            .register_new_user(&RegisterNewUser {
                credentials: Credentials {
                    username: "local".into(),
                    password: "password".into(),
                },
                captcha: String::new(),
            })
            .await
            .unwrap();

        let renamed = backend
            .find_or_create_oidc_user("issuer", "subject", "local")
            .await
            .unwrap();
        assert_eq!(renamed.id(), user.id());
        assert_eq!(renamed.db_user.username, "original");
        let display: String = sqlx::query_scalar("SELECT display_username FROM users WHERE id = ?")
            .bind(user.id())
            .fetch_one(&backend.db.inner())
            .await
            .unwrap();
        assert_eq!(display, "local");
        let names: Vec<String> = sqlx::query_scalar("SELECT groups.name FROM groups JOIN users_groups ON groups.id = users_groups.group_id WHERE users_groups.user_id = ? ORDER BY groups.name")
            .bind(user.id())
            .fetch_all(&backend.db.inner())
            .await
            .unwrap();
        assert_eq!(names, vec!["oidc:staff", "users"]);
        assert!(
            backend
                .authenticate(Credentials {
                    username: "local".into(),
                    password: "password".into()
                })
                .await
                .unwrap()
                .is_some()
        );
    }

    #[tokio::test]
    async fn oidc_cannot_claim_local_password_account() {
        let backend = Backend::new(db::Db::memory_db().await);
        backend
            .register_new_user(&RegisterNewUser {
                credentials: Credentials {
                    username: "local".into(),
                    password: "password".into(),
                },
                captcha: String::new(),
            })
            .await
            .unwrap();
        assert!(
            backend
                .find_or_create_oidc_user("issuer", "subject", "local")
                .await
                .is_err()
        );
        assert!(
            backend
                .authenticate(Credentials {
                    username: "local".into(),
                    password: "password".into()
                })
                .await
                .unwrap()
                .is_some()
        );
    }

    #[tokio::test]
    async fn oidc_sync_preserves_local_memberships_and_replaces_managed_groups() {
        let backend = Backend::new(db::Db::memory_db().await);
        let user = backend
            .find_or_create_oidc_user("issuer", "subject", "alice")
            .await
            .unwrap();
        let pool = backend.db.inner();
        sqlx::query("INSERT INTO groups (name) VALUES ('local-admin')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO users_groups (user_id, group_id) SELECT ?, id FROM groups WHERE name = 'local-admin'").bind(user.id()).execute(&pool).await.unwrap();
        backend
            .sync_oidc_groups(user.id(), &["staff".into(), "staff".into()])
            .await
            .unwrap();
        backend
            .sync_oidc_groups(user.id(), &["engineering".into()])
            .await
            .unwrap();
        let names: Vec<String> = sqlx::query_scalar("SELECT groups.name FROM groups JOIN users_groups ON groups.id = users_groups.group_id WHERE users_groups.user_id = ? ORDER BY groups.name").bind(user.id()).fetch_all(&pool).await.unwrap();
        assert_eq!(names, vec!["local-admin", "oidc:engineering", "users"]);
        backend.sync_oidc_groups(user.id(), &[]).await.unwrap();
        let names: Vec<String> = sqlx::query_scalar("SELECT groups.name FROM groups JOIN users_groups ON groups.id = users_groups.group_id WHERE users_groups.user_id = ? ORDER BY groups.name").bind(user.id()).fetch_all(&pool).await.unwrap();
        assert_eq!(names, vec!["local-admin", "users"]);
    }

    #[tokio::test]
    async fn group_permissions_are_scoped_to_the_requested_user() {
        let backend = Backend::new(db::Db::memory_db().await);
        let alice = backend
            .find_or_create_oidc_user("issuer", "alice", "alice")
            .await
            .unwrap();
        let bob = backend
            .find_or_create_oidc_user("issuer", "bob", "bob")
            .await
            .unwrap();
        sqlx::query("DELETE FROM users_groups WHERE user_id = ?")
            .bind(bob.id())
            .execute(&backend.db.inner())
            .await
            .unwrap();
        let alice_permissions = backend.get_group_permissions(&alice).await.unwrap();
        let bob_permissions = backend.get_group_permissions(&bob).await.unwrap();
        assert!(alice_permissions.contains(&Permission::from("network:write")));
        assert!(bob_permissions.is_empty());
    }
}
