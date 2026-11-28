/**
 * 枫泾麻将 · 互联网纯客户端 P2P 联机引擎（WebRTC DataChannel 星型房主拓扑）
 *
 * 架构亮点：
 * 1. 游戏权威逻辑（发牌/算番/防作弊/机器人）100% 运行在房主本机的 LocalHostController 中，无需任何游戏云服务器！
 * 2. 支持双通道接入：
 *    - 模式 A（6 位房号一键联机）：通过国内可达公共 WSS 信令仅交换 ~1KB SDP/ICE，建连后走国内 STUN（小米/腾讯/B站）P2P 直连；
 *    - 模式 B（真·零云微信口令直连）：离线生成压缩 SDP 邀请口令（FJMJ-O1:... / FJMJ-A1:...），微信复制粘贴即可建立 P2P 直连。
 * 3. 可选自定义信令与自定义 TURN 中继配置，兼顾 0 成本试水与后续升级 100% 穿透。
 */

import type { ClientMessage, ServerMessage } from '@fengjing/protocol';
import type { LocalWorkerTransport } from './localTransport.js';
import {
  MqttSignalingClient,
  connectFirstAvailableBroker,
  resolveBrokerList,
} from './mqttSignaling.js';
import type { ConnectionStatus, GameTransport } from './wsClient.js';

export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  {
    urls: [
      'stun:stun.miwifi.com:3478',
      'stun:stun.qq.com:3478',
      'stun:stun.chat.bilibili.com:3478',
    ],
  },
  {
    urls: [
      'stun:stun.cloudflare.com:3478',
      'stun:stun.l.google.com:19302',
    ],
  },
];

export interface P2pNetworkConfig {
  customBrokerUrl?: string;
  /** 可选自定义 TURN/STUN，支持多行或逗号分隔，格式如：turn:host:3478|user|pass 或 stun:host:3478 */
  customIceConfig?: string;
}

export interface P2pHostStatus {
  roomId: string;
  signalingState: 'connecting' | 'ready' | 'offline';
  brokerLabel: string;
  peerCount: number;
  lastError?: string;
}

type SignalEnvelope =
  | { t: 'hello'; guestId: string; name?: string }
  | { t: 'offer'; sdp: string; hostName?: string }
  | { t: 'answer'; guestId: string; sdp: string }
  | { t: 'ice'; from: string; candidate: RTCIceCandidateInit };

export function isWebRtcSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.RTCPeerConnection === 'function';
}

export function buildIceServers(customIceConfig?: string): RTCIceServer[] {
  const result: RTCIceServer[] = [];
  const raw = (customIceConfig || '').trim();
  if (raw) {
    const entries = raw
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const entry of entries) {
      const parts = entry.split('|').map((s) => s.trim());
      const url = parts[0];
      if (!url || (!url.startsWith('stun:') && !url.startsWith('turn:') && !url.startsWith('turns:'))) {
        continue;
      }
      const server: RTCIceServer = { urls: url };
      if (parts[1]) server.username = parts[1];
      if (parts[2]) server.credential = parts[2];
      result.push(server);
    }
  }
  return [...result, ...DEFAULT_ICE_SERVERS];
}

function brokerShortLabel(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function randomId(prefix: string): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 10; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return `${prefix}_${s}`;
}

function roomHostTopic(roomId: string): string {
  return `fjmj/v1/r/${roomId}/host`;
}

function roomGuestTopic(roomId: string, guestId: string): string {
  return `fjmj/v1/r/${roomId}/g/${guestId}`;
}

/* ===================== 离线口令压缩编码（FJMJ-O1 / FJMJ-A1） ===================== */

