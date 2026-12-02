/**
 * 枫泾麻将客户端热更新（OTA Web Bundle）与版本检查核心模块：
 * - 同时适配 Android APK（window.FengjingAndroid 原生通道）与 Windows Tauri 2（window.__TAURI__.core.invoke）
 * - 自动从 GitHub Releases 拉取 latest.json（原生通道绕过 WebView CORS），失败时回退 GitHub Releases API
 * - 支持 SHA-256 完整性校验、原子目录覆写热更新，以及原生大版本安装包引导更新
 */

import { isIosApp } from './iosApp.js';

export const APP_BUILD_VERSION = '2.5.0';
export const DEFAULT_RELEASE_REPO = 'ghost0211/fengjing-mahjong';
export const DEFAULT_MANIFEST_URL = `https://github.com/${DEFAULT_RELEASE_REPO}/releases/latest/download/latest.json`;
export const FALLBACK_GITHUB_API_URL = `https://api.github.com/repos/${DEFAULT_RELEASE_REPO}/releases/latest`;
export const RELEASE_PAGE_FALLBACK_URL = `https://github.com/${DEFAULT_RELEASE_REPO}/releases/latest`;

const SKIPPED_VERSION_KEY = 'fengjing_mahjong_skipped_update_ver';

export type ClientPlatform = 'android' | 'ios' | 'windows' | 'web';

export interface AppVersionInfo {
  platform: ClientPlatform;
  nativeVersion: string;
  bundleVersion: string;
  hotActive: boolean;
  supportsHotUpdate: boolean;
}

export interface HotUpdateManifest {
  version: string;
  minNativeVersion: string;
  publishedAt?: string;
  notes: string;
  bundleUrl?: string;
  bundleSha256?: string;
  bundleSize?: number;
  androidApkUrl?: string;
  windowsSetupUrl?: string;
  windowsPortableUrl?: string;
  releasePageUrl?: string;
}

export type HotUpdateJobState =
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'extracting'
  | 'ready'
  | 'error';

export interface HotUpdateProgress {
  state: HotUpdateJobState;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  version: string;
  error: string;
}

export interface UpdateCheckResult {
  status: 'up-to-date' | 'hot-available' | 'native-available' | 'error';
  current: AppVersionInfo;
  manifest?: HotUpdateManifest;
  error?: string;
}

interface NativeAndroidUpdateBridge {
  getAppVersionInfoJson?: () => string;
  fetchUrlText?: (url: string) => string;
  startHotUpdate?: (
    bundleUrl: string,
    sha256: string,
    version: string,
    minNativeVersion: string,
  ) => boolean;
  getHotUpdateProgressJson?: () => string;
  applyHotUpdateReload?: () => void;
  clearHotUpdate?: () => void;
  openExternalUrl?: (url: string) => boolean;
}

interface TauriInvokeGlobal {
  __TAURI__?: {
    core?: {
      invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
    };
  };
  __TAURI_INTERNALS__?: {
    invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  FengjingAndroid?: NativeAndroidUpdateBridge;
}

function getWindowRef(): TauriInvokeGlobal | null {
  if (typeof window === 'undefined') return null;
  return window as unknown as TauriInvokeGlobal;
}

function getTauriInvoke() {
  const w = getWindowRef();
  return w?.__TAURI__?.core?.invoke ?? w?.__TAURI_INTERNALS__?.invoke ?? null;
}

function getAndroidBridge(): NativeAndroidUpdateBridge | null {
  return getWindowRef()?.FengjingAndroid ?? null;
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

function parseSemver(raw: string): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  const clean = (raw || '').trim().replace(/^[vV]/, '').split('-')[0] ?? '';
  const parts = clean.split('.');
  for (let i = 0; i < Math.min(3, parts.length); i++) {
    const n = Number.parseInt(parts[i].replace(/[^0-9]/g, ''), 10);
    out[i] = Number.isFinite(n) ? n : 0;
  }
  return out;
}

export function getSkippedUpdateVersion(): string {
  try {
    return localStorage.getItem(SKIPPED_VERSION_KEY) || '';
  } catch {
    return '';
  }
}

export function setSkippedUpdateVersion(version: string): void {
  try {
    if (version) localStorage.setItem(SKIPPED_VERSION_KEY, version);
    else localStorage.removeItem(SKIPPED_VERSION_KEY);
  } catch {
    // ignore
  }
}

export async function getAppVersionInfo(): Promise<AppVersionInfo> {
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      const info = await invoke<AppVersionInfo>('get_app_version_info');
      if (info && info.nativeVersion) return info;
    } catch {
      // fallback
    }
    return {
      platform: 'windows',
      nativeVersion: APP_BUILD_VERSION,
      bundleVersion: APP_BUILD_VERSION,
      hotActive: false,
      supportsHotUpdate: false,
    };
  }

  const android = getAndroidBridge();
  if (android?.getAppVersionInfoJson) {
    try {
      const parsed = JSON.parse(android.getAppVersionInfoJson()) as AppVersionInfo;
      if (parsed && parsed.nativeVersion) return parsed;
    } catch {
      // fallback
    }
  }

  return {
    platform: isIosApp() ? 'ios' : 'web',
    nativeVersion: APP_BUILD_VERSION,
    bundleVersion: APP_BUILD_VERSION,
    hotActive: false,
    supportsHotUpdate: false,
  };
}

