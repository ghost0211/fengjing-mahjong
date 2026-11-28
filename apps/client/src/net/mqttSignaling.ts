/**
 * 极简零依赖 MQTT 3.1.1 over WebSocket (WSS) 信令客户端：
 * - 专为 WebRTC P2P 握手设计，仅交换 ~1KB SDP/ICE 信令，不承载游戏流量
 * - 纯浏览器标准 WebSocket + Uint8Array 实现，零外部 npm 依赖，完美兼容 Android WebView / Windows WebView2
 * - 支持自动多公共国内可达节点切换与断线自动重连重订阅
 */

export const DEFAULT_SIGNALING_BROKERS: readonly string[] = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeRemainingLength(len: number): number[] {
  const bytes: number[] = [];
  let x = len;
  do {
    let encoded = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encoded |= 0x80;
    bytes.push(encoded);
  } while (x > 0);
  return bytes;
}

export function decodeRemainingLength(
  buf: Uint8Array,
  offset: number,
): { value: number; bytesRead: number } | null {
  let multiplier = 1;
  let value = 0;
  let bytesRead = 0;
  while (bytesRead < 4) {
    if (offset + bytesRead >= buf.length) return null;
    const encoded = buf[offset + bytesRead];
    bytesRead += 1;
    value += (encoded & 0x7f) * multiplier;
    if ((encoded & 0x80) === 0) {
      return { value, bytesRead };
    }
    multiplier *= 128;
  }
  throw new Error('Malformed MQTT remaining length');
}

function encodeUtf8String(str: string): Uint8Array {
  const data = encoder.encode(str);
  const out = new Uint8Array(2 + data.length);
  out[0] = (data.length >> 8) & 0xff;
  out[1] = data.length & 0xff;
  out.set(data, 2);
  return out;
}

export function buildMqttConnectPacket(clientId: string, keepAliveSec = 30): Uint8Array {
  const protoName = encodeUtf8String('MQTT');
  const cidBytes = encodeUtf8String(clientId);
  // Variable header: protoName(6) + level(1) + flags(1) + keepAlive(2) = 10
  const remainingLen = protoName.length + 4 + cidBytes.length;
  const remBytes = encodeRemainingLength(remainingLen);
  const pkt = new Uint8Array(1 + remBytes.length + remainingLen);
  let pos = 0;
  pkt[pos++] = 0x10; // CONNECT
  for (const b of remBytes) pkt[pos++] = b;
  pkt.set(protoName, pos);
  pos += protoName.length;
  pkt[pos++] = 0x04; // MQTT 3.1.1
  pkt[pos++] = 0x02; // Clean session
  pkt[pos++] = (keepAliveSec >> 8) & 0xff;
  pkt[pos++] = keepAliveSec & 0xff;
  pkt.set(cidBytes, pos);
  return pkt;
}

export function buildMqttSubscribePacket(packetId: number, topic: string): Uint8Array {
  const topicBytes = encodeUtf8String(topic);
  const remainingLen = 2 + topicBytes.length + 1;
  const remBytes = encodeRemainingLength(remainingLen);
  const pkt = new Uint8Array(1 + remBytes.length + remainingLen);
  let pos = 0;
  pkt[pos++] = 0x82; // SUBSCRIBE (flags MUST be 0x02 per MQTT 3.1.1)
  for (const b of remBytes) pkt[pos++] = b;
  pkt[pos++] = (packetId >> 8) & 0xff;
  pkt[pos++] = packetId & 0xff;
  pkt.set(topicBytes, pos);
  pos += topicBytes.length;
  pkt[pos++] = 0x00; // QoS 0
  return pkt;
}

export function buildMqttPublishPacket(topic: string, payload: string): Uint8Array {
  const topicBytes = encodeUtf8String(topic);
  const payloadBytes = encoder.encode(payload);
  const remainingLen = topicBytes.length + payloadBytes.length;
  const remBytes = encodeRemainingLength(remainingLen);
  const pkt = new Uint8Array(1 + remBytes.length + remainingLen);
  let pos = 0;
  pkt[pos++] = 0x30; // PUBLISH QoS 0, retain=0
  for (const b of remBytes) pkt[pos++] = b;
  pkt.set(topicBytes, pos);
  pos += topicBytes.length;
  pkt.set(payloadBytes, pos);
  return pkt;
}