interface ManualSignalPayload {
  v: 1;
  r: string;
  s: string;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

function createSafePeerConnection(customIceConfig?: string): RTCPeerConnection {
  try {
    return new RTCPeerConnection({ iceServers: buildIceServers(customIceConfig) });
  } catch {
    return new RTCPeerConnection({ iceServers: DEFAULT_ICE_SERVERS });
  }
}

async function readAllStreamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function compressText(text: string): Promise<{ compressed: boolean; data: Uint8Array }> {
  const raw = new TextEncoder().encode(text);
  if (
    typeof CompressionStream !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof Blob.prototype.stream === 'function'
  ) {
    try {
      // 使用 Blob.stream().pipeThrough(...) + 显式 reader 循环，并加 800ms 硬超时保护，
      // 彻底杜绝任何 WebView / WebView2 的 TransformStream 背压死锁或永久挂起。
      const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      const data = await withTimeout(readAllStreamBytes(stream), 800, 'compress timeout');
      if (data.byteLength > 0) {
        return { compressed: true, data };
      }
    } catch {
      // fallback raw (FJMJ-O1R / FJMJ-A1R)
    }
  }
  return { compressed: false, data: raw };
}

async function decompressText(compressed: boolean, data: Uint8Array): Promise<string> {
  if (compressed) {
    if (
      typeof DecompressionStream === 'undefined' ||
      typeof Blob === 'undefined' ||
      typeof Blob.prototype.stream !== 'function'
    ) {
      throw new Error('当前浏览器版本过低，不支持解压该压缩口令');
    }
    const stream = new Blob([data as unknown as BlobPart])
      .stream()
      .pipeThrough(new DecompressionStream('deflate-raw'));
    const bytes = await withTimeout(
      readAllStreamBytes(stream),
      1800,
      '解析压缩口令超时，请检查口令是否复制完整',
    );
    return new TextDecoder().decode(bytes);
  }
  return new TextDecoder().decode(data);
}

export async function encodeManualCode(
  kind: 'offer' | 'answer',
  roomId: string,
  sdp: string,
): Promise<string> {
  const json = JSON.stringify({ v: 1, r: roomId, s: sdp } satisfies ManualSignalPayload);
  const { compressed, data } = await compressText(json);
  const tag = kind === 'offer' ? (compressed ? 'FJMJ-O1Z:' : 'FJMJ-O1R:') : compressed ? 'FJMJ-A1Z:' : 'FJMJ-A1R:';
  return `${tag}${bytesToBase64Url(data)}`;
}

export async function decodeManualCode(
  rawCode: string,
  expectedKind: 'offer' | 'answer',
): Promise<{ roomId: string; sdp: string }> {
  const cleaned = rawCode.trim().replace(/\s+/g, '');
  const prefixZ = expectedKind === 'offer' ? 'FJMJ-O1Z:' : 'FJMJ-A1Z:';
  const prefixR = expectedKind === 'offer' ? 'FJMJ-O1R:' : 'FJMJ-A1R:';

  let compressed = false;
  let body = '';
  if (cleaned.startsWith(prefixZ)) {
    compressed = true;
    body = cleaned.slice(prefixZ.length);
  } else if (cleaned.startsWith(prefixR)) {
    compressed = false;
    body = cleaned.slice(prefixR.length);
  } else {
    throw new Error(
      expectedKind === 'offer'
        ? '无效的房主邀请口令（应以 FJMJ-O1 开头）'
        : '无效的牌友应答口令（应以 FJMJ-A1 开头）',
    );
  }

  const bytes = base64UrlToBytes(body);
  const text = await decompressText(compressed, bytes);
  const parsed = JSON.parse(text) as Partial<ManualSignalPayload>;
  if (!parsed || parsed.v !== 1 || typeof parsed.r !== 'string' || typeof parsed.s !== 'string') {
    throw new Error('口令内容损坏，请重新复制完整口令');
  }
  return { roomId: parsed.r, sdp: parsed.s };
}

interface IceGatheringTracker {
  wait: (maxWaitMs?: number) => Promise<void>;
  dispose: () => void;
}

/**
 * 必须在 setLocalDescription 之前挂载，避免早期 srflx 候选或快速 complete 丢失导致多等满超时。
 */
function createIceGatheringTracker(pc: RTCPeerConnection): IceGatheringTracker {
  let done = pc.iceGatheringState === 'complete';
  let sawSrflx = false;
  let srflxTimer: ReturnType<typeof setTimeout> | null = null;
  let hardTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveWait: (() => void) | null = null;

  const cleanup = () => {
    if (srflxTimer !== null) {
      clearTimeout(srflxTimer);
      srflxTimer = null;
    }
    if (hardTimer !== null) {
      clearTimeout(hardTimer);
      hardTimer = null;
    }
    pc.removeEventListener('icegatheringstatechange', onState);
    pc.removeEventListener('icecandidate', onCand);
  };

  const finish = () => {
    if (done) return;
    done = true;
    cleanup();
    const cb = resolveWait;
    resolveWait = null;
    cb?.();
  };

  const onState = () => {
    if (pc.iceGatheringState === 'complete') finish();
  };

  const onCand = (ev: RTCPeerConnectionIceEvent) => {
    if (!ev.candidate) {
      finish();
    } else if (ev.candidate.candidate.includes(' typ srflx')) {
      sawSrflx = true;
      if (resolveWait && srflxTimer === null) {
        srflxTimer = setTimeout(finish, 450);
      }
    }
  };

  if (!done) {
    pc.addEventListener('icegatheringstatechange', onState);
    pc.addEventListener('icecandidate', onCand);
  }

  return {
    wait(maxWaitMs = 2200): Promise<void> {
      if (done || pc.iceGatheringState === 'complete') {
        finish();
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        resolveWait = resolve;
        if (sawSrflx && srflxTimer === null) {
          srflxTimer = setTimeout(finish, 450);
        }
        hardTimer = setTimeout(finish, maxWaitMs);
      });
    },
    dispose() {
      done = true;
      resolveWait = null;
      cleanup();
    },
  };
}

