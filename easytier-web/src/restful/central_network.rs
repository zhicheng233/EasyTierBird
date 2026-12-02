use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    extract::Path,
    http::StatusCode,
    routing::{delete, get, patch},
};
use uuid::Uuid;

use super::{AppStateInner, Error, HttpHandleError, users::AuthSession};
use crate::central_network::service::{
    AddMembersReq, CentralNetworkService, CentralNetworkServiceError, GenerateCredentialReq,
    GroupsView, IpamUpdate, IpamView, MemberInfo, MembersView, NetworkCredentialInfo,
    NetworkDetail, NetworkRelays, NetworkSettings, NetworkSummary, NetworkTopology, PolicyUpdate,
    PolicyView, UpdateMemberReq, UpdateNetworkReq,
};

type Service = Extension<Arc<CentralNetworkService>>;

pub(super) fn convert_error(error: CentralNetworkServiceError) -> HttpHandleError {
    let status = match error {
        CentralNetworkServiceError::Invalid(_) => StatusCode::BAD_REQUEST,
        CentralNetworkServiceError::NotFound(_) => StatusCode::NOT_FOUND,
        CentralNetworkServiceError::Conflict(_) => StatusCode::CONFLICT,
        CentralNetworkServiceError::Database(_) => StatusCode::INTERNAL_SERVER_ERROR,
    };
    let message = error.to_string();
    let current_config_revision = message
        .strip_prefix("policy revision conflict; current revision: ")
        .map(str::to_owned);
    (
        status,
        Json(Error {
            message,
            code: None,
            current_config_revision,
        }),
    )
}

#[derive(Debug, serde::Deserialize)]
struct CreateNetworkJsonReq {
    settings: NetworkSettings,
    network_secret: Option<String>,
}

#[derive(Debug, serde::Serialize)]
struct ListNetworksJsonResp {
    networks: Vec<NetworkSummary>,
}

#[derive(Debug, serde::Serialize)]
struct ListCredentialsJsonResp {
    credentials: Vec<NetworkCredentialInfo>,
}

#[derive(Debug, serde::Deserialize)]
struct SetMemberConfigJsonReq {
    config: easytier::common::config::NetworkConfig,
}

#[derive(Debug, serde::Serialize)]
struct GatewayInfoJsonResp {
    enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    peer_url: Option<String>,
    relay_data: bool,
}

pub struct CentralNetworkApi;

impl CentralNetworkApi {
    async fn list_networks(
        auth: AuthSession,
        Extension(service): Service,
    ) -> Result<Json<ListNetworksJsonResp>, HttpHandleError> {
        let networks = service
            .list_networks(super::require_permission(&auth, "network:read").await?)
            .await
            .map_err(convert_error)?;
        Ok(Json(ListNetworksJsonResp { networks }))
    }