interface FetchTextRes {
  ok: boolean;
  status?: number;
  body?: string;
  error?: string;
}

async function fetchUrlText(url: string): Promise<FetchTextRes> {
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      return await invoke<FetchTextRes>('fetch_url_text', { url });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '网络请求失败' };
    }
  }

  const android = getAndroidBridge();
  if (android?.fetchUrlText) {
    try {
      const raw = android.fetchUrlText(url);
      return JSON.parse(raw) as FetchTextRes;
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '原生网络请求失败' };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    const body = await res.text();
    return { ok: true, status: res.status, body };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '无法连接更新服务器' };
  } finally {
    clearTimeout(timer);
  }
}

function parseManifestJson(raw: string): HotUpdateManifest | null {
  try {
    const obj = JSON.parse(raw) as Partial<HotUpdateManifest>;
    if (!obj || typeof obj.version !== 'string' || !obj.version.trim()) return null;
    return {
      version: obj.version.trim().replace(/^[vV]/, ''),
      minNativeVersion: (obj.minNativeVersion || '0.0.0').trim().replace(/^[vV]/, ''),
      publishedAt: obj.publishedAt,
      notes: (obj.notes || '优化游戏体验与修复已知问题').trim(),
      bundleUrl: obj.bundleUrl,
      bundleSha256: obj.bundleSha256,
      bundleSize: typeof obj.bundleSize === 'number' ? obj.bundleSize : undefined,
      androidApkUrl: obj.androidApkUrl,
      windowsSetupUrl: obj.windowsSetupUrl,
      windowsPortableUrl: obj.windowsPortableUrl,
      releasePageUrl: obj.releasePageUrl || RELEASE_PAGE_FALLBACK_URL,
    };
  } catch {
    return null;
  }
}

function parseGithubApiRelease(raw: string): HotUpdateManifest | null {
  try {
    const obj = JSON.parse(raw) as {
      tag_name?: string;
      body?: string;
      published_at?: string;
      html_url?: string;
      assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
    };
    if (!obj?.tag_name) return null;
    const version = obj.tag_name.trim().replace(/^[vV]/, '');
    const assets = Array.isArray(obj.assets) ? obj.assets : [];
    const findAsset = (pred: (name: string) => boolean) =>
      assets.find((a) => typeof a.name === 'string' && pred(a.name.toLowerCase()));

    const hotZip = findAsset((n) => n === 'hot-update-bundle.zip');
    const apk = findAsset((n) => n.endsWith('.apk'));
    const winSetup = findAsset((n) => n.endsWith('setup.exe'));
    const winPortable = findAsset((n) => n.includes('portable') && n.endsWith('.zip'));

    return {
      version,
      minNativeVersion: '0.0.0',
      publishedAt: obj.published_at,
      notes: (obj.body || '新版本已发布，欢迎更新体验！').trim(),
      bundleUrl: hotZip?.browser_download_url,
      bundleSize: hotZip?.size,
      androidApkUrl: apk?.browser_download_url,
      windowsSetupUrl: winSetup?.browser_download_url,
      windowsPortableUrl: winPortable?.browser_download_url,
      releasePageUrl: obj.html_url || RELEASE_PAGE_FALLBACK_URL,
    };
  } catch {
    return null;
  }
}