/* ===================== 房主侧 P2P 接入管理器 ===================== */

interface HostPeerSlot {
  guestId: string;
  extPeerId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel;
  opened: boolean;
  remoteDescSet: boolean;
  pendingIce: RTCIceCandidateInit[];
}

export class P2pHostManager {
  private signaling: MqttSignalingClient | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private roomId = '';
  private hostName = '';
  private brokerLabel = '';
  private signalingState: P2pHostStatus['signalingState'] = 'offline';
  private lastError?: string;

  private readonly peers = new Map<string, HostPeerSlot>();
  private readonly extToGuest = new Map<string, string>();
  private readonly manualInvites = new Map<string, HostPeerSlot>();
  private unsubExtSend: (() => void) | null = null;
  private unsubExtKick: (() => void) | null = null;

  constructor(
    private readonly hostTransport: LocalWorkerTransport,
    private readonly config: P2pNetworkConfig,
    private readonly onStatus: (status: P2pHostStatus) => void,
  ) {
    this.unsubExtSend = hostTransport.onExternalPeerSend((extPeerId, payload) => {
      const guestId = this.extToGuest.get(extPeerId);
      if (!guestId) return;
      const slot = this.peers.get(guestId) ?? this.manualInvites.get(guestId);
      if (slot && slot.dc.readyState === 'open') {
        try {
          slot.dc.send(payload);
        } catch {
          // ignore send error on closing channel
        }
      }
    });

    this.unsubExtKick = hostTransport.onExternalPeerKick((extPeerId) => {
      const guestId = this.extToGuest.get(extPeerId);
      if (guestId) this.cleanupPeer(guestId);
    });
  }

  private emitStatus(): void {
    let openCount = 0;
    for (const p of this.peers.values()) if (p.opened) openCount++;
    for (const p of this.manualInvites.values()) if (p.opened) openCount++;
    this.onStatus({
      roomId: this.roomId,
      signalingState: this.signalingState,
      brokerLabel: this.brokerLabel,
      peerCount: openCount,
      lastError: this.lastError,
    });
  }

  async start(roomId: string, hostName: string): Promise<void> {
    if (this.disposed) return;
    if (!isWebRtcSupported()) {
      this.signalingState = 'offline';
      this.lastError = '当前运行环境不支持 WebRTC P2P';
      this.emitStatus();
      return;
    }

    this.roomId = roomId;
    this.hostName = hostName;
    this.signalingState = 'connecting';
    this.lastError = undefined;
    this.emitStatus();

    await this.connectSignalingLoop();
  }

