mod lan_discovery;
mod lan_host;

use lan_discovery::{DiscoveredLanHost, LanDiscoveryManager};
use lan_host::LanHostManager;
use serde::Serialize;
use std::sync::Arc;
use tauri::{AppHandle, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};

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
        .start(app, Arc::clone(&state.discovery), port_pref)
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

pub fn run() {
    let discovery = Arc::new(LanDiscoveryManager::new());
    let host = Arc::new(LanHostManager::new());
    let cleanup_discovery = Arc::clone(&discovery);
    let cleanup_host = Arc::clone(&host);

    tauri::Builder::default()
        .manage(DesktopState { discovery, host })
        .invoke_handler(tauri::generate_handler![
            get_local_ips,
            start_lan_host,
            stop_lan_host,
            get_lan_host_status,
            start_lan_discovery,
            stop_lan_discovery,
            get_discovered_lan_hosts
        ])
        .setup(|app| {
            // Release 构建不开启 tauri/devtools feature，WebView2 原生彻底关闭 DevTools；
            // 叠加初始化防作弊脚本拦截右键检查与 F12 / Ctrl+Shift+I 等快捷键。
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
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
