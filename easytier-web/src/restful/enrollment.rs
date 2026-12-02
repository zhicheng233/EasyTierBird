use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, get, post},
};
use serde::Deserialize;
use uuid::Uuid;

use super::{
    AppStateInner, ConsoleInfoConfig, HttpHandleError, convert_db_error, other_error,
    require_permission, users::AuthSession,
};
use crate::central_network::service::CentralNetworkService;

type Service = Extension<Arc<CentralNetworkService>>;

#[derive(Deserialize)]
struct CreateKey {
    network_id: Option<Uuid>,
    expires_in_seconds: u32,
    max_uses: u32,
    #[serde(default)]
    default_groups: Vec<String>,
}

#[derive(Deserialize)]
struct ApproveDevice {
    #[serde(default)]
    groups: Vec<String>,
}

fn failure(status: StatusCode, message: &str) -> HttpHandleError {
    (status, Json(other_error(message)))
}

fn endpoint(config: &ConsoleInfoConfig) -> Result<url::Url, HttpHandleError> {
    let invalid = || {
        failure(
            StatusCode::SERVICE_UNAVAILABLE,
            "Configure a public TCP, WS or WSS config-server endpoint for enrollment",
        )
    };
    let host = config.config_server_host.as_deref().ok_or_else(invalid)?;
    let endpoint = if host.contains("://") {
        url::Url::parse(host)
    } else {
        url::Url::parse(&format!(
            "{}://{}:{}",
            config.config_server_protocol, host, config.config_server_port
        ))
    }
    .map_err(|_| invalid())?;
    if !matches!(endpoint.scheme(), "tcp" | "ws" | "wss")
        || endpoint.host().is_none()
        || !endpoint.username().is_empty()
        || endpoint.password().is_some()
        || endpoint.query().is_some()
        || endpoint.fragment().is_some()
        || !endpoint.path().trim_matches('/').is_empty()
    {
        return Err(invalid());
    }
    Ok(endpoint)
}

fn command(mut endpoint: url::Url, token: &str) -> String {
    endpoint.set_path(token);
    format!("easytier-core -w '{endpoint}'")
}

async fn create_key(
    auth: AuthSession,
    Extension(service): Service,
    Extension(config): Extension<ConsoleInfoConfig>,
    Json(input): Json<CreateKey>,
) -> Result<impl axum::response::IntoResponse, HttpHandleError> {
    let user = require_permission(&auth, "device:approve").await?;
    let endpoint = endpoint(&config)?;
    if !(1..=365 * 86400).contains(&input.expires_in_seconds) || input.max_uses == 0 {
        return Err(failure(
            StatusCode::BAD_REQUEST,
            "Expiry must be between one second and one year, and max_uses must be positive",
        ));
    }
    let _mutation = service.lock_mutations().await;
    if let Some(network) = input.network_id {
        require_permission(&auth, "network:write").await?;
        let groups = service
            .get_groups(user, network)
            .await
            .map_err(super::central_network::convert_error)?;
        if input
            .default_groups
            .iter()
            .any(|name| !groups.groups.iter().any(|group| &group.name == name))
        {
            return Err(failure(
                StatusCode::BAD_REQUEST,
                "Unknown default network group",
            ));
        }
    } else if !input.default_groups.is_empty() {
        return Err(failure(
            StatusCode::BAD_REQUEST,
            "Default groups require a network",
        ));
    }
    let (key, token) = service
        .db
        .create_enrollment_key(
            user,
            input.network_id,
            input.expires_in_seconds,
            input.max_uses,
            &input.default_groups,
        )
        .await
        .map_err(convert_db_error)?;
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({
            "id": key.id, "network_id": key.network_id, "expires_at": key.expires_at,
            "remaining_uses": key.remaining_uses, "command": command(endpoint, &token)
        })),
    ))
}

async fn list_keys(
    auth: AuthSession,
    Extension(service): Service,
) -> Result<Json<serde_json::Value>, HttpHandleError> {
    let user = require_permission(&auth, "device:approve").await?;
    let keys = service
        .db
        .list_enrollment_keys(user)
        .await
        .map_err(convert_db_error)?;
    Ok(Json(serde_json::json!({ "keys": keys })))
}