  private async connectSignalingLoop(): Promise<void> {
    if (this.disposed || !this.roomId) return;
    if (this.signaling) {
      this.signaling.dispose();
      this.signaling = null;
    }

    try {
      const { client, brokerUrl } = await connectFirstAvailableBroker(
        this.config.customBrokerUrl,
        4500,
      );
      if (this.disposed) {
        client.dispose();
        return;
      }
      this.signaling = client;
      this.brokerLabel = brokerShortLabel(brokerUrl);
      this.signalingState = 'ready';
      this.lastError = undefined;

      client.onMessage((_topic, raw) => {
        void this.handleSignalMessage(raw);
      });
      client.onClose(() => {
        if (this.disposed) return;
        this.signalingState = 'connecting';
        this.emitStatus();
        this.scheduleSignalingReconnect();
      });

      client.subscribe(roomHostTopic(this.roomId));
      this.emitStatus();
    } catch (err) {
      if (this.disposed) return;
      this.signalingState = 'offline';
      this.lastError = err instanceof Error ? err.message : '信令连接失败，仍可用微信离线口令直连';
      this.emitStatus();
      this.scheduleSignalingReconnect();
    }
  }

  private scheduleSignalingReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectSignalingLoop();
    }, 4000);
  }

  private bindPeerChannel(slot: HostPeerSlot): void {
    const { pc, dc, extPeerId, guestId } = slot;
    this.extToGuest.set(extPeerId, guestId);

    dc.onopen = () => {
      if (this.disposed) return;
      slot.opened = true;
      this.hostTransport.openExternalPeer(extPeerId);
      this.emitStatus();
    };

    dc.onmessage = (ev) => {
      if (this.disposed || typeof ev.data !== 'string') return;
      this.hostTransport.deliverExternalPeerMessage(extPeerId, ev.data);
    };

    dc.onclose = () => {
      this.cleanupPeer(guestId);
    };

    pc.onconnectionstatechange = () => {
      if (
        pc.connectionState === 'failed' ||
        pc.connectionState === 'closed' ||
        pc.connectionState === 'disconnected'
      ) {
        if (pc.connectionState === 'disconnected') {
          setTimeout(() => {
            if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
              this.cleanupPeer(guestId);
            }
          }, 5000);
        } else {
          this.cleanupPeer(guestId);
        }
      }
    };
  }

  private async handleSignalMessage(raw: string): Promise<void> {
    if (this.disposed || !this.signaling || !this.roomId) return;
    let msg: SignalEnvelope;
    try {
      msg = JSON.parse(raw) as SignalEnvelope;
    } catch {
      return;
    }
    if (!msg || typeof msg.t !== 'string') return;

    if (msg.t === 'hello' && typeof msg.guestId === 'string') {
      const guestId = msg.guestId;
      // 如果已有旧连接仍在握手期，替换成最新连接
      const existing = this.peers.get(guestId);
      if (existing) {
        if (existing.opened) return;
        this.cleanupPeer(guestId);
      }

      const pc = new RTCPeerConnection({ iceServers: buildIceServers(this.config.customIceConfig) });
      const dc = pc.createDataChannel('fjmj-game', { ordered: true });
      const slot: HostPeerSlot = {
        guestId,
        extPeerId: `p2p:${guestId}`,
        pc,
        dc,
        opened: false,
        remoteDescSet: false,
        pendingIce: [],
      };
      this.peers.set(guestId, slot);
      this.bindPeerChannel(slot);

      pc.onicecandidate = (ev) => {
        if (ev.candidate && this.signaling?.isConnected) {
          const out: SignalEnvelope = {
            t: 'ice',
            from: 'host',
            candidate: ev.candidate.toJSON(),
          };
          this.signaling.publish(roomGuestTopic(this.roomId, guestId), JSON.stringify(out));
        }
      };

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (offer.sdp && this.signaling?.isConnected) {
          const out: SignalEnvelope = {
            t: 'offer',
            sdp: offer.sdp,
            hostName: this.hostName,
          };
          this.signaling.publish(roomGuestTopic(this.roomId, guestId), JSON.stringify(out));
        }
      } catch {
        this.cleanupPeer(guestId);
      }
      return;
    }

    if (msg.t === 'answer' && typeof msg.guestId === 'string' && typeof msg.sdp === 'string') {
      const slot = this.peers.get(msg.guestId);
      if (!slot || slot.remoteDescSet) return;
      try {
        await slot.pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
        slot.remoteDescSet = true;
        for (const cand of slot.pendingIce) {
          await slot.pc.addIceCandidate(cand).catch(() => {});
        }
        slot.pendingIce = [];
      } catch {
        this.cleanupPeer(msg.guestId);
      }
      return;
    }

    if (msg.t === 'ice' && typeof msg.from === 'string' && msg.candidate) {
      const slot = this.peers.get(msg.from);
      if (!slot) return;
      if (slot.remoteDescSet) {
        await slot.pc.addIceCandidate(msg.candidate).catch(() => {});
      } else {
        slot.pendingIce.push(msg.candidate);
      }
    }
  }

  /** 真·零云模式：房主离线生成一条可发微信的邀请口令 */
  async createManualInvite(
    onStage?: (stage: string) => void,
  ): Promise<{ inviteId: string; offerCode: string }> {
    if (!this.roomId) throw new Error('房间尚未创建');
    if (!isWebRtcSupported()) throw new Error('当前设备不支持 WebRTC P2P');

    onStage?.('正在初始化 P2P 通道…');
    const inviteId = randomId('m');
    const pc = createSafePeerConnection(this.config.customIceConfig);
    const dc = pc.createDataChannel('fjmj-game', { ordered: true });
    const slot: HostPeerSlot = {
      guestId: inviteId,
      extPeerId: `p2p:${inviteId}`,
      pc,
      dc,
      opened: false,
      remoteDescSet: false,
      pendingIce: [],
    };
    this.manualInvites.set(inviteId, slot);
    this.bindPeerChannel(slot);

    const iceTracker = createIceGatheringTracker(pc);
    try {
      const offer = await withTimeout(
        pc.createOffer(),
        4000,
        '创建本地连接信息超时，请重试',
      );
      await withTimeout(
        pc.setLocalDescription(offer),
        4000,
        '初始化本地网络描述超时，请重试',
      );
      onStage?.('正在探测网络并收集节点…');
      await iceTracker.wait(2200);
      const localSdp = pc.localDescription?.sdp || offer.sdp || '';
      if (!localSdp) {
        throw new Error('生成本地连接信息失败');
      }

      onStage?.('正在打包邀请口令…');
      const offerCode = await withTimeout(
        encodeManualCode('offer', this.roomId, localSdp),
        2000,
        '打包邀请口令超时，请重试',
      );
      return { inviteId, offerCode };
    } catch (err) {
      iceTracker.dispose();
      this.cleanupPeer(inviteId);
      throw err;
    }
  }

  /** 真·零云模式：房主粘贴牌友发回的应答口令完成 P2P 直连 */
  async acceptManualAnswer(inviteId: string, answerCode: string): Promise<void> {
    const slot = this.manualInvites.get(inviteId);
    if (!slot) throw new Error('请先生成一条邀请口令');
    const decoded = await withTimeout(
      decodeManualCode(answerCode, 'answer'),
      2500,
      '解析应答口令超时，请检查口令是否完整',
    );
    await withTimeout(
      slot.pc.setRemoteDescription({ type: 'answer', sdp: decoded.sdp }),
      4000,
      '建立 P2P 连接超时，请重新生成邀请口令',
    );
    slot.remoteDescSet = true;
  }

  private cleanupPeer(guestId: string): void {
    const slot = this.peers.get(guestId) ?? this.manualInvites.get(guestId);
    if (!slot) return;
    this.peers.delete(guestId);
    this.manualInvites.delete(guestId);
    this.extToGuest.delete(slot.extPeerId);
    if (slot.opened) {
      slot.opened = false;
      this.hostTransport.closeExternalPeer(slot.extPeerId);
    }
    try {
      slot.dc.onopen = null;
      slot.dc.onmessage = null;
      slot.dc.onclose = null;
      slot.dc.close();
    } catch {
      // ignore
    }
    try {
      slot.pc.onicecandidate = null;
      slot.pc.onconnectionstatechange = null;
      slot.pc.close();
    } catch {
      // ignore
    }
    this.emitStatus();
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.signaling) {
      this.signaling.dispose();
      this.signaling = null;
    }
    for (const id of [...this.peers.keys(), ...this.manualInvites.keys()]) {
      this.cleanupPeer(id);
    }
    this.unsubExtSend?.();
    this.unsubExtKick?.();
    this.unsubExtSend = null;
    this.unsubExtKick = null;
  }
}

