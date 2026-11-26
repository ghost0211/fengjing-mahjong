import { createReadStream, existsSync, statSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { LocalHostController, type PeerSocketLike } from '@fengjing/game-core';
import { MahjongDatabase } from './db.js';
import { LanBeaconBroadcaster, getLanIpv4Addresses } from './lanBeacon.js';

export interface ServerOptions {
  port?: number;
  host?: string;
  hostName?: string;
  dbPath?: string;
  staticDir?: string;
  enableLanBeacon?: boolean;
  botDelayMs?: number;
  botDelayJitterMs?: number;
  discardTimeoutMs?: number;
  askingTimeoutMs?: number;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  setCorsHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export interface RunningMahjongServer {
  port: number;
  host: string;
  ips: string[];
  controller: LocalHostController;
  db: MahjongDatabase;
  close(): Promise<void>;
}

export async function startMahjongServer(
  options: ServerOptions = {},
): Promise<RunningMahjongServer> {
  const port = options.port ?? 3002;
  const host = options.host ?? '0.0.0.0';
  const hostName = options.hostName ?? '枫泾桌面房主';
  const dbPath = options.dbPath ?? resolve(process.cwd(), 'apps/server/data/fengjing.sqlite');
  const staticDir = options.staticDir ?? resolve(process.cwd(), 'apps/client/dist');

  const db = new MahjongDatabase(dbPath);
  let beacon: LanBeaconBroadcaster | null = null;

  const controller = new LocalHostController({
    botDelayMs: options.botDelayMs ?? 750,
    botDelayJitterMs: options.botDelayJitterMs,
    discardTimeoutMs: options.discardTimeoutMs ?? 25_000,
    askingTimeoutMs: options.askingTimeoutMs ?? 12_000,
    onRoomsChanged: (rooms) => {
      beacon?.updateRooms(rooms);
    },
    onRoundRecorded: (ev) => {
      db.recordRound(ev.roomId, ev.settlement, ev.names, ev.isBots);
    },
  });

  const serveStatic = (reqUrl: string, res: ServerResponse): boolean => {
    if (!existsSync(staticDir)) return false;
    const cleanPath = decodeURIComponent(reqUrl.split('?')[0] || '/');
    const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
    const resolved = normalize(join(staticDir, rel));
    if (!resolved.startsWith(normalize(staticDir))) {
      res.writeHead(403);
      res.end('Forbidden');
      return true;
    }

    let filePath = resolved;
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      // SPA fallback
      const fallback = join(staticDir, 'index.html');
      if (!existsSync(fallback)) return false;
      filePath = fallback;
    }

    const mime = MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream';
    setCorsHeaders(res);
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': filePath.endsWith('.html') ? 'no-cache' : 'public, max-age=3600',
    });
    createReadStream(filePath).pipe(res);
    return true;
  };

  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method === 'OPTIONS') {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    const url = req.url || '/';
    const pathOnly = url.split('?')[0];

    if (pathOnly === '/api/health') {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      sendJson(res, 200, {
        ok: true,
        app: 'fengjing-mahjong',
        port: actualPort,
        ips: getLanIpv4Addresses(),
        roomsCount: controller.listRooms().length,
      });
      return;
    }

    if (pathOnly === '/api/rooms') {
      sendJson(res, 200, { rooms: controller.listRooms() });
      return;
    }

    if (pathOnly === '/api/records') {
      sendJson(res, 200, { records: db.getRecentRecords(40) });
      return;
    }

    if (serveStatic(url, res)) return;

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found (请先执行 npm run build 构建前端页面)');
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 128 * 1024 });
  let peerSeq = 0;

  wss.on('connection', (ws: WebSocket) => {
    const peerId = `ws-${++peerSeq}`;
    const adapter: PeerSocketLike = {
      get readyState() {
        return ws.readyState;
      },
      send(data: string) {
        if (ws.readyState === ws.OPEN) {
          ws.send(data);
        }
      },
      close(code?: number, reason?: string) {
        ws.close(code, reason);
      },
    };

    controller.connectPeer(peerId, adapter);

    ws.on('message', (data) => {
      controller.handleMessage(peerId, data.toString('utf8'));
    });

    ws.on('close', () => {
      controller.disconnectPeer(peerId);
    });

    ws.on('error', () => {
      controller.disconnectPeer(peerId);
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;
  const ips = getLanIpv4Addresses();

  if (options.enableLanBeacon !== false) {
    beacon = new LanBeaconBroadcaster(boundPort, hostName);
    beacon.start();
  }

  return {
    port: boundPort,
    host,
    ips,
    controller,
    db,
    async close() {
      beacon?.stop();
      controller.dispose();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
      db.close();
    },
  };
}
