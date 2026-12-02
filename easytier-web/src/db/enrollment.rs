use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::{RngCore as _, rngs::OsRng};
use sea_orm::DbErr;
use sha2::{Digest as _, Sha256};
use sqlx::{Sqlite, Transaction};
use uuid::Uuid;

use super::{Db, DeviceHeartbeatRecord, UserIdInDb, central_intent, sqlx_db_error};

pub(crate) struct EnrollmentAuth {
    pub user_id: UserIdInDb,
    pub pending: bool,
    pub assigned_node_token: Option<String>,
}

#[derive(serde::Serialize, sqlx::FromRow)]
pub(crate) struct EnrollmentKey {
    pub id: String,
    pub network_id: Option<String>,
    pub expires_at: i64,
    pub remaining_uses: i64,
    pub revoked_at: Option<i64>,
}

#[derive(serde::Serialize, sqlx::FromRow)]
pub(crate) struct AuditEvent {
    id: String,
    actor_user_id: Option<UserIdInDb>,
    event_type: String,
    target_type: String,
    target_id: String,
    details: String,
    request_metadata: String,
    created_at: i64,
}

fn digest(token: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(token.as_bytes()))
}

fn new_token(prefix: &str) -> String {
    let mut bytes = [0; 32];
    OsRng.fill_bytes(&mut bytes);
    format!("{prefix}{}", URL_SAFE_NO_PAD.encode(bytes))
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

pub(super) async fn audit(
    tx: &mut Transaction<'_, Sqlite>,
    user: UserIdInDb,
    actor: Option<UserIdInDb>,
    event: &str,
    target: &str,
    id: &str,
) -> Result<(), DbErr> {
    sqlx::query("INSERT INTO audit_events VALUES (?, ?, ?, ?, ?, ?, '{}', '{}', ?)")
        .bind(Uuid::new_v4().to_string())
        .bind(user)
        .bind(actor)
        .bind(event)
        .bind(target)
        .bind(id)
        .bind(now())
        .execute(&mut **tx)
        .await
        .map_err(sqlx_db_error)?;
    Ok(())
}

impl Db {
    pub(crate) fn is_enrollment_token(token: &str) -> bool {
        token.starts_with("ets_") || token.starts_with("etn_")
    }

    pub(crate) async fn authenticate_enrollment(
        &self,
        record: &DeviceHeartbeatRecord,
        token: &str,
    ) -> Result<Option<EnrollmentAuth>, DbErr> {
        // The session worker holds the enrollment lock through publication.

        let mut tx = self
            .db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlx_db_error)?;
        let timestamp = now();
        let machine = record.machine_id.to_string();
        let hash = digest(token);
        let mut assigned_node_token = None;
        let (user_id, credential, pending) = if token.starts_with("etn_") {
            let Some((user, id, status, expires, bound_machine)) = sqlx::query_as::<_, (UserIdInDb, String, String, Option<i64>, Option<String>)>(
                "SELECT c.user_id, c.id, c.status, c.expires_at, c.machine_id FROM device_credentials c
                 WHERE c.token_hash = ?",
            ).bind(&hash).fetch_optional(&mut *tx).await.map_err(sqlx_db_error)? else { return Ok(None) };
            let current = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (SELECT 1 FROM devices WHERE user_id = ? AND machine_id = ? AND credential_id = ?)",
            ).bind(user).bind(&machine).bind(&id).fetch_one(&mut *tx).await.map_err(sqlx_db_error)?;
            if bound_machine.as_deref() != Some(machine.as_str()) || !current {
                audit(
                    &mut tx,
                    user,
                    None,
                    "device.auth_rejected",
                    "device",
                    &machine,
                )
                .await?;
                tx.commit().await.map_err(sqlx_db_error)?;
                return Ok(None);
            }
            if expires.is_some_and(|expires| expires <= timestamp)
                && matches!(status.as_str(), "active" | "pending")
            {
                sqlx::query("UPDATE device_credentials SET status = 'expired' WHERE id = ?")
                    .bind(&id)
                    .execute(&mut *tx)
                    .await
                    .map_err(sqlx_db_error)?;
                sqlx::query("UPDATE devices SET status = 'expired', last_auth_error = 'credential expired' WHERE credential_id = ?").bind(&id).execute(&mut *tx).await.map_err(sqlx_db_error)?;
                audit(
                    &mut tx,
                    user,
                    None,
                    "credential.expired",
                    "device",
                    &machine,
                )
                .await?;
                tx.commit().await.map_err(sqlx_db_error)?;
                return Ok(None);
            }
            if !matches!(status.as_str(), "active" | "pending") {
                audit(
                    &mut tx,
                    user,
                    None,
                    "device.auth_rejected",
                    "device",
                    &machine,
                )
                .await?;
                tx.commit().await.map_err(sqlx_db_error)?;
                return Ok(None);
            }
            (user, id, status == "pending")
        } else if token.starts_with("ets_") {
            let Some((user, key, expires, revoked)) = sqlx::query_as::<_, (UserIdInDb, String, i64, Option<i64>)>(
                "SELECT user_id, id, expires_at, revoked_at FROM enrollment_keys WHERE token_hash = ?",
            ).bind(&hash).fetch_optional(&mut *tx).await.map_err(sqlx_db_error)? else { return Ok(None) };
            if expires <= timestamp || revoked.is_some() {
                audit(
                    &mut tx,
                    user,
                    None,
                    "device.auth_rejected",
                    "device",
                    &machine,
                )
                .await?;
                tx.commit().await.map_err(sqlx_db_error)?;
                return Ok(None);
            }
            let blocked = sqlx::query_scalar::<_, bool>("SELECT EXISTS (SELECT 1 FROM blocked_devices WHERE user_id = ? AND machine_id = ?)")
                .bind(user).bind(&machine).fetch_one(&mut *tx).await.map_err(sqlx_db_error)?;
            if blocked {
                audit(
                    &mut tx,
                    user,
                    None,
                    "device.auth_rejected",
                    "device",
                    &machine,
                )
                .await?;
                tx.commit().await.map_err(sqlx_db_error)?;
                return Ok(None);
            }
            let previous = sqlx::query_as::<_, (String, Option<String>, Option<String>)>(
                "SELECT d.status, d.credential_id, c.enrollment_key_id FROM devices d LEFT JOIN device_credentials c ON c.id = d.credential_id WHERE d.user_id = ? AND d.machine_id = ?",
            ).bind(user).bind(&machine).fetch_optional(&mut *tx).await.map_err(sqlx_db_error)?;
            let id = match previous {
                Some((status, Some(id), Some(origin))) if status == "pending" && origin == key => {
                    let unconfirmed = sqlx::query_scalar::<_, bool>(
                        "SELECT last_seen_at IS NULL FROM device_credentials WHERE id = ?",
                    )
                    .bind(&id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(sqlx_db_error)?;
                    if !unconfirmed {
                        audit(
                            &mut tx,
                            user,
                            None,
                            "device.auth_rejected",
                            "device",
                            &machine,
                        )
                        .await?;
                        tx.commit().await.map_err(sqlx_db_error)?;
                        return Ok(None);
                    }
                    id
                }
                Some(_) => {
                    audit(
                        &mut tx,
                        user,
                        None,
                        "device.auth_rejected",
                        "device",
                        &machine,
                    )
                    .await?;
                    tx.commit().await.map_err(sqlx_db_error)?;
                    return Ok(None);
                }
                None => {
                    let changed = sqlx::query("UPDATE enrollment_keys SET used_count = used_count + 1 WHERE id = ? AND used_count < max_uses")
                        .bind(&key).execute(&mut *tx).await.map_err(sqlx_db_error)?.rows_affected();
                    if changed == 0 {
                        audit(
                            &mut tx,
                            user,
                            None,
                            "device.auth_rejected",
                            "device",
                            &machine,
                        )
                        .await?;
                        tx.commit().await.map_err(sqlx_db_error)?;
                        return Ok(None);
                    }
                    Uuid::new_v4().to_string()
                }
            };
            let issued = new_token("etn_");
            sqlx::query("INSERT INTO device_credentials (id,user_id,machine_id,enrollment_key_id,token_hash,status,created_at)
                         VALUES (?, ?, ?, ?, ?, 'pending', ?) ON CONFLICT(id) DO UPDATE SET token_hash = excluded.token_hash")
                .bind(&id).bind(user).bind(&machine).bind(&key).bind(digest(&issued)).bind(timestamp)
                .execute(&mut *tx).await.map_err(sqlx_db_error)?;
            audit(
                &mut tx,
                user,
                None,
                "device.enrollment_pending",
                "device",
                &machine,
            )
            .await?;
            assigned_node_token = Some(issued);
            (user, id, true)
        } else {
            return Ok(None);
        };

        let blocked = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM blocked_devices WHERE user_id = ? AND machine_id = ?)",
        )
        .bind(user_id)
        .bind(&machine)
        .fetch_one(&mut *tx)
        .await
        .map_err(sqlx_db_error)?;
        if blocked {
            audit(
                &mut tx,
                user_id,
                None,
                "device.auth_rejected",
                "device",
                &machine,
            )
            .await?;
            tx.commit().await.map_err(sqlx_db_error)?;
            return Ok(None);
        }
        let seen = chrono::Utc::now().fixed_offset();
        sqlx::query("INSERT INTO devices (user_id,machine_id,hostname,easytier_version,device_os,client_url,first_seen_time,last_seen_time,status,credential_id)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id,machine_id) DO UPDATE SET
                     hostname = excluded.hostname, easytier_version = excluded.easytier_version, device_os = excluded.device_os,
                     client_url = excluded.client_url, last_seen_time = excluded.last_seen_time, last_auth_error = NULL")
            .bind(user_id).bind(&machine).bind(&record.hostname).bind(&record.easytier_version).bind(&record.device_os)
            .bind(&record.client_url).bind(seen).bind(seen).bind(if pending { "pending" } else { "active" }).bind(&credential)
            .execute(&mut *tx).await.map_err(sqlx_db_error)?;
        if assigned_node_token.is_none() {
            sqlx::query("UPDATE device_credentials SET last_seen_at = ? WHERE id = ?")
                .bind(timestamp)
                .bind(credential)
                .execute(&mut *tx)
                .await
                .map_err(sqlx_db_error)?;
        }
        tx.commit().await.map_err(sqlx_db_error)?;
        Ok(Some(EnrollmentAuth {
            user_id,
            pending,
            assigned_node_token,
        }))
    }

    pub(crate) async fn create_enrollment_key(
        &self,
        user: UserIdInDb,
        network: Option<Uuid>,
        ttl: u32,
        uses: u32,
        groups: &[String],
    ) -> Result<(EnrollmentKey, String), DbErr> {
        let id = Uuid::new_v4().to_string();
        let token = new_token("ets_");
        let created = now();
        let expires_at = created + i64::from(ttl);
        let network_id = network.map(|id| id.to_string());
        let groups = serde_json::to_string(groups).map_err(|err| DbErr::Json(err.to_string()))?;
        let mut tx = self
            .db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlx_db_error)?;
        sqlx::query("INSERT INTO enrollment_keys (id,user_id,network_id,token_hash,expires_at,max_uses,default_groups_json,created_by,created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(&id).bind(user).bind(&network_id).bind(digest(&token)).bind(expires_at).bind(i64::from(uses)).bind(groups).bind(user).bind(created)
            .execute(&mut *tx).await.map_err(sqlx_db_error)?;
        audit(
            &mut tx,
            user,
            Some(user),
            "enrollment_key.created",
            "enrollment_key",
            &id,
        )
        .await?;
        tx.commit().await.map_err(sqlx_db_error)?;
        Ok((
            EnrollmentKey {
                id,
                network_id,
                expires_at,
                remaining_uses: i64::from(uses),
                revoked_at: None,
            },
            token,
        ))
    }

    pub(crate) async fn list_enrollment_keys(
        &self,
        user: UserIdInDb,
    ) -> Result<Vec<EnrollmentKey>, DbErr> {
        sqlx::query_as("SELECT id, network_id, expires_at, max_uses - used_count AS remaining_uses, revoked_at FROM enrollment_keys WHERE user_id = ? ORDER BY created_at DESC, id")
            .bind(user).fetch_all(&self.db).await.map_err(sqlx_db_error)
    }

    pub(crate) async fn revoke_enrollment_key(
        &self,
        user: UserIdInDb,
        id: Uuid,
    ) -> Result<bool, DbErr> {
        let id = id.to_string();
        let mut tx = self
            .db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlx_db_error)?;
        let result = sqlx::query("UPDATE enrollment_keys SET revoked_at = ? WHERE user_id = ? AND id = ? AND revoked_at IS NULL")
            .bind(now()).bind(user).bind(&id).execute(&mut *tx).await.map_err(sqlx_db_error)?;
        if result.rows_affected() == 0 {
            return Ok(false);
        }
        audit(
            &mut tx,
            user,
            Some(user),
            "enrollment_key.revoked",
            "enrollment_key",
            &id,
        )
        .await?;
        tx.commit().await.map_err(sqlx_db_error)?;
        Ok(true)
    }

    pub(crate) async fn list_audit_events(
        &self,
        user: UserIdInDb,
    ) -> Result<Vec<AuditEvent>, DbErr> {
        sqlx::query_as("SELECT id, actor_user_id, event_type, target_type, target_id, details, request_metadata, created_at FROM audit_events WHERE user_id = ? ORDER BY created_at DESC, id LIMIT 200")
            .bind(user).fetch_all(&self.db).await.map_err(sqlx_db_error)
    }

    pub(crate) async fn revoke_or_rotate_device(
        &self,
        user: UserIdInDb,
        machine_id: Uuid,
        rotate: bool,
    ) -> Result<Option<Option<String>>, DbErr> {
        let machine = machine_id.to_string();
        let mut tx = self
            .db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlx_db_error)?;
        let timestamp = now();
        let status = sqlx::query_scalar::<_, String>(
            "SELECT status FROM devices WHERE user_id = ? AND machine_id = ?",
        )
        .bind(user)
        .bind(&machine)
        .fetch_optional(&mut *tx)
        .await
        .map_err(sqlx_db_error)?;
        let Some(status) = status else {
            return Ok(None);
        };
        if rotate && status != "active" {
            return Ok(None);
        }
        sqlx::query("UPDATE device_credentials SET status = 'revoked', revoked_at = ? WHERE user_id = ? AND machine_id = ? AND status != 'revoked'")
            .bind(timestamp).bind(user).bind(&machine).execute(&mut *tx).await.map_err(sqlx_db_error)?;
        let token = if rotate {
            let token = new_token("etn_");
            let credential = Uuid::new_v4().to_string();
            sqlx::query("INSERT INTO device_credentials (id,user_id,machine_id,token_hash,status,created_at,approved_at) VALUES (?, ?, ?, ?, 'active', ?, ?)")
                .bind(&credential).bind(user).bind(&machine).bind(digest(&token)).bind(timestamp).bind(timestamp).execute(&mut *tx).await.map_err(sqlx_db_error)?;
            sqlx::query(
                "UPDATE devices SET credential_id = ? WHERE user_id = ? AND machine_id = ?",
            )
            .bind(credential)
            .bind(user)
            .bind(&machine)
            .execute(&mut *tx)
            .await
            .map_err(sqlx_db_error)?;
            Some(token)
        } else {
            sqlx::query("UPDATE devices SET status = 'revoked', revoked_at = ? WHERE user_id = ? AND machine_id = ?")
                .bind(timestamp).bind(user).bind(&machine).execute(&mut *tx).await.map_err(sqlx_db_error)?;
            central_intent::remove_device_from_central_intents(&mut tx, user, machine_id)
                .await
                .map_err(|err| DbErr::Custom(err.to_string()))?;
            for query in [
                "DELETE FROM user_running_network_configs WHERE user_id = ? AND device_id = ?",
                "DELETE FROM managed_config_revisions WHERE user_id = ? AND device_id = ?",
            ] {
                sqlx::query(query)
                    .bind(user)
                    .bind(&machine)
                    .execute(&mut *tx)
                    .await
                    .map_err(sqlx_db_error)?;
            }
            None
        };
        audit(
            &mut tx,
            user,
            Some(user),
            if rotate {
                "device.token_rotated"
            } else {
                "device.revoked"
            },
            "device",
            &machine,
        )
        .await?;
        tx.commit().await.map_err(sqlx_db_error)?;
        Ok(Some(token))
    }

    pub(crate) async fn list_managed_devices(
        &self,
        user: UserIdInDb,
    ) -> Result<Vec<ManagedDevice>, DbErr> {
        sqlx::query_as("SELECT machine_id, hostname, status, last_seen_time AS last_seen_at FROM devices WHERE user_id = ? ORDER BY last_seen_time DESC, machine_id")
            .bind(user).fetch_all(&self.db).await.map_err(sqlx_db_error)
    }

    pub(crate) async fn device_can_join_central_network(
        &self,
        user: UserIdInDb,
        id: Uuid,
    ) -> Result<bool, DbErr> {
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM devices WHERE user_id = ? AND machine_id = ? AND status IN ('active', 'legacy'))")
            .bind(user).bind(id.to_string()).fetch_one(&self.db).await.map_err(sqlx_db_error)
    }

    pub(crate) async fn approve_device(
        &self,
        user: UserIdInDb,
        id: Uuid,
        groups: Vec<String>,
    ) -> Result<ManagedDevice, crate::central_network::service::CentralNetworkServiceError> {
        use crate::central_network::{
            model::{
                CredentialGrant, NetworkCredentialIntent, NetworkMemberIntent, member_group_name,
            },
            service::CentralNetworkServiceError as Error,
        };
        let machine = id.to_string();
        let mut tx = self
            .db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlx_db_error)?;
        let (credential, network, defaults) = sqlx::query_as::<_, (String, Option<String>, String)>(
            "SELECT c.id, k.network_id, k.default_groups_json FROM devices d
             JOIN device_credentials c ON c.id = d.credential_id JOIN enrollment_keys k ON k.id = c.enrollment_key_id
             WHERE d.user_id = ? AND d.machine_id = ? AND d.status = 'pending' AND c.status = 'pending'
               AND c.last_seen_at IS NOT NULL AND k.revoked_at IS NULL",
        ).bind(user).bind(&machine).fetch_optional(&mut *tx).await.map_err(sqlx_db_error)?
            .ok_or_else(|| Error::Conflict("device has no confirmed pending enrollment".into()))?;
        let mut names: std::collections::BTreeSet<String> =
            serde_json::from_str(&defaults).map_err(|e| Error::Database(e.to_string()))?;
        names.extend(groups);
        if let Some(network) = network {
            let network = Uuid::parse_str(&network).map_err(|e| Error::Database(e.to_string()))?;
            let mut intent = central_intent::load_intent(&mut tx, user, network)
                .await?
                .ok_or_else(|| Error::NotFound(network.to_string()))?;
            if !intent.secure_mode
                || !matches!(
                    &intent.mode,
                    crate::central_network::model::NetworkMode::Gateway { .. }
                )
            {
                return Err(Error::Conflict(
                    "network enrollment requires a secure controller gateway".into(),
                ));
            }
            let member_id = Uuid::new_v4();
            for name in &names {
                let group = intent
                    .groups
                    .iter_mut()
                    .find(|group| &group.name == name)
                    .ok_or_else(|| Error::Invalid(format!("unknown network group: {name}")))?;
                group.member_ids.push(member_id);
            }
            let credential_id = format!("member-{member_id}");
            intent.credentials.push(NetworkCredentialIntent {
                id: credential_id.clone(),
                secret: new_token(""),
                expiry_unix: now() + 365 * 86400,
                grant: CredentialGrant {
                    acl_groups: vec![member_group_name(member_id)],
                    allow_relay: false,
                    allowed_proxy_cidrs: Vec::new(),
                    reusable: false,
                },
            });
            intent.members.push(NetworkMemberIntent {
                id: member_id,
                device_id: machine.clone(),
                hostname: None,
                virtual_ipv4: None,
                allocated_ipv4: None,
                config_override: None,
                credential_id: Some(credential_id),
                acl_group_secret: None,
            });
            let prepared = central_intent::prepare_intent(intent)?;
            central_intent::persist_intent(&mut tx, &prepared).await?;
        } else if !names.is_empty() {
            return Err(Error::Invalid(
                "approval groups require a network-scoped setup key".into(),
            ));
        }
        let timestamp = now();
        sqlx::query(
            "UPDATE device_credentials SET status = 'active', approved_at = ? WHERE id = ?",
        )
        .bind(timestamp)
        .bind(credential)
        .execute(&mut *tx)
        .await
        .map_err(sqlx_db_error)?;
        let device = sqlx::query_as("UPDATE devices SET status = 'active', approved_at = ? WHERE user_id = ? AND machine_id = ? RETURNING machine_id, hostname, status, last_seen_time AS last_seen_at")
            .bind(timestamp).bind(user).bind(&machine).fetch_one(&mut *tx).await.map_err(sqlx_db_error)?;
        audit(
            &mut tx,
            user,
            Some(user),
            "device.approved",
            "device",
            &machine,
        )
        .await?;
        tx.commit().await.map_err(sqlx_db_error)?;
        Ok(device)
    }
}