/* ===================== 牌友侧 WebRTC Guest Transport ===================== */

export class WebRtcGuestTransport implements GameTransport {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private signaling: MqttSignalingClient | null = null;
  private status: ConnectionStatus = 'disconnected';
  private disposed = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly messageListeners = new Set<(msg: ServerMessage) => void>();
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>();

  constructor(
    private readonly roomId: string,
    private readonly playerName: string,
    private readonly config: P2pNetworkConfig,
    private readonly onNotice?: (msg: string) => void,
  ) {}

  onMessage(cb: (msg: ServerMessage) => void): () => void {
    this.messageListeners.add(cb);
    return () => this.messageListeners.delete(cb);
  }

  onStatus(cb: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => this.statusListeners.delete(cb);
  }

  private setStatus(st: ConnectionStatus): void {
    this.status = st;
    for (const cb of this.statusListeners) cb(st);
  }

  connect(): void {
    if (this.disposed) return;
    if (!isWebRtcSupported()) {
      this.onNotice?.('当前设备不支持 WebRTC 互联网直连');
      this.setStatus('disconnected');
      return;
    }
    void this.dialAcrossBrokers();
  }

  private async dialAcrossBrokers(): Promise<void> {
    if (this.disposed) return;
    this.setStatus('connecting');
    const brokers = resolveBrokerList(this.config.customBrokerUrl);

    for (let i = 0; i < brokers.length; i++) {
      if (this.disposed) return;
      const brokerUrl = brokers[i];
      const ok = await this.tryConnectViaBroker(brokerUrl);
      if (ok || this.disposed) return;
    }

    if (!this.disposed) {
      this.setStatus('disconnected');
      this.onNotice?.(
        '未找到该房间或 P2P 穿透失败（若双方都在 4G/5G 移动网，请一方切换 Wi-Fi 或使用微信离线口令）',
      );
    }
  }

