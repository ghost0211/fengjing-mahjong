export interface LanHostStartResult {
  ok: boolean;
  port: number;
  hostToken: string;
  ips: string[];
  primaryIp: string;
  error?: string;
}

export interface LanHostStatus {
  running: boolean;
  port: number;
  hostToken: string;
  ips: string[];
  primaryIp: string;
  guestCount: number;
}

export interface DiscoveredLanHost {
  ip: string;
  port: number;
  url: string;
  hostName: string;
  roomId: string;
  status: 'WAITING' | 'IN_GAME' | 'FINISHED';
  occupied: number;
  humanCount: number;
  maxSeats: number;
  isSelf: boolean;
  lastSeenMs: number;
}

interface NativeLanBridge {
  isAndroidApk?: () => boolean;
  isLanSupported?: () => boolean;
  getLocalIpsJson?: () => string;
  startLanHost?: (preferredPort: number, hostName: string) => string;
  stopLanHost?: () => void;
  getLanHostStatusJson?: () => string;
  startLanDiscovery?: () => boolean;
  stopLanDiscovery?: () => void;
  getDiscoveredLanHostsJson?: () => string;
  vibrate?: (ms: number) => void;
}

interface TauriGlobal {
  core?: {
    invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
}

function getBridge(): NativeLanBridge | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { FengjingAndroid?: NativeLanBridge };
  return w.FengjingAndroid ?? null;
}

function getTauriInvoke(): (<T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    __TAURI__?: TauriGlobal;
    __TAURI_INTERNALS__?: { invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
  };
  return w.__TAURI__?.core?.invoke ?? w.__TAURI_INTERNALS__?.invoke ?? null;
}

export function isAndroidApkEnv(): boolean {
  try {
    return Boolean(getBridge()?.isAndroidApk?.());
  } catch {
    return false;
  }
}

export function isTauriDesktopEnv(): boolean {
  try {
    return getTauriInvoke() !== null;
  } catch {
    return false;
  }
}

export function isNativeLanHostSupported(): boolean {
  if (isTauriDesktopEnv()) return true;
  const b = getBridge();
  if (!b) return false;
  try {
    return typeof b.startLanHost === 'function' && (b.isLanSupported?.() ?? true);
  } catch {
    return false;
  }
}

export function triggerHaptic(ms = 18): void {
  try {
    const b = getBridge();
    if (b?.vibrate) {
      b.vibrate(ms);
      return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch {
    // ignore
  }
}

export async function startNativeLanHost(
  preferredPort: number,
  hostName: string,
): Promise<LanHostStartResult> {
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      const parsed = await invoke<Partial<LanHostStartResult>>('start_lan_host', {
        preferredPort,
        hostName: hostName || '枫泾房主',
      });
      if (!parsed?.ok || !parsed.port || !parsed.hostToken) {
        return {
          ok: false,
          port: 0,
          hostToken: '',
          ips: [],
          primaryIp: '',
          error: parsed?.error || '启动桌面局域网房主服务失败',
        };
      }
      const ips = Array.isArray(parsed.ips) ? parsed.ips : [];
      return {
        ok: true,
        port: parsed.port,
        hostToken: parsed.hostToken,
        ips,
        primaryIp: parsed.primaryIp || ips[0] || '',
      };
    } catch (err) {
      return {
        ok: false,
        port: 0,
        hostToken: '',
        ips: [],
        primaryIp: '',
        error: err instanceof Error ? err.message : '启动桌面局域网服务异常',
      };
    }
  }

  const b = getBridge();
  if (!b?.startLanHost) {
    return {
      ok: false,
      port: 0,
      hostToken: '',
      ips: [],
      primaryIp: '',
      error: '当前环境不支持本机内置房主（请在 Windows 桌面端或安卓 APK 中使用）',
    };
  }
  try {
    const raw = b.startLanHost(preferredPort, hostName || '枫泾房主');
    const parsed = JSON.parse(raw) as Partial<LanHostStartResult>;
    if (!parsed.ok || !parsed.port || !parsed.hostToken) {
      return {
        ok: false,
        port: 0,
        hostToken: '',
        ips: [],
        primaryIp: '',
        error: parsed.error || '启动局域网房主服务失败',
      };
    }
    const ips = Array.isArray(parsed.ips) ? parsed.ips : [];
    return {
      ok: true,
      port: parsed.port,
      hostToken: parsed.hostToken,
      ips,
      primaryIp: parsed.primaryIp || ips[0] || '',
    };
  } catch (err) {
    return {
      ok: false,
      port: 0,
      hostToken: '',
      ips: [],
      primaryIp: '',
      error: err instanceof Error ? err.message : '启动局域网服务异常',
    };
  }
}

export function stopNativeLanHost(): void {
  try {
    const invoke = getTauriInvoke();
    if (invoke) {
      void invoke('stop_lan_host').catch(() => {});
      return;
    }
    getBridge()?.stopLanHost?.();
  } catch {
    // ignore
  }
}

export function startNativeLanDiscovery(): boolean {
  try {
    const invoke = getTauriInvoke();
    if (invoke) {
      void invoke('start_lan_discovery').catch(() => {});
      return true;
    }
    return Boolean(getBridge()?.startLanDiscovery?.());
  } catch {
    return false;
  }
}

export function stopNativeLanDiscovery(): void {
  try {
    const invoke = getTauriInvoke();
    if (invoke) {
      void invoke('stop_lan_discovery').catch(() => {});
      return;
    }
    getBridge()?.stopLanDiscovery?.();
  } catch {
    // ignore
  }
}

export async function pollDiscoveredLanHosts(): Promise<DiscoveredLanHost[]> {
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      const list = await invoke<DiscoveredLanHost[]>('get_discovered_lan_hosts');
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }
  const b = getBridge();
  if (!b?.getDiscoveredLanHostsJson) return [];
  try {
    const parsed = JSON.parse(b.getDiscoveredLanHostsJson());
    return Array.isArray(parsed) ? (parsed as DiscoveredLanHost[]) : [];
  } catch {
    return [];
  }
}

export function buildLanJoinUrl(ip: string, port: number, roomId?: string): string {
  const base = `http://${ip}:${port}`;
  if (roomId && /^\d{6}$/.test(roomId)) {
    return `${base}/?lan=1&room=${roomId}`;
  }
  return `${base}/?lan=1`;
}

export function parseLanJoinUrl(text: string): { serverUrl: string; roomId: string } | null {
  const input = text.trim();
  if (!/^https?:\/\//i.test(input)) return null;

  try {
    const url = new URL(input);
    const roomId = url.searchParams.get('room');
    if (!roomId || !/^\d{6}$/.test(roomId) || url.username || url.password) return null;

    const serverUrl = url.origin + url.pathname.replace(/\/+$/, '');
    return { serverUrl, roomId };
  } catch {
    return null;
  }
}

export function buildLanHostBridgeWsUrl(port: number, hostToken: string): string {
  return `ws://127.0.0.1:${port}/host?token=${encodeURIComponent(hostToken)}`;
}
