use crate::lan_discovery::LanDiscoveryManager;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Query, State};
use axum::http::{header, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use rand::RngCore;
use serde::Deserialize;
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::AppHandle;
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot, RwLock};

type WsTx = mpsc::UnboundedSender<Message>;

struct InnerServerState {
    app: AppHandle,
    discovery: Arc<LanDiscoveryManager>,
    port: u16,
    host_token: String,
    next_peer_seq: AtomicU64,
    host_tx: RwLock<Option<WsTx>>,
    guests: RwLock<HashMap<String, WsTx>>,
    rooms_json: Mutex<String>,
    rooms_count: Mutex<usize>,
}

type SharedServerState = Arc<InnerServerState>;

struct ActiveHost {
    port: u16,
    host_token: String,
    state: SharedServerState,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

pub struct LanHostManager {
    active: Mutex<Option<ActiveHost>>,
}

impl LanHostManager {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(None),
        }
    }

    pub async fn start(
        &self,
        app: AppHandle,
        discovery: Arc<LanDiscoveryManager>,
        preferred_port: u16,
    ) -> Result<(u16, String), String> {
        {
            let guard = self.active.lock().map_err(|_| "状态锁异常".to_string())?;
            if let Some(existing) = guard.as_ref() {
                return Ok((existing.port, existing.host_token.clone()));
            }
        }

        let listener = bind_with_fallback(if preferred_port > 0 { preferred_port } else { 3002 })
            .await
            .map_err(|e| format!("绑定局域网端口失败: {e}"))?;
        let bound_port = listener
            .local_addr()
            .map_err(|e| format!("读取绑定端口失败: {e}"))?
            .port();
        let host_token = generate_token_hex();

        let state = Arc::new(InnerServerState {
            app,
            discovery,
            port: bound_port,
            host_token: host_token.clone(),
            next_peer_seq: AtomicU64::new(0),
            host_tx: RwLock::new(None),
            guests: RwLock::new(HashMap::new()),
            rooms_json: Mutex::new("[]".to_string()),
            rooms_count: Mutex::new(0),
        });

        let router = Router::new()
            .route("/api/health", get(api_health))
            .route("/health", get(api_health))
            .route("/api/rooms", get(api_rooms))
            .route("/api/records", get(api_records))
            .route("/host", get(ws_host))
            .route("/ws", get(ws_guest))
            .fallback(serve_static)
            .with_state(Arc::clone(&state));

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

        tauri::async_runtime::spawn(async move {
            let service = router.into_make_service_with_connect_info::<SocketAddr>();
            let _ = axum::serve(listener, service)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await;
        });

        let mut guard = self.active.lock().map_err(|_| "状态锁异常".to_string())?;
        *guard = Some(ActiveHost {
            port: bound_port,
            host_token: host_token.clone(),
            state,
            shutdown_tx: Some(shutdown_tx),
        });

        Ok((bound_port, host_token))
    }

    pub fn stop(&self) {
        let taken = self.active.lock().ok().and_then(|mut g| g.take());
        if let Some(mut active) = taken {
            if let Some(tx) = active.shutdown_tx.take() {
                let _ = tx.send(());
            }
            let state = Arc::clone(&active.state);
            tauri::async_runtime::spawn(async move {
                if let Some(htx) = state.host_tx.write().await.take() {
                    let _ = htx.send(Message::Close(None));
                }
                let mut guests = state.guests.write().await;
                for (_, tx) in guests.drain() {
                    let _ = tx.send(Message::Close(None));
                }
            });
        }
    }

    pub fn status(&self) -> (bool, u16, String, usize) {
        let Ok(guard) = self.active.lock() else {
            return (false, 0, String::new(), 0);
        };
        let Some(active) = guard.as_ref() else {
            return (false, 0, String::new(), 0);
        };
        let guest_count = active
            .state
            .guests
            .try_read()
            .map(|g| g.len())
            .unwrap_or(0);
        (true, active.port, active.host_token.clone(), guest_count)
    }
}