  private tryConnectViaBroker(brokerUrl: string): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      let offerReceived = false;
      let remoteDescSet = false;
      const pendingIce: RTCIceCandidateInit[] = [];
      let helloInterval: ReturnType<typeof setInterval> | null = null;
      let offerTimeout: ReturnType<typeof setTimeout> | null = null;
      let iceTimeout: ReturnType<typeof setTimeout> | null = null;

      const guestId = randomId('g');
      const sig = new MqttSignalingClient(brokerUrl);
      this.signaling = sig;

      const clearTimers = () => {
        if (helloInterval) {
          clearInterval(helloInterval);
          helloInterval = null;
        }
        if (offerTimeout) {
          clearTimeout(offerTimeout);
          offerTimeout = null;
        }
        if (iceTimeout) {
          clearTimeout(iceTimeout);
          iceTimeout = null;
        }
      };

      const failAttempt = () => {
        if (settled) return;
        settled = true;
        clearTimers();
        sig.dispose();
        if (this.signaling === sig) this.signaling = null;
        this.closeRtcOnly();
        resolve(false);
      };

      const succeedAttempt = () => {
        if (settled) return;
        settled = true;
        clearTimers();
        // 数据通道已打通，关闭信令节省资源，后续全程走 P2P 直连
        sig.dispose();
        if (this.signaling === sig) this.signaling = null;
        this.setStatus('connected');
        this.startPing();
        resolve(true);
      };

