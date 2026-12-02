use std::{io::Write as _, path::PathBuf, sync::Arc};

use anyhow::{Context as _, Result};
use async_trait::async_trait;
use easytier_core::{
    config::toml::ConfigLoader as _,
    connectivity::{manual::ManualTunnelConnector, protocol::raw::TunnelDialer},
    management::{ConfigServerEndpoint, WebClientConfig, WebClientTokenStorage},
    socket::IpVersion,
    tunnel::Tunnel,
};
use sha2::{Digest, Sha256};
use url::Url;

#[cfg(feature = "management")]
use crate::{
    common::os_info::collect_device_os_info, instance::config_storage::NativeConfigFileStorage,
    rpc_service::logger::NativeLoggerControl,
};
use crate::{
    common::{
        MachineIdOptions, config::TomlConfigLoader, constants::EASYTIER_VERSION,
        global_ctx::GlobalCtx, resolve_machine_id,
    },
    instance::{
        composition::runtime_one_shot_manual_connector,
        factory::{NativeInstanceFactory, NativeInstanceManager},
        host::NativeInstanceHost,
    },
    tunnel::TunnelScheme,
};

pub use easytier_core::management::InstanceMutationHooks as WebClientHooks;

struct NativeTokenStorage {
    path: PathBuf,
}

impl NativeTokenStorage {
    fn new(state_dir: Option<&std::path::Path>, machine_id: uuid::Uuid, url: &Url) -> Result<Self> {
        let state_file = crate::common::machine_id::resolve_machine_id_state_file(state_dir)?;
        let mut endpoint = url.clone();
        if matches!(endpoint.scheme(), "ws" | "wss")
            && let Ok(mut segments) = endpoint.path_segments_mut()
        {
            segments.pop();
        }
        let digest = Sha256::digest(endpoint.as_str().as_bytes());
        let fingerprint = digest
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        Ok(Self {
            path: state_file.with_file_name(format!("web-token-{machine_id}-{fingerprint}")),
        })
    }
}