    async fn create_network(
        auth: AuthSession,
        Extension(service): Service,
        Json(request): Json<CreateNetworkJsonReq>,
    ) -> Result<Json<NetworkDetail>, HttpHandleError> {
        service
            .create_network(
                super::require_permission(&auth, "network:write").await?,
                request.settings,
                request.network_secret,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn get_network(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
    ) -> Result<Json<NetworkDetail>, HttpHandleError> {
        service
            .get_network(
                super::require_permission(&auth, "network:read").await?,
                network_id,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn update_network(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
        Json(request): Json<UpdateNetworkReq>,
    ) -> Result<Json<NetworkDetail>, HttpHandleError> {
        service
            .update_network(
                super::require_permission(&auth, "network:write").await?,
                network_id,
                request,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn delete_network(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
    ) -> Result<StatusCode, HttpHandleError> {
        service
            .delete_network(
                super::require_permission(&auth, "network:write").await?,
                network_id,
            )
            .await
            .map_err(convert_error)?;
        Ok(StatusCode::NO_CONTENT)
    }

    async fn list_members(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
    ) -> Result<Json<MembersView>, HttpHandleError> {
        service
            .list_members(
                super::require_permission(&auth, "network:read").await?,
                network_id,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn add_members(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
        Json(request): Json<AddMembersReq>,
    ) -> Result<StatusCode, HttpHandleError> {
        service
            .add_members(
                super::require_permission(&auth, "network:write").await?,
                network_id,
                request,
            )
            .await
            .map_err(convert_error)?;
        Ok(StatusCode::NO_CONTENT)
    }

    async fn update_member(
        auth: AuthSession,
        Extension(service): Service,
        Path((network_id, device_id)): Path<(Uuid, Uuid)>,
        Json(request): Json<UpdateMemberReq>,
    ) -> Result<Json<MemberInfo>, HttpHandleError> {
        service
            .update_member(
                super::require_permission(&auth, "network:write").await?,
                network_id,
                device_id,
                request,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn remove_member(
        auth: AuthSession,
        Extension(service): Service,
        Path((network_id, device_id)): Path<(Uuid, Uuid)>,
    ) -> Result<StatusCode, HttpHandleError> {
        service
            .remove_member(
                super::require_permission(&auth, "network:write").await?,
                network_id,
                device_id,
            )
            .await
            .map_err(convert_error)?;
        Ok(StatusCode::NO_CONTENT)
    }

    async fn get_member_config(
        auth: AuthSession,
        Extension(service): Service,
        Path((network_id, device_id)): Path<(Uuid, Uuid)>,
    ) -> Result<Json<easytier::common::config::NetworkConfig>, HttpHandleError> {
        service
            .get_member_config(
                super::require_permission(&auth, "network:read").await?,
                network_id,
                device_id,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn set_member_config(
        auth: AuthSession,
        Extension(service): Service,
        Path((network_id, device_id)): Path<(Uuid, Uuid)>,
        Json(request): Json<SetMemberConfigJsonReq>,
    ) -> Result<Json<MemberInfo>, HttpHandleError> {
        service
            .set_member_config(
                super::require_permission(&auth, "network:write").await?,
                network_id,
                device_id,
                request.config,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn clear_member_config(
        auth: AuthSession,
        Extension(service): Service,
        Path((network_id, device_id)): Path<(Uuid, Uuid)>,
    ) -> Result<StatusCode, HttpHandleError> {
        service
            .clear_member_config(
                super::require_permission(&auth, "network:write").await?,
                network_id,
                device_id,
            )
            .await
            .map_err(convert_error)?;
        Ok(StatusCode::NO_CONTENT)
    }

    async fn get_acl_policy(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
    ) -> Result<Json<PolicyView>, HttpHandleError> {
        service
            .policy_view(
                super::require_permission(&auth, "policy:read").await?,
                network_id,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn update_acl_policy(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
        Json(request): Json<PolicyUpdate>,
    ) -> Result<Json<PolicyView>, HttpHandleError> {
        service
            .update_policy_view(
                super::require_permission(&auth, "policy:write").await?,
                network_id,
                request,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn get_groups(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
    ) -> Result<Json<GroupsView>, HttpHandleError> {
        service
            .get_groups(
                super::require_permission(&auth, "network:read").await?,
                network_id,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn update_groups(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
        Json(request): Json<GroupsView>,
    ) -> Result<Json<GroupsView>, HttpHandleError> {
        service
            .update_groups(
                super::require_permission(&auth, "network:write").await?,
                network_id,
                request.groups,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn get_ipam(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
    ) -> Result<Json<IpamView>, HttpHandleError> {
        service
            .get_ipam(
                super::require_permission(&auth, "network:read").await?,
                network_id,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn update_ipam(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
        Json(request): Json<IpamUpdate>,
    ) -> Result<Json<IpamView>, HttpHandleError> {
        service
            .update_ipam(
                super::require_permission(&auth, "network:write").await?,
                network_id,
                request,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn list_credentials(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
    ) -> Result<Json<ListCredentialsJsonResp>, HttpHandleError> {
        let credentials = service
            .list_credentials(
                super::require_permission(&auth, "network:read").await?,
                network_id,
            )
            .await
            .map_err(convert_error)?;
        Ok(Json(ListCredentialsJsonResp { credentials }))
    }

    async fn generate_credential(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
        Json(request): Json<GenerateCredentialReq>,
    ) -> Result<Json<NetworkCredentialInfo>, HttpHandleError> {
        service
            .generate_credential(
                super::require_permission(&auth, "network:write").await?,
                network_id,
                request,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn revoke_credential(
        auth: AuthSession,
        Extension(service): Service,
        Path((network_id, credential_id)): Path<(Uuid, String)>,
    ) -> Result<StatusCode, HttpHandleError> {
        service
            .revoke_credential(
                super::require_permission(&auth, "network:write").await?,
                network_id,
                &credential_id,
            )
            .await
            .map_err(convert_error)?;
        Ok(StatusCode::NO_CONTENT)
    }

    async fn gateway_info(
        auth: AuthSession,
        Extension(service): Service,
    ) -> Result<Json<GatewayInfoJsonResp>, HttpHandleError> {
        super::require_permission(&auth, "relay:read").await?;
        let config = service.gateway_config();
        Ok(Json(GatewayInfoJsonResp {
            enabled: config.is_some(),
            peer_url: config.map(|config| config.peer_url.clone()),
            relay_data: config.is_some_and(|config| config.relay_data),
        }))
    }

    async fn topology(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
    ) -> Result<Json<NetworkTopology>, HttpHandleError> {
        service
            .topology(
                super::require_permission(&auth, "network:read").await?,
                network_id,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    async fn relays(
        auth: AuthSession,
        Extension(service): Service,
        Path(network_id): Path<Uuid>,
    ) -> Result<Json<NetworkRelays>, HttpHandleError> {
        service
            .relays(
                super::require_permission(&auth, "relay:read").await?,
                network_id,
            )
            .await
            .map(Json)
            .map_err(convert_error)
    }

    pub fn build_route() -> Router<AppStateInner> {
        Router::new()
            .route(
                "/api/v1/networks",
                get(Self::list_networks).post(Self::create_network),
            )
            .route("/api/v1/networks/gateway-info", get(Self::gateway_info))
            .route(
                "/api/v1/networks/{network-id}/topology",
                get(Self::topology),
            )
            .route("/api/v1/networks/{network-id}/relays", get(Self::relays))
            .route(
                "/api/v1/networks/{network-id}",
                get(Self::get_network)
                    .patch(Self::update_network)
                    .delete(Self::delete_network),
            )
            .route(
                "/api/v1/networks/{network-id}/acl-policy",
                get(Self::get_acl_policy).put(Self::update_acl_policy),
            )
            .route(
                "/api/v1/networks/{network-id}/groups",
                get(Self::get_groups).put(Self::update_groups),
            )
            .route(
                "/api/v1/networks/{network-id}/ipam",
                get(Self::get_ipam).put(Self::update_ipam),
            )
            .route(
                "/api/v1/networks/{network-id}/members",
                get(Self::list_members).post(Self::add_members),
            )
            .route(
                "/api/v1/networks/{network-id}/members/{device-id}",
                patch(Self::update_member).delete(Self::remove_member),
            )
            .route(
                "/api/v1/networks/{network-id}/members/{device-id}/config",
                get(Self::get_member_config)
                    .put(Self::set_member_config)
                    .delete(Self::clear_member_config),
            )
            .route(
                "/api/v1/networks/{network-id}/credentials",
                get(Self::list_credentials).post(Self::generate_credential),
            )
            .route(
                "/api/v1/networks/{network-id}/credentials/{credential-id}",
                delete(Self::revoke_credential),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_errors_map_to_stable_http_statuses() {
        assert_eq!(
            convert_error(CentralNetworkServiceError::Invalid("x".into())).0,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            convert_error(CentralNetworkServiceError::NotFound("x".into())).0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            convert_error(CentralNetworkServiceError::Conflict("x".into())).0,
            StatusCode::CONFLICT
        );
        assert_eq!(
            convert_error(CentralNetworkServiceError::Database("x".into())).0,
            StatusCode::INTERNAL_SERVER_ERROR
        );
    }
}