      sig
        .connect(4200)
        .then(() => {
          if (this.disposed || settled) return;

          const pc = new RTCPeerConnection({
            iceServers: buildIceServers(this.config.customIceConfig),
          });
          this.pc = pc;

          pc.onicecandidate = (ev) => {
            if (ev.candidate && sig.isConnected) {
              const out: SignalEnvelope = {
                t: 'ice',
                from: guestId,
                candidate: ev.candidate.toJSON(),
              };
              sig.publish(roomHostTopic(this.roomId), JSON.stringify(out));
            }
          };

          pc.ondatachannel = (ev) => {
            const dc = ev.channel;
            this.dc = dc;
            dc.onopen = () => {
              if (this.disposed) return;
              succeedAttempt();
            };
            dc.onmessage = (msgEv) => {
              if (this.disposed || typeof msgEv.data !== 'string') return;
              try {
                const parsed = JSON.parse(msgEv.data) as ServerMessage;
                for (const cb of this.messageListeners) cb(parsed);
              } catch {
                // ignore malformed
              }
            };
            dc.onclose = () => {
              if (!settled) {
                failAttempt();
                return;
              }
              this.handleRuntimeDisconnect();
            };
          };

          pc.onconnectionstatechange = () => {
            if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
              if (!settled) failAttempt();
              else this.handleRuntimeDisconnect();
            }
          };

          sig.onMessage((_topic, raw) => {
            void (async () => {
              let msg: SignalEnvelope;
              try {
                msg = JSON.parse(raw) as SignalEnvelope;
              } catch {
                return;
              }
              if (msg.t === 'offer' && typeof msg.sdp === 'string' && !offerReceived) {
                offerReceived = true;
                if (helloInterval) {
                  clearInterval(helloInterval);
                  helloInterval = null;
                }
                if (offerTimeout) {
                  clearTimeout(offerTimeout);
                  offerTimeout = null;
                }
                // 收到房主 Offer 后，给 ICE 打洞 10 秒窗口
                iceTimeout = setTimeout(() => {
                  failAttempt();
                }, 10_000);

                try {
                  await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
                  remoteDescSet = true;
                  for (const cand of pendingIce) {
                    await pc.addIceCandidate(cand).catch(() => {});
                  }
                  pendingIce.length = 0;

                  const answer = await pc.createAnswer();
                  await pc.setLocalDescription(answer);
                  if (answer.sdp && sig.isConnected) {
                    const out: SignalEnvelope = {
                      t: 'answer',
                      guestId,
                      sdp: answer.sdp,
                    };
                    sig.publish(roomHostTopic(this.roomId), JSON.stringify(out));
                  }
                } catch {
                  failAttempt();
                }
              } else if (msg.t === 'ice' && msg.candidate) {
                if (remoteDescSet) {
                  await pc.addIceCandidate(msg.candidate).catch(() => {});
                } else {
                  pendingIce.push(msg.candidate);
                }
              }
            })();
          });

          sig.subscribe(roomGuestTopic(this.roomId, guestId));

          const sendHello = () => {
            if (!sig.isConnected || offerReceived) return;
            const out: SignalEnvelope = { t: 'hello', guestId, name: this.playerName };
            sig.publish(roomHostTopic(this.roomId), JSON.stringify(out));
          };

          // 稍等 180ms 确保 SUBACK 生效再发首包 hello
          setTimeout(sendHello, 180);
          helloInterval = setInterval(sendHello, 1300);
          offerTimeout = setTimeout(() => {
            if (!offerReceived) failAttempt();
          }, 4300);
        })
        .catch(() => {
          failAttempt();
        });
    });
  }

  private handleRuntimeDisconnect(): void {
    if (this.disposed) return;
    this.stopPing();
    this.closeRtcOnly();
    this.setStatus('disconnected');
    if (this.reconnectTimer === null) {
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (!this.disposed) void this.dialAcrossBrokers();
      }, 2500);
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.dc && this.dc.readyState === 'open') {
        this.send({ type: 'PING', ts: Date.now() });
      }
    }, 10_000);
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private closeRtcOnly(): void {
    if (this.dc) {
      const oldDc = this.dc;
      this.dc = null;
      oldDc.onopen = null;
      oldDc.onmessage = null;
      oldDc.onclose = null;
      try {
        oldDc.close();
      } catch {
        // ignore
      }
    }
    if (this.pc) {
      const oldPc = this.pc;
      this.pc = null;
      oldPc.onicecandidate = null;
      oldPc.ondatachannel = null;
      oldPc.onconnectionstatechange = null;
      try {
        oldPc.close();
      } catch {
        // ignore
      }
    }
  }

  send(msg: ClientMessage): boolean {
    if (!this.dc || this.dc.readyState !== 'open') return false;
    try {
      this.dc.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.signaling) {
      this.signaling.dispose();
      this.signaling = null;
    }
    this.closeRtcOnly();
    this.setStatus('disconnected');
  }
}