#[async_trait]
impl WebClientTokenStorage for NativeTokenStorage {
    async fn load(&self) -> Result<Option<String>> {
        match tokio::fs::read_to_string(&self.path).await {
            Ok(token) => Ok(Some(token)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    async fn store(&self, token: &str) -> Result<()> {
        let path = self.path.clone();
        let token = token.to_owned();
        tokio::task::spawn_blocking(move || -> Result<()> {
            std::fs::create_dir_all(path.parent().expect("token path has parent"))?;
            let options = atomic_write_file::OpenOptions::new();
            #[cfg(unix)]
            let options = {
                let mut options = options;
                atomic_write_file::unix::OpenOptionsExt::preserve_mode(&mut options, false);
                std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
                options
            };
            let mut file = options.open(path)?;
            file.write_all(token.as_bytes())?;
            file.commit()?;
            Ok(())
        })
        .await??;
        Ok(())
    }
}

pub struct WebClient {
    inner: easytier_core::management::WebClient<NativeInstanceFactory>,
}

impl WebClient {
    pub fn new<T, S, H>(
        connector: T,
        token: S,
        machine_id: uuid::Uuid,
        hostname: H,
        secure_mode: bool,
        manager: Arc<NativeInstanceManager>,
        hooks: Option<Arc<dyn WebClientHooks>>,
    ) -> Self
    where
        T: TunnelDialer + 'static,
        S: ToString,
        H: ToString,
    {
        let storage = Arc::new(
            NativeTokenStorage::new(None, machine_id, &connector.remote_url())
                .expect("cannot resolve web client state directory"),
        );
        Self::with_token_storage(
            connector,
            web_client_config(token, machine_id, hostname, secure_mode),
            manager,
            hooks,
            storage,
        )
    }

    fn with_token_storage<T>(
        connector: T,
        config: WebClientConfig,
        manager: Arc<NativeInstanceManager>,
        hooks: Option<Arc<dyn WebClientHooks>>,
        token_storage: Arc<dyn WebClientTokenStorage>,
    ) -> Self
    where
        T: TunnelDialer + 'static,
    {
        #[cfg(feature = "management")]
        let inner = easytier_core::management::WebClient::new(
            connector,
            config,
            manager,
            hooks.unwrap_or_else(|| Arc::new(DefaultHooks)),
            Arc::new(NativeConfigFileStorage),
            token_storage,
            Arc::new(NativeLoggerControl),
        );
        #[cfg(not(feature = "management"))]
        let inner = easytier_core::management::WebClient::new(
            connector,
            config,
            manager,
            hooks.unwrap_or_else(|| Arc::new(DefaultHooks)),
            Arc::new(easytier_core::management::UnsupportedConfigFileStorage),
            token_storage,
        );
        Self { inner }
    }

    pub fn is_connected(&self) -> bool {
        self.inner.is_connected()
    }
}

fn web_client_config(
    token: impl ToString,
    machine_id: uuid::Uuid,
    hostname: impl ToString,
    secure_mode: bool,
) -> WebClientConfig {
    WebClientConfig {
        token: token.to_string(),
        machine_id,
        hostname: hostname.to_string(),
        device_os: web_client_device_os_info(),
        easytier_version: EASYTIER_VERSION.to_owned(),
        secure_mode,
    }
}

#[cfg(feature = "management")]
fn web_client_device_os_info() -> easytier_proto::web::DeviceOsInfo {
    collect_device_os_info()
}

#[cfg(not(feature = "management"))]
fn web_client_device_os_info() -> easytier_proto::web::DeviceOsInfo {
    easytier_proto::web::DeviceOsInfo {
        os_type: std::env::consts::OS.to_owned(),
        version: String::new(),
        distribution: String::new(),
    }
}

pub struct DefaultHooks;

#[async_trait]
impl WebClientHooks for DefaultHooks {}

struct ConfigServerConnector {
    url: Url,
    connector: ManualTunnelConnector<NativeInstanceHost>,
}

#[async_trait]
impl TunnelDialer for ConfigServerConnector {
    async fn connect(&self) -> anyhow::Result<Box<dyn Tunnel>> {
        self.connector
            .connect(self.url.clone(), IpVersion::Both)
            .await
    }

    fn remote_url(&self) -> Url {
        self.url.clone()
    }
}

pub fn parse_config_server_endpoint(input: &str) -> anyhow::Result<ConfigServerEndpoint> {
    ConfigServerEndpoint::parse(input, |url| TunnelScheme::try_from(url).is_ok())
}

pub async fn run_web_client(
    config_server_url: &str,
    machine_id_options: MachineIdOptions,
    hostname: Option<String>,
    secure_mode: bool,
    manager: Arc<NativeInstanceManager>,
    hooks: Option<Arc<dyn WebClientHooks>>,
) -> Result<WebClient> {
    let machine_id = resolve_machine_id(&machine_id_options)
        .with_context(|| "failed to resolve machine id for web client")?;
    let endpoint = parse_config_server_endpoint(config_server_url)?;
    let token_storage = Arc::new(NativeTokenStorage::new(
        machine_id_options.state_dir.as_deref(),
        machine_id,
        endpoint.connect_url(),
    )?);

    let config = TomlConfigLoader::default();
    let global_ctx = Arc::new(GlobalCtx::new(config.clone()));
    let mut flags = global_ctx.get_flags();
    flags.bind_device = false;
    config.set_flags(flags.clone());
    global_ctx.set_flags(flags);
    let hostname =
        hostname.unwrap_or_else(|| gethostname::gethostname().to_string_lossy().to_string());
    let connector =
        runtime_one_shot_manual_connector(global_ctx, &config, manager.process_runtime())?;

    Ok(WebClient::with_token_storage(
        ConfigServerConnector {
            url: endpoint.connect_url().clone(),
            connector,
        },
        web_client_config(endpoint.token(), machine_id, hostname, secure_mode),
        manager,
        hooks,
        token_storage,
    ))
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, atomic::AtomicBool};

    use crate::{common::MachineIdOptions, instance::factory::native_instance_manager};

    #[tokio::test]
    async fn assigned_token_is_atomic_private_and_survives_restart() {
        use easytier_core::management::WebClientTokenStorage as _;
        let dir = tempfile::tempdir().unwrap();
        let machine = uuid::Uuid::new_v4();
        let url = url::Url::parse("tcp://localhost:22020").unwrap();
        let storage = super::NativeTokenStorage::new(Some(dir.path()), machine, &url).unwrap();
        assert!(storage.load().await.unwrap().is_none());
        storage.store("first").await.unwrap();
        storage.store("assigned").await.unwrap();
        let reopened = super::NativeTokenStorage::new(Some(dir.path()), machine, &url).unwrap();
        assert_eq!(reopened.load().await.unwrap().as_deref(), Some("assigned"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            assert_eq!(
                std::fs::metadata(&storage.path)
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
    }

    #[tokio::test]
    async fn test_manager_wait() {
        let manager = Arc::new(native_instance_manager());
        let temp_dir = tempfile::tempdir().unwrap();
        let client = super::run_web_client(
            format!("ring://{}/test", uuid::Uuid::new_v4()).as_str(),
            MachineIdOptions {
                explicit_machine_id: None,
                state_dir: Some(temp_dir.path().to_path_buf()),
            },
            None,
            false,
            manager.clone(),
            None,
        )
        .await
        .unwrap();
        let sleep_finish = Arc::new(AtomicBool::new(false));
        let sleep_finish_clone = sleep_finish.clone();

        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            sleep_finish_clone.store(true, std::sync::atomic::Ordering::Relaxed);
            drop(client);
        });

        manager.wait().await;
        assert!(sleep_finish.load(std::sync::atomic::Ordering::Relaxed));
    }

    #[tokio::test]
    async fn test_run_web_client_with_unreachable_config_server() {
        let manager = Arc::new(native_instance_manager());
        let temp_dir = tempfile::tempdir().unwrap();
        let client = super::run_web_client(
            "udp://config-server.invalid:22020/test",
            MachineIdOptions {
                explicit_machine_id: None,
                state_dir: Some(temp_dir.path().to_path_buf()),
            },
            None,
            false,
            manager,
            None,
        )
        .await
        .unwrap();

        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(!client.is_connected());
    }
}