async fn bind_with_fallback(preferred_port: u16) -> std::io::Result<TcpListener> {
    for p in preferred_port..preferred_port.saturating_add(20) {
        if let Ok(listener) = TcpListener::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), p)).await {
            return Ok(listener);
        }
    }
    TcpListener::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0)).await
}

fn generate_token_hex() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    let mut out = String::with_capacity(32);
    for b in bytes {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

fn json_response(status: StatusCode, body: String) -> Response {
    (
        status,
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("application/json; charset=utf-8")),
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*")),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
        ],
        body,
    )
        .into_response()
}

async fn api_health(State(state): State<SharedServerState>) -> Response {
    let rooms = state.rooms_count.lock().map(|g| *g).unwrap_or(0);
    let ips = state.discovery.get_local_ipv4_addresses();
    let body = serde_json::json!({
        "ok": true,
        "app": "fengjing-mahjong",
        "lanHost": true,
        "port": state.port,
        "rooms": rooms,
        "ips": ips,
    })
    .to_string();
    json_response(StatusCode::OK, body)
}

async fn api_rooms(State(state): State<SharedServerState>) -> Response {
    let rooms_raw = state
        .rooms_json
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "[]".to_string());
    json_response(StatusCode::OK, format!("{{\"rooms\":{rooms_raw}}}"))
}

async fn api_records() -> Response {
    json_response(StatusCode::OK, "{\"records\":[]}".to_string())
}

async fn serve_static(State(state): State<SharedServerState>, uri: Uri) -> Response {
    let raw_path = uri.path();
    if raw_path.starts_with("/api/") {
        return json_response(StatusCode::NOT_FOUND, "{\"error\":\"Not Found\"}".to_string());
    }

    let rel = if raw_path.is_empty() || raw_path == "/" {
        "index.html"
    } else {
        raw_path.trim_start_matches('/')
    };

    if rel.contains("..") || rel.contains('\\') {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }

    let resolver = state.app.asset_resolver();
    let asset = resolver
        .get(rel.to_string())
        .or_else(|| resolver.get(format!("/{rel}")))
        .or_else(|| {
            if !rel.contains('.') {
                resolver
                    .get("index.html".to_string())
                    .or_else(|| resolver.get("/index.html".to_string()))
            } else {
                None
            }
        });

    let Some(asset) = asset else {
        return (StatusCode::NOT_FOUND, "Not Found").into_response();
    };

    let mime = guess_mime_type(rel, &asset.mime_type);
    let ct = HeaderValue::from_str(&mime)
        .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));

    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, ct),
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*")),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
        ],
        asset.bytes.to_vec(),
    )
        .into_response()
}

fn guess_mime_type(path: &str, fallback: &str) -> String {
    let lower = path.to_lowercase();
    if lower.ends_with(".html") {
        "text/html; charset=utf-8".into()
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8".into()
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8".into()
    } else if lower.ends_with(".svg") {
        "image/svg+xml".into()
    } else if lower.ends_with(".json") {
        "application/json; charset=utf-8".into()
    } else if lower.ends_with(".png") {
        "image/png".into()
    } else if lower.ends_with(".webp") {
        "image/webp".into()
    } else if lower.ends_with(".mp3") {
        "audio/mpeg".into()
    } else if lower.ends_with(".ico") {
        "image/x-icon".into()
    } else if !fallback.is_empty() {
        fallback.to_string()
    } else {
        "application/octet-stream".into()
    }
}

#[derive(Deserialize)]
struct HostQuery {
    token: Option<String>,
}

async fn ws_host(
    State(state): State<SharedServerState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<HostQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if !addr.ip().is_loopback() || query.token.as_deref() != Some(state.host_token.as_str()) {
        return json_response(StatusCode::FORBIDDEN, "{\"error\":\"Forbidden\"}".to_string());
    }
    ws.on_upgrade(move |socket| handle_host_ws(state, socket))
}