async fn revoke_key(
    auth: AuthSession,
    Extension(service): Service,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, HttpHandleError> {
    let user = require_permission(&auth, "device:revoke").await?;
    if !service
        .db
        .revoke_enrollment_key(user, id)
        .await
        .map_err(convert_db_error)?
    {
        return Err(failure(StatusCode::NOT_FOUND, "Enrollment key not found"));
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn list_devices(
    auth: AuthSession,
    Extension(service): Service,
) -> Result<Json<serde_json::Value>, HttpHandleError> {
    let user = require_permission(&auth, "device:read").await?;
    let devices = service
        .db
        .list_managed_devices(user)
        .await
        .map_err(convert_db_error)?;
    Ok(Json(serde_json::json!({ "devices": devices })))
}

async fn approve(
    auth: AuthSession,
    Extension(service): Service,
    Path(machine): Path<Uuid>,
    Json(input): Json<ApproveDevice>,
) -> Result<Json<serde_json::Value>, HttpHandleError> {
    let user = require_permission(&auth, "device:approve").await?;
    let _mutation = service.lock_mutations().await;
    let device = service
        .db
        .approve_device(user, machine, input.groups)
        .await
        .map_err(super::central_network::convert_error)?;
    service.publish_user(user).await;
    Ok(Json(serde_json::json!({ "device": device })))
}

async fn revoke(
    auth: AuthSession,
    Extension(service): Service,
    State(manager): State<AppStateInner>,
    Path(machine): Path<Uuid>,
) -> Result<StatusCode, HttpHandleError> {
    let user = require_permission(&auth, "device:revoke").await?;
    let _mutation = service.lock_mutations().await;
    let enrollment_guard = service.db.enrollment_session_lock.lock().await;
    if service
        .db
        .revoke_or_rotate_device(user, machine, false)
        .await
        .map_err(convert_db_error)?
        .is_none()
    {
        return Err(failure(StatusCode::NOT_FOUND, "Device not found"));
    }
    manager
        .disconnect_session_by_machine_id(user, &machine)
        .await;
    drop(enrollment_guard);
    service.publish_user(user).await;
    Ok(StatusCode::NO_CONTENT)
}

async fn rotate(
    auth: AuthSession,
    Extension(service): Service,
    Extension(config): Extension<ConsoleInfoConfig>,
    State(manager): State<AppStateInner>,
    Path(machine): Path<Uuid>,
) -> Result<impl axum::response::IntoResponse, HttpHandleError> {
    let user = require_permission(&auth, "device:approve").await?;
    let endpoint = endpoint(&config)?;
    let _mutation = service.lock_mutations().await;
    let _enrollment_guard = service.db.enrollment_session_lock.lock().await;
    let token = service
        .db
        .revoke_or_rotate_device(user, machine, true)
        .await
        .map_err(convert_db_error)?
        .flatten()
        .ok_or_else(|| {
            failure(
                StatusCode::CONFLICT,
                "Device does not have an active credential",
            )
        })?;
    manager
        .disconnect_session_by_machine_id(user, &machine)
        .await;
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({ "command": command(endpoint, &token) })),
    ))
}

async fn list_audit(
    auth: AuthSession,
    Extension(service): Service,
) -> Result<Json<serde_json::Value>, HttpHandleError> {
    let user = require_permission(&auth, "audit:read").await?;
    let events = service
        .db
        .list_audit_events(user)
        .await
        .map_err(convert_db_error)?;
    Ok(Json(serde_json::json!({ "events": events })))
}

pub(super) fn router() -> Router<AppStateInner> {
    Router::new()
        .route("/api/v1/enrollment-keys", get(list_keys).post(create_key))
        .route("/api/v1/enrollment-keys/{id}", delete(revoke_key))
        .route("/api/v1/devices", get(list_devices))
        .route("/api/v1/devices/{machine-id}/approve", post(approve))
        .route("/api/v1/devices/{machine-id}/revoke", post(revoke))
        .route("/api/v1/devices/{machine-id}/rotate-token", post(rotate))
        .route("/api/v1/audit-events", get(list_audit))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(host: Option<&str>) -> ConsoleInfoConfig {
        ConsoleInfoConfig {
            config_server_protocol: "tcp".into(),
            config_server_port: 11010,
            config_server_host: host.map(str::to_owned),
            webhook_auth: false,
            legacy_username_tokens: false,
        }
    }

    #[test]
    fn commands_use_single_token_path_and_reject_ambiguous_endpoints() {
        assert_eq!(
            command(endpoint(&config(Some("example.com"))).unwrap(), "ets_abc"),
            "easytier-core -w 'tcp://example.com:11010/ets_abc'"
        );
        assert_eq!(
            command(
                endpoint(&config(Some("wss://example.com:443/"))).unwrap(),
                "etn_abc"
            ),
            "easytier-core -w 'wss://example.com/etn_abc'"
        );
        for host in [
            None,
            Some("udp://example.com"),
            Some("wss://user@example.com"),
            Some("wss://example.com/path"),
            Some("wss://example.com/?token=x"),
            Some("wss://example.com/#fragment"),
        ] {
            assert!(endpoint(&config(host)).is_err());
        }
    }
}