export type DecodedMqttPacket =
  | { type: 'CONNACK'; returnCode: number }
  | { type: 'SUBACK'; packetId: number }
  | { type: 'PUBLISH'; topic: string; payload: string }
  | { type: 'PINGRESP' }
  | { type: 'OTHER'; rawType: number };

export function extractMqttPackets(buffer: Uint8Array): {
  packets: DecodedMqttPacket[];
  rest: Uint8Array;
} {
  const packets: DecodedMqttPacket[] = [];
  let offset = 0;

  while (offset < buffer.length) {
    if (offset + 2 > buffer.length) break;
    const headerByte = buffer[offset];
    const packetType = (headerByte >> 4) & 0x0f;
    const rem = decodeRemainingLength(buffer, offset + 1);
    if (!rem) break;

    const totalLen = 1 + rem.bytesRead + rem.value;
    if (offset + totalLen > buffer.length) break;

    const bodyStart = offset + 1 + rem.bytesRead;
    const bodyEnd = offset + totalLen;

    if (packetType === 2 && rem.value >= 2) {
      packets.push({ type: 'CONNACK', returnCode: buffer[bodyStart + 1] });
    } else if (packetType === 9 && rem.value >= 2) {
      const packetId = (buffer[bodyStart] << 8) | buffer[bodyStart + 1];
      packets.push({ type: 'SUBACK', packetId });
    } else if (packetType === 3 && rem.value >= 2) {
      const qos = (headerByte >> 1) & 0x03;
      const topicLen = (buffer[bodyStart] << 8) | buffer[bodyStart + 1];
      let cursor = bodyStart + 2;
      if (cursor + topicLen <= bodyEnd) {
        const topic = decoder.decode(buffer.subarray(cursor, cursor + topicLen));
        cursor += topicLen;
        if (qos > 0) cursor += 2; // skip packet identifier for QoS 1/2
        const payload =
          cursor <= bodyEnd ? decoder.decode(buffer.subarray(cursor, bodyEnd)) : '';
        packets.push({ type: 'PUBLISH', topic, payload });
      }
    } else if (packetType === 13) {
      packets.push({ type: 'PINGRESP' });
    } else {
      packets.push({ type: 'OTHER', rawType: packetType });
    }

    offset += totalLen;
  }

  return {
    packets,
    rest: offset === 0 ? buffer : buffer.slice(offset),
  };
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function randomShortId(len = 10): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function resolveBrokerList(customBrokerUrl?: string): string[] {
  const custom = (customBrokerUrl || '').trim();
  const list: string[] = [];
  if (custom && (custom.startsWith('wss://') || custom.startsWith('ws://'))) {
    list.push(custom);
  }
  for (const b of DEFAULT_SIGNALING_BROKERS) {
    if (!list.includes(b)) list.push(b);
  }
  return list;
}

export class MqttSignalingClient {
  private ws: WebSocket | null = null;
  private rxBuf: Uint8Array = new Uint8Array(0);
  private connected = false;
  private disposed = false;
  private nextPacketId = 1;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private readonly subscriptions = new Set<string>();
  private readonly messageListeners = new Set<(topic: string, payload: string) => void>();
  private readonly closeListeners = new Set<() => void>();

  constructor(readonly brokerUrl: string) {}

  get isConnected(): boolean {
    return this.connected && this.ws?.readyState === WebSocket.OPEN;
  }

  onMessage(cb: (topic: string, payload: string) => void): () => void {
    this.messageListeners.add(cb);
    return () => this.messageListeners.delete(cb);
  }

  onClose(cb: () => void): () => void {
    this.closeListeners.add(cb);
    return () => this.closeListeners.delete(cb);
  }

  connect(timeoutMs = 5500): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('Disposed'));
    if (this.isConnected) return Promise.resolve();

    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };

      const timer = setTimeout(() => {
        this.closeSocketOnly();
        done(new Error(`连接信令节点超时: ${this.brokerUrl}`));
      }, timeoutMs);

      try {
        const ws = new WebSocket(this.brokerUrl, ['mqtt']);
        ws.binaryType = 'arraybuffer';
        this.ws = ws;
        this.rxBuf = new Uint8Array(0);

        ws.onopen = () => {
          if (this.ws !== ws || this.disposed) return;
          const clientId = `fjmj_${randomShortId(12)}`;
          ws.send(buildMqttConnectPacket(clientId, 30));
        };

        ws.onmessage = (ev) => {
          if (this.ws !== ws || this.disposed) return;
          const chunk =
            ev.data instanceof ArrayBuffer
              ? new Uint8Array(ev.data)
              : typeof ev.data === 'string'
                ? encoder.encode(ev.data)
                : null;
          if (!chunk) return;

          this.rxBuf = concatBytes(this.rxBuf, chunk);
          try {
            const { packets, rest } = extractMqttPackets(this.rxBuf);
            this.rxBuf = rest;
            for (const pkt of packets) {
              if (pkt.type === 'CONNACK') {
                if (pkt.returnCode === 0) {
                  this.connected = true;
                  this.startPing();
                  // 重新订阅已登记主题
                  for (const topic of this.subscriptions) {
                    this.sendSubscribeNow(topic);
                  }
                  done();
                } else {
                  done(new Error(`MQTT 拒绝连接 (code=${pkt.returnCode})`));
                }
              } else if (pkt.type === 'PUBLISH') {
                for (const cb of this.messageListeners) {
                  cb(pkt.topic, pkt.payload);
                }
              }
            }
          } catch (err) {
            this.closeSocketOnly();
            done(err instanceof Error ? err : new Error('MQTT 数据包解析失败'));
          }
        };

        ws.onerror = () => {
          if (!settled) {
            done(new Error(`无法连接信令节点: ${this.brokerUrl}`));
          }
        };

        ws.onclose = () => {
          const wasConnected = this.connected;
          this.connected = false;
          this.stopPing();
          if (this.ws === ws) this.ws = null;
          if (!settled) {
            done(new Error(`信令连接已关闭: ${this.brokerUrl}`));
          } else if (wasConnected && !this.disposed) {
            for (const cb of this.closeListeners) cb();
          }
        };
      } catch (err) {
        done(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  subscribe(topic: string): void {
    this.subscriptions.add(topic);
    if (this.isConnected) {
      this.sendSubscribeNow(topic);
    }
  }

  private sendSubscribeNow(topic: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const pid = this.nextPacketId;
    this.nextPacketId = (this.nextPacketId % 65534) + 1;
    this.ws.send(buildMqttSubscribePacket(pid, topic));
  }

  publish(topic: string, payload: string): boolean {
    if (!this.isConnected || !this.ws) return false;
    this.ws.send(buildMqttPublishPacket(topic, payload));
    return true;
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.isConnected && this.ws) {
        this.ws.send(new Uint8Array([0xc0, 0x00]));
      }
    }, 20_000);
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private closeSocketOnly(): void {
    this.connected = false;
    this.stopPing();
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.onopen = null;
      old.onmessage = null;
      old.onerror = null;
      old.onclose = null;
      try {
        old.close();
      } catch {
        // ignore
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.subscriptions.clear();
    if (this.isConnected && this.ws) {
      try {
        this.ws.send(new Uint8Array([0xe0, 0x00])); // DISCONNECT
      } catch {
        // ignore
      }
    }
    this.closeSocketOnly();
  }
}

export async function connectFirstAvailableBroker(
  customBrokerUrl?: string,
  timeoutPerBrokerMs = 4500,
): Promise<{ client: MqttSignalingClient; brokerIndex: number; brokerUrl: string }> {
  const brokers = resolveBrokerList(customBrokerUrl);
  let lastError: Error | null = null;
  for (let i = 0; i < brokers.length; i++) {
    const url = brokers[i];
    const client = new MqttSignalingClient(url);
    try {
      await client.connect(timeoutPerBrokerMs);
      return { client, brokerIndex: i, brokerUrl: url };
    } catch (err) {
      client.dispose();
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastError ?? new Error('所有信令节点均无法连接，请检查网络或使用微信离线口令直连');
}