async fn ws_guest(
    State(state): State<SharedServerState>,
    ws: WebSocketUpgrade,
) -> Response {
    ws.on_upgrade(move |socket| handle_guest_ws(state, socket))
}

async fn send_host_event(state: &SharedServerState, kind: &str, peer_id: &str, payload: Option<&str>) {
    let msg = match payload {
        Some(p) => serde_json::json!({ "type": kind, "peerId": peer_id, "payload": p }),
        None => serde_json::json!({ "type": kind, "peerId": peer_id }),
    };
    if let Some(tx) = state.host_tx.read().await.as_ref() {
        let _ = tx.send(Message::Text(msg.to_string().into()));
    }
}

async fn handle_host_ws(state: SharedServerState, socket: WebSocket) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();

    {
        let mut host_slot = state.host_tx.write().await;
        if let Some(prev) = host_slot.replace(tx.clone()) {
            let _ = prev.send(Message::Close(None));
        }
    }

    // 同步当前所有已连入的客端
    let existing_peers: Vec<String> = state.guests.read().await.keys().cloned().collect();
    for peer_id in existing_peers {
        let ev = serde_json::json!({ "type": "PEER_OPEN", "peerId": peer_id });
        let _ = tx.send(Message::Text(ev.to_string().into()));
    }

    let writer = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if sink.send(msg).await.is_err() {
                break;
            }
        }
    });

    while let Some(Ok(msg)) = stream.next().await {
        match msg {
            Message::Text(text) => {
                handle_host_control(&state, text.as_str()).await;
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    writer.abort();
    let mut host_slot = state.host_tx.write().await;
    if let Some(cur) = host_slot.as_ref() {
        if cur.same_channel(&tx) {
            *host_slot = None;
        }
    }
}

async fn handle_host_control(state: &SharedServerState, raw: &str) {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) else {
        return;
    };
    let kind = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match kind {
        "SEND" => {
            let peer_id = val.get("peerId").and_then(|v| v.as_str()).unwrap_or("");
            let payload = val.get("payload").and_then(|v| v.as_str()).unwrap_or("");
            if let Some(tx) = state.guests.read().await.get(peer_id) {
                let _ = tx.send(Message::Text(payload.to_string().into()));
            }
        }
        "CLOSE" => {
            let peer_id = val.get("peerId").and_then(|v| v.as_str()).unwrap_or("");
            if let Some(tx) = state.guests.write().await.remove(peer_id) {
                let _ = tx.send(Message::Close(None));
            }
        }
        "ROOMS_SNAPSHOT" => {
            if let Some(rooms) = val.get("rooms").and_then(|v| v.as_array()) {
                let count = rooms.len();
                let serialized = serde_json::to_string(rooms).unwrap_or_else(|_| "[]".to_string());
                if let Ok(mut g) = state.rooms_json.lock() {
                    *g = serialized.clone();
                }
                if let Ok(mut c) = state.rooms_count.lock() {
                    *c = count;
                }
                state.discovery.update_rooms_snapshot(serialized);
            }
        }
        _ => {}
    }
}

async fn handle_guest_ws(state: SharedServerState, socket: WebSocket) {
    let peer_seq = state.next_peer_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let peer_id = format!("g{peer_seq}");

    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();

    state.guests.write().await.insert(peer_id.clone(), tx);
    send_host_event(&state, "PEER_OPEN", &peer_id, None).await;

    let writer = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if sink.send(msg).await.is_err() {
                break;
            }
        }
    });

    while let Some(Ok(msg)) = stream.next().await {
        match msg {
            Message::Text(text) => {
                send_host_event(&state, "PEER_MSG", &peer_id, Some(text.as_str())).await;
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    writer.abort();
    state.guests.write().await.remove(&peer_id);
    send_host_event(&state, "PEER_CLOSE", &peer_id, None).await;
}
