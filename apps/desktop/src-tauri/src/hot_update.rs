use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::http::{Request, Response};
use tauri::{AppHandle, Manager};

const MAX_TEXT_BYTES: usize = 256 * 1024;
const MAX_BUNDLE_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppVersionInfo {
    pub platform: String,
    pub native_version: String,
    pub bundle_version: String,
    pub hot_active: bool,
    pub supports_hot_update: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotUpdateProgress {
    pub state: String,
    pub progress: u8,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub version: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchTextResult {
    pub ok: bool,
    pub status: Option<u16>,
    pub body: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HotMeta {
    version: String,
    min_native_version: String,
    sha256: String,
    installed_at: u64,
}

pub struct HotUpdateManager {
    native_version: String,
    hot_dir: PathBuf,
    staging_dir: PathBuf,
    backup_dir: PathBuf,
    temp_zip: PathBuf,
    meta_file: PathBuf,
    active_hot_version: Mutex<Option<String>>,
    busy: AtomicBool,
    progress: Mutex<HotUpdateProgress>,
}

impl HotUpdateManager {
    pub fn new(base_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&base_dir);
        let mgr = Self {
            native_version: env!("CARGO_PKG_VERSION").to_string(),
            hot_dir: base_dir.join("hot-www"),
            staging_dir: base_dir.join("hot-www-staging"),
            backup_dir: base_dir.join("hot-www-backup"),
            temp_zip: base_dir.join("hot-update.tmp.zip"),
            meta_file: base_dir.join("hot-www-meta.json"),
            active_hot_version: Mutex::new(None),
            busy: AtomicBool::new(false),
            progress: Mutex::new(HotUpdateProgress {
                state: "idle".to_string(),
                progress: 0,
                downloaded_bytes: 0,
                total_bytes: 0,
                version: String::new(),
                error: String::new(),
            }),
        };
        mgr.validate_active_hot_bundle();
        mgr
    }

    pub fn for_app(app: &AppHandle) -> Self {
        let base_dir = app
            .path()
            .app_local_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir().join("fengjing-mahjong"));
        Self::new(base_dir)
    }

    pub fn validate_active_hot_bundle(&self) {
        let mut active = self.active_hot_version.lock().unwrap();
        *active = None;
        if !self.meta_file.is_file() || !self.hot_dir.join("index.html").is_file() {
            return;
        }
        if let Ok(raw) = fs::read_to_string(&self.meta_file) {
            if let Ok(meta) = serde_json::from_str::<HotMeta>(&raw) {
                if !meta.version.trim().is_empty()
                    && compare_semver(&meta.version, &self.native_version) > 0
                    && compare_semver(&meta.min_native_version, &self.native_version) <= 0
                {
                    *active = Some(meta.version.trim().to_string());
                    return;
                }
            }
        }
        // 已安装新版原生程序 >= 热更版本或清单异常，自动清理旧热更目录
        let _ = fs::remove_dir_all(&self.hot_dir);
        let _ = fs::remove_file(&self.meta_file);
    }

    pub fn is_hot_active(&self) -> bool {
        let has_ver = self
            .active_hot_version
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .is_some();
        has_ver && self.hot_dir.join("index.html").is_file()
    }

    pub fn get_version_info(&self) -> AppVersionInfo {
        let hot_ver = self
            .active_hot_version
            .lock()
            .ok()
            .and_then(|g| g.clone());
        let hot_active = hot_ver.is_some() && self.hot_dir.join("index.html").is_file();
        AppVersionInfo {
            platform: "windows".to_string(),
            native_version: self.native_version.clone(),
            bundle_version: if hot_active {
                hot_ver.unwrap_or_else(|| self.native_version.clone())
            } else {
                self.native_version.clone()
            },
            hot_active,
            supports_hot_update: true,
        }
    }

    pub fn get_progress(&self) -> HotUpdateProgress {
        self.progress
            .lock()
            .map(|g| g.clone())
            .unwrap_or(HotUpdateProgress {
                state: "idle".to_string(),
                progress: 0,
                downloaded_bytes: 0,
                total_bytes: 0,
                version: String::new(),
                error: String::new(),
            })
    }

    /// 优先从热更目录读取资源，未命中则回退到 Tauri 内置打包资源
    pub fn read_asset(&self, app: &AppHandle, rel_path: &str) -> Option<(Vec<u8>, String)> {
        let clean = if rel_path.is_empty() || rel_path == "/" {
            "index.html"
        } else {
            rel_path.trim_start_matches('/')
        };
        if clean.contains("..") || clean.contains('\\') {
            return None;
        }

        if self.is_hot_active() {
            if let Ok(root_canon) = fs::canonicalize(&self.hot_dir) {
                let candidate = self.hot_dir.join(clean);
                if let Ok(cand_canon) = fs::canonicalize(&candidate) {
                    if cand_canon.starts_with(&root_canon) && cand_canon.is_file() {
                        if let Ok(bytes) = fs::read(&cand_canon) {
                            return Some((bytes, guess_mime_type(clean, "")));
                        }
                    }
                }
            }
        }

        let resolver = app.asset_resolver();
        let asset = resolver
            .get(clean.to_string())
            .or_else(|| resolver.get(format!("/{clean}")))
            .or_else(|| {
                if !clean.contains('.') {
                    resolver
                        .get("index.html".to_string())
                        .or_else(|| resolver.get("/index.html".to_string()))
                } else {
                    None
                }
            })?;
        Some((asset.bytes.to_vec(), guess_mime_type(clean, &asset.mime_type)))
    }

    pub async fn fetch_url_text(&self, url: String) -> FetchTextResult {
        if !url.starts_with("https://") && !url.starts_with("http://") {
            return FetchTextResult {
                ok: false,
                status: None,
                body: None,
                error: Some("不支持的更新地址协议".to_string()),
            };
        }
        let client = match reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .user_agent("FengjingMahjong-Desktop")
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                return FetchTextResult {
                    ok: false,
                    status: None,
                    body: None,
                    error: Some(format!("初始化网络客户端失败: {e}")),
                };
            }
        };

        match client.get(&url).send().await {
            Ok(resp) => {
                let status = resp.status().as_u16();
                if !resp.status().is_success() {
                    return FetchTextResult {
                        ok: false,
                        status: Some(status),
                        body: None,
                        error: Some(format!("HTTP {status}")),
                    };
                }
                match resp.bytes().await {
                    Ok(bytes) => {
                        if bytes.len() > MAX_TEXT_BYTES {
                            return FetchTextResult {
                                ok: false,
                                status: Some(status),
                                body: None,
                                error: Some("更新清单体积异常".to_string()),
                            };
                        }
                        match String::from_utf8(bytes.to_vec()) {
                            Ok(body) => FetchTextResult {
                                ok: true,
                                status: Some(status),
                                body: Some(body),
                                error: None,
                            },
                            Err(e) => FetchTextResult {
                                ok: false,
                                status: Some(status),
                                body: None,
                                error: Some(format!("编码解析失败: {e}")),
                            },
                        }
                    }
                    Err(e) => FetchTextResult {
                        ok: false,
                        status: Some(status),
                        body: None,
                        error: Some(format!("读取响应失败: {e}")),
                    },
                }
            }
            Err(e) => FetchTextResult {
                ok: false,
                status: None,
                body: None,
                error: Some(format!("网络连接失败: {e}")),
            },
        }
    }

    pub fn start_hot_update(
        self: &Arc<Self>,
        bundle_url: String,
        expected_sha256: String,
        target_version: String,
        min_native_version: String,
    ) -> bool {
        if self.busy.swap(true, Ordering::SeqCst) {
            return false;
        }
        let target = target_version.trim().to_string();
        let min_native = if min_native_version.trim().is_empty() {
            "0.0.0".to_string()
        } else {
            min_native_version.trim().to_string()
        };
        self.set_progress(HotUpdateProgress {
            state: "downloading".to_string(),
            progress: 0,
            downloaded_bytes: 0,
            total_bytes: 0,
            version: target.clone(),
            error: String::new(),
        });

        let this = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let res = this
                .run_hot_update_job(&bundle_url, &expected_sha256, &target, &min_native)
                .await;
            if let Err(err) = res {
                let _ = fs::remove_file(&this.temp_zip);
                let _ = fs::remove_dir_all(&this.staging_dir);
                this.set_progress(HotUpdateProgress {
                    state: "error".to_string(),
                    progress: 0,
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    version: target,
                    error: err,
                });
            }
            this.busy.store(false, Ordering::SeqCst);
        });
        true
    }

    async fn run_hot_update_job(
        &self,
        bundle_url: &str,
        expected_sha256: &str,
        target_version: &str,
        min_native_version: &str,
    ) -> Result<(), String> {
        if !bundle_url.starts_with("https://") && !bundle_url.starts_with("http://") {
            return Err("无效的热更新包地址".to_string());
        }
        if target_version.is_empty() {
            return Err("缺少目标版本号".to_string());
        }
        if compare_semver(min_native_version, &self.native_version) > 0 {
            return Err(format!(
                "该版本需要升级 Windows 安装包（最低要求 v{min_native_version}）"
            ));
        }

        let _ = fs::remove_file(&self.temp_zip);
        let _ = fs::remove_dir_all(&self.staging_dir);

        // 1. 流式下载并同步计算 SHA-256
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(60))
            .user_agent("FengjingMahjong-Desktop")
            .build()
            .map_err(|e| format!("网络客户端初始化失败: {e}"))?;

        let resp = client
            .get(bundle_url)
            .send()
            .await
            .map_err(|e| format!("下载热更新包失败: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("下载热更新包失败（HTTP {}）", resp.status().as_u16()));
        }

        let total_bytes = resp.content_length().unwrap_or(0);
        let mut out_file =
            File::create(&self.temp_zip).map_err(|e| format!("创建临时包失败: {e}"))?;
        let mut hasher = Sha256::new();
        let mut downloaded: u64 = 0;

        let mut stream = resp.bytes_stream();
        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| format!("下载中断: {e}"))?;
            downloaded = downloaded.saturating_add(chunk.len() as u64);
            if downloaded > MAX_BUNDLE_BYTES {
                return Err("热更新包超出安全体积限制".to_string());
            }
            out_file
                .write_all(&chunk)
                .map_err(|e| format!("写入临时文件失败: {e}"))?;
            hasher.update(&chunk);

            let pct = if total_bytes > 0 {
                ((downloaded.saturating_mul(84)) / total_bytes).min(84) as u8
            } else {
                (10 + (downloaded / 32768).min(70)) as u8
            };
            self.set_progress(HotUpdateProgress {
                state: "downloading".to_string(),
                progress: pct,
                downloaded_bytes: downloaded,
                total_bytes,
                version: target_version.to_string(),
                error: String::new(),
            });
        }
        out_file.flush().ok();
        drop(out_file);

        // 2. 校验 SHA-256
        self.set_progress(HotUpdateProgress {
            state: "verifying".to_string(),
            progress: 88,
            downloaded_bytes: downloaded,
            total_bytes,
            version: target_version.to_string(),
            error: String::new(),
        });
        let actual_sha = format!("{:x}", hasher.finalize());
        let want_sha = expected_sha256.trim().to_lowercase();
        if !want_sha.is_empty() && want_sha != actual_sha {
            return Err("热更新包 SHA-256 校验失败，已自动丢弃".to_string());
        }

        // 3. 安全解压至 staging 目录（防 Zip-Slip）
        self.set_progress(HotUpdateProgress {
            state: "extracting".to_string(),
            progress: 92,
            downloaded_bytes: downloaded,
            total_bytes,
            version: target_version.to_string(),
            error: String::new(),
        });
        let zip_path = self.temp_zip.clone();
        let staging = self.staging_dir.clone();
        tokio::task::spawn_blocking(move || extract_zip_safely(&zip_path, &staging))
            .await
            .map_err(|e| format!("解压线程异常: {e}"))??;

        if !self.staging_dir.join("index.html").is_file() {
            return Err("热更新包缺少 index.html，已中止生效".to_string());
        }

        // 4. 原子目录切换与清单落盘
        let _ = fs::remove_dir_all(&self.backup_dir);
        if self.hot_dir.exists() {
            if fs::rename(&self.hot_dir, &self.backup_dir).is_err() {
                let _ = fs::remove_dir_all(&self.hot_dir);
            }
        }
        if let Err(e) = fs::rename(&self.staging_dir, &self.hot_dir) {
            if self.backup_dir.exists() {
                let _ = fs::rename(&self.backup_dir, &self.hot_dir);
            }
            return Err(format!("切换热更新目录失败: {e}"));
        }

        let meta = HotMeta {
            version: target_version.to_string(),
            min_native_version: min_native_version.to_string(),
            sha256: actual_sha,
            installed_at: now_ms(),
        };
        let meta_str = serde_json::to_string(&meta).map_err(|e| e.to_string())?;
        fs::write(&self.meta_file, meta_str).map_err(|e| format!("写入热更清单失败: {e}"))?;

        let _ = fs::remove_dir_all(&self.backup_dir);
        let _ = fs::remove_file(&self.temp_zip);

        if let Ok(mut g) = self.active_hot_version.lock() {
            *g = Some(target_version.to_string());
        }
        self.set_progress(HotUpdateProgress {
            state: "ready".to_string(),
            progress: 100,
            downloaded_bytes: downloaded,
            total_bytes,
            version: target_version.to_string(),
            error: String::new(),
        });
        Ok(())
    }

    pub fn clear_hot_update(&self) {
        if let Ok(mut g) = self.active_hot_version.lock() {
            *g = None;
        }
        let _ = fs::remove_dir_all(&self.hot_dir);
        let _ = fs::remove_dir_all(&self.staging_dir);
        let _ = fs::remove_dir_all(&self.backup_dir);
        let _ = fs::remove_file(&self.temp_zip);
        let _ = fs::remove_file(&self.meta_file);
        self.set_progress(HotUpdateProgress {
            state: "idle".to_string(),
            progress: 0,
            downloaded_bytes: 0,
            total_bytes: 0,
            version: String::new(),
            error: String::new(),
        });
    }

    fn set_progress(&self, next: HotUpdateProgress) {
        if let Ok(mut g) = self.progress.lock() {
            *g = next;
        }
    }
}

