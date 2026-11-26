import type { ClientMessage, ServerMessage } from '@fengjing/protocol';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export interface GameTransport {
  onMessage(cb: (msg: ServerMessage) => void): () => void;
  onStatus(cb: (status: ConnectionStatus) => void): () => void;
  connect(): void;
  send(msg: ClientMessage): boolean;
  dispose(): void;
}

export function httpBaseToWsUrl(httpBase: string): string {
  const trimmed = httpBase.trim().replace(/\/+$/, '');
  if (!trimmed) {
    if (typeof window !== 'undefined' && window.location.protocol.startsWith('http')) {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${window.location.host}/ws`;
    }
    return 'ws://127.0.0.1:3002/ws';
  }
  if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) {
    return trimmed.endsWith('/ws') ? trimmed : `${trimmed}/ws`;
  }
  if (trimmed.startsWith('https://')) {
    return `wss://${trimmed.slice(8)}/ws`;
  }
  if (trimmed.startsWith('http://')) {
    return `ws://${trimmed.slice(7)}/ws`;
  }
  return `ws://${trimmed}/ws`;
}

export class WsGameTransport implements GameTransport {
  private ws: WebSocket | null = null;
  private status: ConnectionStatus = 'disconnected';
  private disposed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private readonly messageListeners = new Set<(msg: ServerMessage) => void>();
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>();

  constructor(private readonly wsUrl: string) {}

  onMessage(cb: (msg: ServerMessage) => void): () => void {
    this.messageListeners.add(cb);
    return () => this.messageListeners.delete(cb);
  }

  onStatus(cb: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => this.statusListeners.delete(cb);
  }

  private setStatus(status: ConnectionStatus): void {
    this.status = status;
    for (const cb of this.statusListeners) cb(status);
  }

  connect(): void {
    if (this.disposed) return;
    this.openSocket();
  }

  private openSocket(): void {
    if (this.disposed) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.setStatus('connecting');
    try {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.setStatus('connected');
        this.startPing();
      };

      ws.onmessage = (ev) => {
        if (this.ws !== ws) return;
        try {
          const parsed = JSON.parse(String(ev.data)) as ServerMessage;
          for (const cb of this.messageListeners) cb(parsed);
        } catch {
          // ignore malformed
        }
      };

      ws.onerror = () => {
        // handled by onclose
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.stopPing();
        this.setStatus('disconnected');
        if (!this.disposed) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.openSocket();
          }, 2000);
        }
      };
    } catch {
      this.setStatus('disconnected');
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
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
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.stopPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.onclose = null;
      old.close(1000, 'Disposed');
    }
    this.setStatus('disconnected');
  }
}