/* ===================== 真·零云离线口令 Guest Transport ===================== */

export class ManualWebRtcGuestTransport implements GameTransport {
  private dc: RTCDataChannel | null = null;
  private status: ConnectionStatus = 'connecting';
  private disposed = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private readonly messageListeners = new Set<(msg: ServerMessage) => void>();
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>();

  constructor(private readonly pc: RTCPeerConnection) {
    pc.ondatachannel = (ev) => {
      const dc = ev.channel;
      this.dc = dc;
      dc.onopen = () => {
        if (this.disposed) return;
        this.setStatus('connected');
        this.startPing();
      };
      dc.onmessage = (msgEv) => {
        if (this.disposed || typeof msgEv.data !== 'string') return;
        try {
          const parsed = JSON.parse(msgEv.data) as ServerMessage;
          for (const cb of this.messageListeners) cb(parsed);
        } catch {
          // ignore
        }
      };
      dc.onclose = () => {
        this.stopPing();
        this.setStatus('disconnected');
      };
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.stopPing();
        this.setStatus('disconnected');
      }
    };
  }

  onMessage(cb: (msg: ServerMessage) => void): () => void {
    this.messageListeners.add(cb);
    return () => this.messageListeners.delete(cb);
  }

  onStatus(cb: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => this.statusListeners.delete(cb);
  }

  private setStatus(st: ConnectionStatus): void {
    this.status = st;
    for (const cb of this.statusListeners) cb(st);
  }

  connect(): void {
    if (!this.disposed && this.status === 'disconnected') {
      this.setStatus('connecting');
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.dc && this.dc.readyState === 'open') {
        this.send({ type: 'PING', ts: Date.now() });
      }
    }, 10_000);
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  send(msg: ClientMessage): boolean {
    if (!this.dc || this.dc.readyState !== 'open') return false;
    try {
      this.dc.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopPing();
    try {
      this.dc?.close();
    } catch {
      // ignore
    }
    try {
      this.pc.close();
    } catch {
      // ignore
    }
    this.dc = null;
    this.setStatus('disconnected');
  }
}

export async function createManualGuestAnswer(
  offerCode: string,
  config: P2pNetworkConfig,
  onStage?: (stage: string) => void,
): Promise<{ roomId: string; answerCode: string; transport: ManualWebRtcGuestTransport }> {
  if (!isWebRtcSupported()) {
    throw new Error('当前设备不支持 WebRTC P2P');
  }
  onStage?.('正在解析房主邀请口令…');
  const { roomId, sdp } = await withTimeout(
    decodeManualCode(offerCode, 'offer'),
    2500,
    '解析邀请口令超时，请检查口令是否完整',
  );

  onStage?.('正在初始化 P2P 通道…');
  const pc = createSafePeerConnection(config.customIceConfig);
  const transport = new ManualWebRtcGuestTransport(pc);
  const iceTracker = createIceGatheringTracker(pc);

  try {
    await withTimeout(
      pc.setRemoteDescription({ type: 'offer', sdp }),
      4000,
      '应用房主口令超时，请检查口令是否完整或已过期',
    );
    const answer = await withTimeout(pc.createAnswer(), 4000, '生成应答连接信息超时，请重试');
    await withTimeout(
      pc.setLocalDescription(answer),
      4000,
      '写入本地应答信息超时，请重试',
    );
    onStage?.('正在探测网络并收集节点…');
    await iceTracker.wait(2200);
    const localSdp = pc.localDescription?.sdp || answer.sdp || '';
    if (!localSdp) {
      throw new Error('生成应答口令失败');
    }

    onStage?.('正在打包应答口令…');
    const answerCode = await withTimeout(
      encodeManualCode('answer', roomId, localSdp),
      2000,
      '打包应答口令超时，请重试',
    );
    return { roomId, answerCode, transport };
  } catch (err) {
    iceTracker.dispose();
    transport.dispose();
    throw err;
  }
}