/// 供 Tauri 自定义协议 `fengjing`（Windows 下映射为 http://fengjing.localhost/）提供热更覆写后的静态资源
pub fn serve_protocol_request(
    app: &AppHandle,
    updater: &HotUpdateManager,
    request: Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let raw_path = request.uri().path();
    let rel = if raw_path.is_empty() || raw_path == "/" {
        "index.html"
    } else {
        raw_path.trim_start_matches('/')
    };

    if rel.contains("..") || rel.contains('\\') {
        return Response::builder()
            .status(403)
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(b"Forbidden".to_vec())
            .unwrap();
    }

    match updater.read_asset(app, rel) {
        Some((bytes, mime)) => Response::builder()
            .status(200)
            .header("Content-Type", mime)
            .header("Access-Control-Allow-Origin", "*")
            .header("Cache-Control", "no-store, no-cache, must-revalidate")
            .body(bytes)
            .unwrap(),
        None => Response::builder()
            .status(404)
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(b"Not Found".to_vec())
            .unwrap(),
    }
}

pub fn open_external_url(url: &str) -> bool {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return false;
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .is_ok()
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(url).spawn().is_ok()
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open").arg(url).spawn().is_ok()
    }
}

fn extract_zip_safely(zip_path: &Path, staging_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(staging_dir).map_err(|e| format!("创建暂存目录失败: {e}"))?;
    let file = File::open(zip_path).map_err(|e| format!("打开热更压缩包失败: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("热更压缩包损坏: {e}"))?;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("读取压缩项失败: {e}"))?;
        let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            return Err("压缩包内检测到非法路径穿越".to_string());
        };
        let out_path = staging_dir.join(rel);
        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| format!("创建目录失败: {e}"))?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败: {e}"))?;
            }
            let mut out_file =
                File::create(&out_path).map_err(|e| format!("写入解压文件失败: {e}"))?;
            std::io::copy(&mut entry, &mut out_file)
                .map_err(|e| format!("解压文件失败: {e}"))?;
        }
    }
    Ok(())
}

pub fn guess_mime_type(path: &str, fallback: &str) -> String {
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
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg".into()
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

pub fn compare_semver(a: &str, b: &str) -> i32 {
    let pa = parse_semver(a);
    let pb = parse_semver(b);
    for i in 0..3 {
        if pa[i] != pb[i] {
            return if pa[i] > pb[i] { 1 } else { -1 };
        }
    }
    0
}

fn parse_semver(raw: &str) -> [u32; 3] {
    let mut out = [0u32; 3];
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let main = trimmed.split('-').next().unwrap_or("");
    for (i, part) in main.split('.').take(3).enumerate() {
        let digits: String = part.chars().filter(|c| c.is_ascii_digit()).collect();
        out[i] = digits.parse().unwrap_or(0);
    }
    out
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
