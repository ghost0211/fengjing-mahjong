use if_addrs::{get_if_addrs, IfAddr};
use serde::{Deserialize, Serialize};
use socket2::{Domain, Protocol, Socket, Type};
use std::collections::{HashMap, HashSet};
use std::net::{Ipv4Addr, SocketAddrV4, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const DISCOVERY_PORT: u16 = 30029;
const BEACON_MAGIC: &str = "FJMJ_LAN_V1";
const HOST_STALE_MS: u64 = 6500;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredLanHost {
    pub ip: String,
    pub port: u16,
    pub url: String,
    pub host_name: String,
    pub room_id: String,
    pub status: String,
    pub occupied: u32,
    pub human_count: u32,
    pub max_seats: u32,
    pub is_self: bool,
    pub last_seen_ms: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BeaconPacket {
    magic: Option<String>,
    port: Option<u16>,
    ip: Option<String>,
    host_name: Option<String>,
    room_id: Option<String>,
    status: Option<String>,
    occupied: Option<u32>,
    human_count: Option<u32>,
    max_seats: Option<u32>,
}

#[derive(Debug, Clone)]
struct DiscoveredEntry {
    ip: String,
    port: u16,
    host_name: String,
    room_id: String,
    status: String,
    occupied: u32,
    human_count: u32,
    max_seats: u32,
    last_seen_ms: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RoomSnapshotItem {
    room_id: Option<String>,
    status: Option<String>,
    occupied: Option<u32>,
    human_count: Option<u32>,
    host_name: Option<String>,
}

pub struct LanDiscoveryManager {
    discovered: Arc<Mutex<HashMap<String, DiscoveredEntry>>>,
    discovering: Arc<AtomicBool>,
    broadcasting: Arc<AtomicBool>,
    hosting_port: Arc<AtomicU16>,
    hosting_name: Arc<Mutex<String>>,
    latest_rooms_json: Arc<Mutex<String>>,
}

impl LanDiscoveryManager {
    pub fn new() -> Self {
        Self {
            discovered: Arc::new(Mutex::new(HashMap::new())),
            discovering: Arc::new(AtomicBool::new(false)),
            broadcasting: Arc::new(AtomicBool::new(false)),
            hosting_port: Arc::new(AtomicU16::new(0)),
            hosting_name: Arc::new(Mutex::new("枫泾房主".to_string())),
            latest_rooms_json: Arc::new(Mutex::new("[]".to_string())),
        }
    }

    pub fn update_rooms_snapshot(&self, rooms_json: String) {
        if let Ok(mut guard) = self.latest_rooms_json.lock() {
            *guard = rooms_json;
        }
    }

    pub fn get_local_ipv4_addresses(&self) -> Vec<String> {
        let mut candidates: Vec<(i32, String)> = Vec::new();
        if let Ok(ifaces) = get_if_addrs() {
            for iface in ifaces {
                if iface.is_loopback() {
                    continue;
                }
                let lower = iface.name.to_lowercase();
                if is_ignored_interface(&lower) {
                    continue;
                }
                if let IfAddr::V4(v4) = iface.addr {
                    let ip = v4.ip;
                    if is_private_lan_ipv4(ip) {
                        let prio = interface_priority(&lower, ip);
                        candidates.push((prio, ip.to_string()));
                    }
                }
            }
        }
        candidates.sort_by_key(|(p, _)| *p);
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for (_, ip) in candidates {
            if seen.insert(ip.clone()) {
                out.push(ip);
            }
        }
        out
    }

    pub fn start_broadcast(&self, port: u16, host_name: String) {
        self.stop_broadcast();
        self.hosting_port.store(port, Ordering::SeqCst);
        if let Ok(mut guard) = self.hosting_name.lock() {
            let trimmed = host_name.trim();
            *guard = if trimmed.is_empty() {
                "枫泾房主".to_string()
            } else {
                trimmed.to_string()
            };
        }
        self.broadcasting.store(true, Ordering::SeqCst);

        let broadcasting = Arc::clone(&self.broadcasting);
        let hosting_port = Arc::clone(&self.hosting_port);
        let hosting_name = Arc::clone(&self.hosting_name);
        let latest_rooms_json = Arc::clone(&self.latest_rooms_json);

        thread::Builder::new()
            .name("fengjing-lan-beacon".into())
            .spawn(move || {
                thread::sleep(Duration::from_millis(150));
                while broadcasting.load(Ordering::SeqCst) {
                    let cur_port = hosting_port.load(Ordering::SeqCst);
                    if cur_port > 0 {
                        let name = hosting_name
                            .lock()
                            .map(|g| g.clone())
                            .unwrap_or_else(|_| "枫泾房主".to_string());
                        let rooms_raw = latest_rooms_json
                            .lock()
                            .map(|g| g.clone())
                            .unwrap_or_else(|_| "[]".to_string());
                        send_beacon_once(cur_port, &name, &rooms_raw);
                    }
                    for _ in 0..15 {
                        if !broadcasting.load(Ordering::SeqCst) {
                            break;
                        }
                        thread::sleep(Duration::from_millis(100));
                    }
                }
            })
            .ok();
    }

    pub fn stop_broadcast(&self) {
        self.broadcasting.store(false, Ordering::SeqCst);
        self.hosting_port.store(0, Ordering::SeqCst);
    }

    pub fn start_discovery(&self) -> bool {
        if self.discovering.swap(true, Ordering::SeqCst) {
            return true;
        }
        let discovering = Arc::clone(&self.discovering);
        let discovered = Arc::clone(&self.discovered);

        let spawned = thread::Builder::new()
            .name("fengjing-lan-discover".into())
            .spawn(move || {
                let Ok(sock) = bind_discovery_socket() else {
                    discovering.store(false, Ordering::SeqCst);
                    return;
                };
                let mut buf = [0u8; 2048];
                while discovering.load(Ordering::SeqCst) {
                    match sock.recv_from(&mut buf) {
                        Ok((len, src)) => {
                            if let Ok(raw) = std::str::from_utf8(&buf[..len]) {
                                handle_beacon_received(&discovered, &src.ip().to_string(), raw);
                            }
                        }
                        Err(_) => {
                            prune_stale(&discovered);
                        }
                    }
                }
            });

        if spawned.is_err() {
            self.discovering.store(false, Ordering::SeqCst);
            return false;
        }
        true
    }

    pub fn stop_discovery(&self) {
        self.discovering.store(false, Ordering::SeqCst);
        if let Ok(mut map) = self.discovered.lock() {
            map.clear();
        }
    }

    pub fn get_discovered_hosts(&self) -> Vec<DiscoveredLanHost> {
        prune_stale(&self.discovered);
        let my_ips: HashSet<String> = self.get_local_ipv4_addresses().into_iter().collect();
        let my_port = self.hosting_port.load(Ordering::SeqCst);

        let mut entries: Vec<DiscoveredEntry> = self
            .discovered
            .lock()
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default();
        entries.sort_by(|a, b| b.last_seen_ms.cmp(&a.last_seen_ms));

        entries
            .into_iter()
            .map(|e| {
                let is_self = my_port > 0 && e.port == my_port && my_ips.contains(&e.ip);
                DiscoveredLanHost {
                    url: format!("http://{}:{}", e.ip, e.port),
                    ip: e.ip,
                    port: e.port,
                    host_name: e.host_name,
                    room_id: e.room_id,
                    status: e.status,
                    occupied: e.occupied,
                    human_count: e.human_count,
                    max_seats: e.max_seats,
                    is_self,
                    last_seen_ms: e.last_seen_ms,
                }
            })
            .collect()
    }

    pub fn dispose(&self) {
        self.stop_broadcast();
        self.stop_discovery();
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_private_lan_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    o[0] == 10 || (o[0] == 192 && o[1] == 168) || (o[0] == 172 && (16..=31).contains(&o[1]))
}

fn is_ignored_interface(lower_name: &str) -> bool {
    let bad = [
        "loopback",
        "vethernet",
        "hyper-v",
        "wsl",
        "vmware",
        "virtualbox",
        "vbox",
        "docker",
        "tailscale",
        "zerotier",
        "hamachi",
        "teredo",
        "isatap",
        "tun",
        "tap",
        "ppp",
    ];
    bad.iter().any(|k| lower_name.contains(k))
}

fn interface_priority(lower_name: &str, ip: Ipv4Addr) -> i32 {
    let o = ip.octets();
    let mut score = if lower_name.contains("wi-fi") || lower_name.contains("wlan") || lower_name.contains("wireless") {
        0
    } else if lower_name.contains("ethernet") || lower_name.contains("eth") || lower_name.contains("以太网") {
        1
    } else {
        3
    };
    if o[0] == 192 && o[1] == 168 {
        score -= 1;
    }
    score
}

fn get_broadcast_targets() -> Vec<Ipv4Addr> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    if let Ok(ifaces) = get_if_addrs() {
        for iface in ifaces {
            if iface.is_loopback() || is_ignored_interface(&iface.name.to_lowercase()) {
                continue;
            }
            if let IfAddr::V4(v4) = iface.addr {
                if let Some(bcast) = v4.broadcast {
                    if seen.insert(bcast) {
                        out.push(bcast);
                    }
                }
            }
        }
    }
    let global = Ipv4Addr::BROADCAST;
    if seen.insert(global) {
        out.push(global);
    }
    out
}

fn send_beacon_once(port: u16, fallback_host_name: &str, rooms_json: &str) {
    let mut room_id = String::new();
    let mut status = "WAITING".to_string();
    let mut occupied: u32 = 1;
    let mut human_count: u32 = 1;
    let mut host_name = fallback_host_name.to_string();

    if let Ok(rooms) = serde_json::from_str::<Vec<RoomSnapshotItem>>(rooms_json) {
        if let Some(first) = rooms.first() {
            if let Some(rid) = &first.room_id {
                room_id = rid.clone();
            }
            if let Some(st) = &first.status {
                status = st.clone();
            }
            if let Some(occ) = first.occupied {
                occupied = occ;
            }
            if let Some(hc) = first.human_count {
                human_count = hc;
            }
            if let Some(hn) = &first.host_name {
                if !hn.is_empty() {
                    host_name = hn.clone();
                }
            }
        }
    }

    let primary_ip = LanDiscoveryManager::new()
        .get_local_ipv4_addresses()
        .into_iter()
        .next()
        .unwrap_or_default();

    let payload = serde_json::json!({
        "magic": BEACON_MAGIC,
        "port": port,
        "ip": primary_ip,
        "hostName": host_name,
        "roomId": room_id,
        "status": status,
        "occupied": occupied,
        "humanCount": human_count,
        "maxSeats": 4,
    });
    let bytes = payload.to_string().into_bytes();

    if let Ok(sock) = UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0)) {
        let _ = sock.set_broadcast(true);
        for target in get_broadcast_targets() {
            let _ = sock.send_to(&bytes, SocketAddrV4::new(target, DISCOVERY_PORT));
        }
    }
}

fn bind_discovery_socket() -> std::io::Result<UdpSocket> {
    let socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    socket.set_reuse_address(true)?;
    socket.set_broadcast(true)?;
    socket.bind(&SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, DISCOVERY_PORT).into())?;
    let udp: UdpSocket = socket.into();
    udp.set_read_timeout(Some(Duration::from_millis(800)))?;
    Ok(udp)
}

