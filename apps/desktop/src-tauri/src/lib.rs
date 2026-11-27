mod hot_update;
mod lan_discovery;
mod lan_host;

use hot_update::{AppVersionInfo, FetchTextResult, HotUpdateManager, HotUpdateProgress};
use lan_discovery::{DiscoveredLanHost, LanDiscoveryManager};
use lan_host::LanHostManager;
use serde::Serialize;
use std::sync::{Arc, OnceLock};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// Release 构建防作弊初始化脚本：禁用右键菜单、F12 / Ctrl+Shift+I/J/C / Ctrl+U / Ctrl+S 等浏览器调试快捷键
#[cfg(not(debug_assertions))]
const ANTI_CHEAT_INIT_SCRIPT: &str = r#"
(function () {
  window.__FENGJING_DESKTOP_HARDENED__ = true;
  document.addEventListener('contextmenu', function (e) {
    var tag = e.target && e.target.tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') e.preventDefault();
  }, true);
  document.addEventListener('keydown', function (e) {
    var key = (e.key || '').toUpperCase();
    var ctrl = e.ctrlKey || e.metaKey;
    if (
      key === 'F12' ||
      key === 'F5' ||
      (ctrl && e.shiftKey && (key === 'I' || key === 'J' || key === 'C' || key === 'K')) ||
      (ctrl && (key === 'U' || key === 'S' || key === 'R' || key === 'P'))
    ) {
      e.preventDefault();
      e.stopPropagation();
      return false;
    }
  }, true);
})();
"#;

#[cfg(debug_assertions)]
const ANTI_CHEAT_INIT_SCRIPT: &str = "window.__FENGJING_DESKTOP_HARDENED__ = false;";

struct DesktopState {
    discovery: Arc<LanDiscoveryManager>,
    host: Arc<LanHostManager>,
    updater: Arc<HotUpdateManager>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LanHostStartResponse {
    ok: bool,
    port: u16,
    host_token: String,
    ips: Vec<String>,
    primary_ip: String,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LanHostStatusResponse {
    running: bool,
    port: u16,
    host_token: String,
    ips: Vec<String>,
    primary_ip: String,
    guest_count: usize,
}

#[tauri::command]
fn get_local_ips(state: State<'_, DesktopState>) -> Vec<String> {
    state.discovery.get_local_ipv4_addresses()
}

#[tauri::command]
async fn start_lan_host(
    app: AppHandle,
    state: State<'_, DesktopState>,
    preferred_port: Option<u16>,
    host_name: Option<String>,
) -> Result<LanHostStartResponse, String> {
    let port_pref = preferred_port.unwrap_or(3002);
    let name = host_name.unwrap_or_else(|| "枫泾房主".to_string());
    match state
        .host
        .start(
            app,
            Arc::clone(&state.discovery),
            Arc::clone(&state.updater),
            port_pref,
        )
        .await
    {
        Ok((port, host_token)) => {
            state.discovery.start_broadcast(port, name);
            let ips = state.discovery.get_local_ipv4_addresses();
            let primary_ip = ips.first().cloned().unwrap_or_default();
            Ok(LanHostStartResponse {
                ok: true,
                port,
                host_token,
                ips,
                primary_ip,
                error: None,
            })
        }
        Err(err) => Ok(LanHostStartResponse {
            ok: false,
            port: 0,
            host_token: String::new(),
            ips: Vec::new(),
            primary_ip: String::new(),
            error: Some(err),
        }),
    }
}

#[tauri::command]
fn stop_lan_host(state: State<'_, DesktopState>) {
    state.discovery.stop_broadcast();
    state.host.stop();
}

#[tauri::command]
fn get_lan_host_status(state: State<'_, DesktopState>) -> LanHostStatusResponse {
    let (running, port, host_token, guest_count) = state.host.status();
    let ips = state.discovery.get_local_ipv4_addresses();
    let primary_ip = ips.first().cloned().unwrap_or_default();
    LanHostStatusResponse {
        running,
        port,
        host_token,
        ips,
        primary_ip,
        guest_count,
    }
}

#[tauri::command]
fn start_lan_discovery(state: State<'_, DesktopState>) -> bool {
    state.discovery.start_discovery()
}

#[tauri::command]
fn stop_lan_discovery(state: State<'_, DesktopState>) {
    state.discovery.stop_discovery();
}

#[tauri::command]
fn get_discovered_lan_hosts(state: State<'_, DesktopState>) -> Vec<DiscoveredLanHost> {
    state.discovery.get_discovered_hosts()
}

#[tauri::command]
fn get_app_version_info(state: State<'_, DesktopState>) -> AppVersionInfo {
    state.updater.get_version_info()
}

#[tauri::command]
async fn fetch_url_text(state: State<'_, DesktopState>, url: String) -> Result<FetchTextResult, String> {
    Ok(state.updater.fetch_url_text(url).await)
}

#[tauri::command]
fn start_hot_update(
    state: State<'_, DesktopState>,
    bundle_url: String,
    sha256: String,
    version: String,
    min_native_version: Option<String>,
) -> bool {
    state.updater.start_hot_update(
        bundle_url,
        sha256,
        version,
        min_native_version.unwrap_or_else(|| "0.0.0".to_string()),
    )
}

#[tauri::command]
fn get_hot_update_progress(state: State<'_, DesktopState>) -> HotUpdateProgress {
    state.updater.get_progress()
}

#[tauri::command]
fn apply_hot_update_reload(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.eval("window.location.replace(window.location.origin + '/index.html?hot=' + Date.now())");
    }
}

#[tauri::command]
fn clear_hot_update(app: AppHandle, state: State<'_, DesktopState>) {
    state.updater.clear_hot_update();
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.eval("window.location.replace(window.location.origin + '/index.html?reset=' + Date.now())");
    }
}

