import dgram from 'node:dgram';
import os from 'node:os';
import type { RoomSummary } from '@fengjing/protocol';

export const LAN_DISCOVERY_PORT = 30029;
export const LAN_BEACON_MAGIC = 'FJMJ_LAN_V1';

export function getLanIpv4Addresses(): string[] {
  const ifaces = os.networkInterfaces();
  const candidates: Array<{ ip: string; priority: number }> = [];

  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    const lower = name.toLowerCase();
    if (
      lower.includes('lo') ||
      lower.includes('tun') ||
      lower.includes('docker') ||
      lower.includes('veth') ||
      lower.includes('wsl')
    ) {
      continue;
    }
    const prio =
      lower.includes('wlan') || lower.includes('wi-fi') || lower.includes('ap')
        ? 0
        : lower.includes('eth') || lower.includes('en')
          ? 1
          : 2;

    for (const addr of list) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (
        addr.address.startsWith('192.168.') ||
        addr.address.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(addr.address)
      ) {
        candidates.push({ ip: addr.address, priority: prio });
      }
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return Array.from(new Set(candidates.map((c) => c.ip)));
}

/**
 * 局域网 UDP 广播信标：使 Windows / Linux 桌面或服务端也能被同局域网安卓 APK 自动发现。
 */
export class LanBeaconBroadcaster {
  private socket: dgram.Socket | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private rooms: RoomSummary[] = [];

  constructor(
    private readonly port: number,
    private readonly hostName: string,
  ) {}

  updateRooms(rooms: RoomSummary[]): void {
    this.rooms = rooms;
  }

  start(): void {
    if (this.socket) return;
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', () => {
        // 忽略受限网络环境下的广播错误
      });
      sock.bind(0, () => {
        try {
          sock.setBroadcast(true);
        } catch {
          // ignore
        }
        this.sendOnce();
        this.timer = setInterval(() => this.sendOnce(), 1800);
      });
      this.socket = sock;
    } catch {
      // ignore
    }
  }

  private sendOnce(): void {
    if (!this.socket) return;
    const primaryRoom =
      this.rooms.find((r) => r.status === 'WAITING') ?? this.rooms[0] ?? null;
    const payload = JSON.stringify({
      magic: LAN_BEACON_MAGIC,
      port: this.port,
      hostName: primaryRoom?.hostName || this.hostName,
      roomId: primaryRoom?.roomId || '',
      status: primaryRoom?.status || 'WAITING',
      occupied: primaryRoom?.occupied ?? 0,
      humanCount: primaryRoom?.humanCount ?? 0,
      maxSeats: 4,
      ts: Date.now(),
    });
    const buf = Buffer.from(payload, 'utf8');
    try {
      this.socket.send(buf, 0, buf.length, LAN_DISCOVERY_PORT, '255.255.255.255');
    } catch {
      // ignore
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }
  }
}