fn handle_beacon_received(
    discovered: &Arc<Mutex<HashMap<String, DiscoveredEntry>>>,
    sender_ip: &str,
    raw: &str,
) {
    let Ok(pkt) = serde_json::from_str::<BeaconPacket>(raw) else {
        return;
    };
    if pkt.magic.as_deref() != Some(BEACON_MAGIC) {
        return;
    }
    let Some(port) = pkt.port else {
        return;
    };
    if port == 0 {
        return;
    }
    let ip = if !sender_ip.is_empty() && !sender_ip.starts_with("127.") {
        sender_ip.to_string()
    } else {
        pkt.ip.unwrap_or_default()
    };
    if ip.is_empty() {
        return;
    }

    let key = format!("{ip}:{port}");
    let entry = DiscoveredEntry {
        ip,
        port,
        host_name: pkt.host_name.unwrap_or_else(|| "枫泾房主".to_string()),
        room_id: pkt.room_id.unwrap_or_default(),
        status: pkt.status.unwrap_or_else(|| "WAITING".to_string()),
        occupied: pkt.occupied.unwrap_or(1),
        human_count: pkt.human_count.unwrap_or(1),
        max_seats: pkt.max_seats.unwrap_or(4),
        last_seen_ms: now_ms(),
    };
    if let Ok(mut map) = discovered.lock() {
        map.insert(key, entry);
    }
}

fn prune_stale(discovered: &Arc<Mutex<HashMap<String, DiscoveredEntry>>>) {
    let cutoff = now_ms().saturating_sub(HOST_STALE_MS);
    if let Ok(mut map) = discovered.lock() {
        map.retain(|_, v| v.last_seen_ms >= cutoff);
    }
}