export async function checkForAppUpdate(options?: {
  customManifestUrl?: string;
}): Promise<UpdateCheckResult> {
  const current = await getAppVersionInfo();
  const custom = (options?.customManifestUrl || '').trim();

  const candidates: Array<{ url: string; kind: 'manifest' | 'github-api' }> = [];
  if (custom && (custom.startsWith('https://') || custom.startsWith('http://'))) {
    candidates.push({ url: custom, kind: 'manifest' });
  }
  candidates.push({ url: DEFAULT_MANIFEST_URL, kind: 'manifest' });
  candidates.push({ url: FALLBACK_GITHUB_API_URL, kind: 'github-api' });

  let manifest: HotUpdateManifest | null = null;
  let lastError = '无法连接更新源，请检查网络或稍后再试';

  for (const cand of candidates) {
    const res = await fetchUrlText(cand.url);
    if (res.ok && res.body) {
      const parsed =
        cand.kind === 'manifest'
          ? parseManifestJson(res.body)
          : parseGithubApiRelease(res.body);
      if (parsed) {
        manifest = parsed;
        break;
      }
      lastError = '更新清单格式异常';
    } else if (res.error) {
      lastError = res.error;
    }
  }

  if (!manifest) {
    return { status: 'error', current, error: lastError };
  }

  // 有效当前版本号取 nativeVersion 与 bundleVersion 的较大值
  const effectiveCurrent =
    compareSemver(current.bundleVersion, current.nativeVersion) > 0
      ? current.bundleVersion
      : current.nativeVersion;

  if (compareSemver(manifest.version, effectiveCurrent) <= 0) {
    return { status: 'up-to-date', current, manifest };
  }

  const needsNative = compareSemver(manifest.minNativeVersion, current.nativeVersion) > 0;
  const canHotUpdate =
    !needsNative &&
    current.supportsHotUpdate &&
    Boolean(manifest.bundleUrl && manifest.bundleSha256);

  return {
    status: canHotUpdate ? 'hot-available' : 'native-available',
    current,
    manifest,
  };
}

export async function startHotUpdateDownload(manifest: HotUpdateManifest): Promise<boolean> {
  if (!manifest.bundleUrl) return false;
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      return await invoke<boolean>('start_hot_update', {
        bundleUrl: manifest.bundleUrl,
        sha256: manifest.bundleSha256 || '',
        version: manifest.version,
        minNativeVersion: manifest.minNativeVersion || '0.0.0',
      });
    } catch {
      return false;
    }
  }

  const android = getAndroidBridge();
  if (android?.startHotUpdate) {
    try {
      return Boolean(
        android.startHotUpdate(
          manifest.bundleUrl,
          manifest.bundleSha256 || '',
          manifest.version,
          manifest.minNativeVersion || '0.0.0',
        ),
      );
    } catch {
      return false;
    }
  }
  return false;
}

export async function pollHotUpdateProgress(): Promise<HotUpdateProgress> {
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      return await invoke<HotUpdateProgress>('get_hot_update_progress');
    } catch {
      // fallback
    }
  }

  const android = getAndroidBridge();
  if (android?.getHotUpdateProgressJson) {
    try {
      return JSON.parse(android.getHotUpdateProgressJson()) as HotUpdateProgress;
    } catch {
      // fallback
    }
  }

  return {
    state: 'idle',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    version: '',
    error: '',
  };
}

export function applyHotUpdateReload(): void {
  const invoke = getTauriInvoke();
  if (invoke) {
    void invoke('apply_hot_update_reload').catch(() => window.location.reload());
    return;
  }
  const android = getAndroidBridge();
  if (android?.applyHotUpdateReload) {
    android.applyHotUpdateReload();
    return;
  }
  window.location.reload();
}

export function clearHotUpdateBundle(): void {
  const invoke = getTauriInvoke();
  if (invoke) {
    void invoke('clear_hot_update').catch(() => {});
    return;
  }
  const android = getAndroidBridge();
  if (android?.clearHotUpdate) {
    android.clearHotUpdate();
  }
}

export function openExternalDownload(url: string): void {
  if (!url) return;
  const invoke = getTauriInvoke();
  if (invoke) {
    void invoke('open_external_url', { url }).catch(() => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
    return;
  }
  const android = getAndroidBridge();
  if (android?.openExternalUrl) {
    android.openExternalUrl(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function pickPlatformDownloadUrl(
  platform: ClientPlatform,
  manifest: HotUpdateManifest,
): { label: string; url: string } {
  if (platform === 'android' && manifest.androidApkUrl) {
    return { label: '下载新版 Android APK', url: manifest.androidApkUrl };
  }
  if (platform === 'windows' && manifest.windowsSetupUrl) {
    return { label: '下载新版 Windows 安装包', url: manifest.windowsSetupUrl };
  }
  return {
    label: '打开 GitHub Release 下载页',
    url: manifest.releasePageUrl || RELEASE_PAGE_FALLBACK_URL,
  };
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