#[tauri::command]
fn open_external_url(url: String) -> bool {
    hot_update::open_external_url(&url)
}

pub fn run() {
    let discovery = Arc::new(LanDiscoveryManager::new());
    let host = Arc::new(LanHostManager::new());
    let updater_slot: Arc<OnceLock<Arc<HotUpdateManager>>> = Arc::new(OnceLock::new());

    let proto_slot = Arc::clone(&updater_slot);
    let setup_slot = Arc::clone(&updater_slot);
    let setup_discovery = Arc::clone(&discovery);
    let setup_host = Arc::clone(&host);
    let cleanup_discovery = Arc::clone(&discovery);
    let cleanup_host = Arc::clone(&host);

    tauri::Builder::default()
        .register_uri_scheme_protocol("fengjing", move |ctx, request| {
            let app = ctx.app_handle();
            let updater = proto_slot.get_or_init(|| Arc::new(HotUpdateManager::for_app(app)));
            hot_update::serve_protocol_request(app, updater, request)
        })
        .invoke_handler(tauri::generate_handler![
            get_local_ips,
            start_lan_host,
            stop_lan_host,
            get_lan_host_status,
            start_lan_discovery,
            stop_lan_discovery,
            get_discovered_lan_hosts,
            get_app_version_info,
            fetch_url_text,
            start_hot_update,
            get_hot_update_progress,
            apply_hot_update_reload,
            clear_hot_update,
            open_external_url
        ])
        .setup(move |app| {
            let handle = app.handle();
            let updater = Arc::clone(
                setup_slot.get_or_init(|| Arc::new(HotUpdateManager::for_app(handle))),
            );
            app.manage(DesktopState {
                discovery: setup_discovery,
                host: setup_host,
                updater,
            });

            // 使用自定义协议 fengjing（Windows 下映射为 http://fengjing.localhost/），
            // 优先从本地热更新目录加载最新前端包，未命中则回退到内置打包资源；
            // Release 构建不开启 devtools，WebView2 原生禁用检查元素与调试工具。
            let start_url = if cfg!(debug_assertions) {
                WebviewUrl::default()
            } else if cfg!(target_os = "windows") {
                WebviewUrl::CustomProtocol(
                    "http://fengjing.localhost/index.html"
                        .parse()
                        .expect("valid custom protocol url"),
                )
            } else {
                WebviewUrl::CustomProtocol(
                    "fengjing://localhost/index.html"
                        .parse()
                        .expect("valid custom protocol url"),
                )
            };

            let window = WebviewWindowBuilder::new(app, "main", start_url)
                .title("枫泾麻将")
                .inner_size(1360.0, 860.0)
                .min_inner_size(960.0, 600.0)
                .center()
                .resizable(true)
                .disable_drag_drop_handler()
                .initialization_script(ANTI_CHEAT_INIT_SCRIPT)
                .build()?;
            let _ = window.set_focus();
            Ok(())
        })
        .on_window_event(move |_window, event| {
            if let WindowEvent::Destroyed = event {
                cleanup_discovery.dispose();
                cleanup_host.stop();
            }
        })
        .run(tauri::generate_context!())
        .expect("启动枫泾麻将桌面端失败");
}