#[derive(serde::Serialize, sqlx::FromRow)]
pub(crate) struct ManagedDevice {
    machine_id: String,
    hostname: String,
    status: String,
    last_seen_at: chrono::DateTime<chrono::FixedOffset>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn enrollment_requires_confirmation_and_approval_and_revocation_is_durable() {
        let db = Db::memory_db().await;
        let user = db.auto_create_user("enrollment-test").await.unwrap().id;
        let (key, setup) = db
            .create_enrollment_key(user, None, 600, 1, &[])
            .await
            .unwrap();
        let stored =
            sqlx::query_scalar::<_, String>("SELECT token_hash FROM enrollment_keys WHERE id = ?")
                .bind(&key.id)
                .fetch_one(&db.db)
                .await
                .unwrap();
        assert_eq!(stored, digest(&setup));
        assert_ne!(stored, setup);
        let mut record = DeviceHeartbeatRecord {
            user_id: 0,
            machine_id: Uuid::new_v4(),
            hostname: "node".into(),
            easytier_version: "test".into(),
            device_os: "{}".into(),
            client_url: String::new(),
        };
        let enrollment = db
            .authenticate_enrollment(&record, &setup)
            .await
            .unwrap()
            .unwrap();
        assert!(enrollment.pending);
        let node = enrollment.assigned_node_token.unwrap();
        let machine = record.machine_id;
        assert!(db.approve_device(user, machine, vec![]).await.is_err());
        record.machine_id = Uuid::new_v4();
        assert!(
            db.authenticate_enrollment(&record, &setup)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            db.authenticate_enrollment(&record, &node)
                .await
                .unwrap()
                .is_none()
        );
        record.machine_id = machine;
        assert!(
            db.authenticate_enrollment(&record, &node)
                .await
                .unwrap()
                .unwrap()
                .pending
        );
        assert!(
            db.approve_device(user, machine, vec!["other-network".into()])
                .await
                .is_err()
        );
        assert_eq!(
            db.list_managed_devices(user).await.unwrap()[0].status,
            "pending"
        );
        db.approve_device(user, machine, vec![]).await.unwrap();
        assert!(
            !db.authenticate_enrollment(&record, &node)
                .await
                .unwrap()
                .unwrap()
                .pending
        );
        db.revoke_or_rotate_device(user, machine, false)
            .await
            .unwrap()
            .unwrap();
        assert!(
            db.authenticate_enrollment(&record, &node)
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            db.list_managed_devices(user).await.unwrap()[0].status,
            "revoked"
        );
    }

    #[tokio::test]
    async fn key_limits_expiry_rotation_and_audit_are_durable() {
        let db = Db::memory_db().await;
        let user = db.auto_create_user("enrollment-rotation").await.unwrap().id;
        let (key, setup) = db
            .create_enrollment_key(user, None, 600, 1, &[])
            .await
            .unwrap();
        let mut record = DeviceHeartbeatRecord {
            user_id: 0,
            machine_id: Uuid::new_v4(),
            hostname: "node".into(),
            easytier_version: "test".into(),
            device_os: "{}".into(),
            client_url: String::new(),
        };
        let first = db
            .authenticate_enrollment(&record, &setup)
            .await
            .unwrap()
            .unwrap()
            .assigned_node_token
            .unwrap();
        let node = db
            .authenticate_enrollment(&record, &setup)
            .await
            .unwrap()
            .unwrap()
            .assigned_node_token
            .unwrap();
        assert!(
            db.authenticate_enrollment(&record, &first)
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            db.list_enrollment_keys(user).await.unwrap()[0].remaining_uses,
            0
        );
        assert!(
            db.authenticate_enrollment(&record, &node)
                .await
                .unwrap()
                .unwrap()
                .pending
        );
        assert!(
            db.authenticate_enrollment(&record, &setup)
                .await
                .unwrap()
                .is_none()
        );
        let machine = record.machine_id;
        record.machine_id = Uuid::new_v4();
        assert!(
            db.authenticate_enrollment(&record, &setup)
                .await
                .unwrap()
                .is_none()
        );
        record.machine_id = machine;
        db.approve_device(user, machine, vec![]).await.unwrap();
        let rotated = db
            .revoke_or_rotate_device(user, machine, true)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(
            db.authenticate_enrollment(&record, &node)
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            !db.authenticate_enrollment(&record, &rotated)
                .await
                .unwrap()
                .unwrap()
                .pending
        );
        let stored: String =
            sqlx::query_scalar("SELECT token_hash FROM device_credentials WHERE token_hash = ?")
                .bind(digest(&rotated))
                .fetch_one(&db.db)
                .await
                .unwrap();
        assert_ne!(stored, rotated);
        sqlx::query("UPDATE enrollment_keys SET expires_at = ? WHERE id = ?")
            .bind(now())
            .bind(&key.id)
            .execute(&db.db)
            .await
            .unwrap();
        record.machine_id = Uuid::new_v4();
        assert!(
            db.authenticate_enrollment(&record, &setup)
                .await
                .unwrap()
                .is_none()
        );
        let events = db.list_audit_events(user).await.unwrap();
        for event in [
            "enrollment_key.created",
            "device.enrollment_pending",
            "device.approved",
            "device.token_rotated",
            "device.auth_rejected",
        ] {
            assert!(
                events.iter().any(|entry| entry.event_type == event),
                "missing {event}"
            );
        }
        let json = serde_json::to_string(&events).unwrap();
        assert!(!json.contains(&setup) && !json.contains(&node) && !json.contains(&rotated));
        assert!(
            events
                .iter()
                .all(|event| event.details == "{}" && event.request_metadata == "{}")
        );
    }
}
