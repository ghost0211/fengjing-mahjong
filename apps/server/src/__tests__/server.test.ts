import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { decideBotAction } from '@fengjing/game-core';
import type { ServerMessage } from '@fengjing/protocol';
import { startMahjongServer } from '../server.js';

function openWs(url: string): Promise<{ ws: WebSocket; msgs: ServerMessage[]; waitFor: (pred: (m: ServerMessage) => boolean, timeoutMs?: number) => Promise<ServerMessage> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const msgs: ServerMessage[] = [];
    const waiters: Array<{ pred: (m: ServerMessage) => boolean; done: (m: ServerMessage) => void }> = [];

    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString('utf8')) as ServerMessage;
      msgs.push(m);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(m)) {
          const w = waiters.splice(i, 1)[0];
          w.done(m);
        }
      }
    });

    ws.once('open', () => {
      resolve({
        ws,
        msgs,
        waitFor(pred, timeoutMs = 4000) {
          const existing = msgs.find(pred);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('WS waitFor timeout')), timeoutMs);
            waiters.push({
              pred,
              done(m) {
                clearTimeout(timer);
                res(m);
              },
            });
          });
        },
      });
    });

    ws.once('error', reject);
  });
}

describe('枫泾麻将 Node 联机服务端端到端测试', () => {
  it('双真人 + 双规则机器人通过真实 WebSocket 完赛并写入 SQLite 战绩库', async () => {
    const srv = await startMahjongServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      enableLanBeacon: false,
      botDelayMs: 5,
      discardTimeoutMs: 0,
      askingTimeoutMs: 0,
    });

    try {
      const baseHttp = `http://127.0.0.1:${srv.port}`;
      const wsUrl = `ws://127.0.0.1:${srv.port}/ws`;

      const healthRes = await fetch(`${baseHttp}/api/health`);
      assert.equal(healthRes.status, 200);
      const health = (await healthRes.json()) as { ok: boolean; app: string };
      assert.equal(health.ok, true);
      assert.equal(health.app, 'fengjing-mahjong');

      const c1 = await openWs(wsUrl);
      const c2 = await openWs(wsUrl);

      // 玩家 1 建房
      c1.ws.send(JSON.stringify({ type: 'CREATE_ROOM', playerName: '房主甲', gender: 'male' }));
      const joined1 = await c1.waitFor((m) => m.type === 'ROOM_JOINED');
      assert.equal(joined1.type, 'ROOM_JOINED');
      const roomId = joined1.roomId;

      // 玩家 2 加入并准备
      c2.ws.send(JSON.stringify({ type: 'JOIN_ROOM', roomId, playerName: '牌友乙', gender: 'female' }));
      await c2.waitFor((m) => m.type === 'ROOM_JOINED');
      c2.ws.send(JSON.stringify({ type: 'SET_READY', ready: true }));

      // 房主补 2 个规则机器人并开局
      c1.ws.send(JSON.stringify({ type: 'SET_SEAT_BOT', seat: 2, isBot: true }));
      c1.ws.send(JSON.stringify({ type: 'SET_SEAT_BOT', seat: 3, isBot: true }));
      await new Promise((r) => setTimeout(r, 30));
      c1.ws.send(JSON.stringify({ type: 'START_GAME' }));

      await c1.waitFor((m) => m.type === 'GAME_STATE' && m.view.phase === 'PLAYING');

      // 1. 多人真人局禁止开启 AI 托管
      c1.ws.send(JSON.stringify({ type: 'SET_AUTO_BOT', enabled: true }));
      const errAuto = await c1.waitFor(
        (m) => m.type === 'ACTION_ERROR' && m.code === 'AUTO_BOT_FORBIDDEN_MULTIPLAYER',
      );
      assert.equal(errAuto.type, 'ACTION_ERROR');

      // 2. 验证真人暂停 & 另一名玩家可继续对局
      c1.ws.send(JSON.stringify({ type: 'SET_PAUSED', paused: true }));
      const pausedState = await c2.waitFor(
        (m) => m.type === 'GAME_STATE' && m.view.pausedBy?.seat === 0,
      );
      assert.equal(pausedState.type, 'GAME_STATE');
      c2.ws.send(JSON.stringify({ type: 'SET_PAUSED', paused: false }));
      await c1.waitFor((m) => m.type === 'GAME_STATE' && m.view.pausedBy === null && m.view.phase === 'PLAYING');

      // 3. 验证语音帧在真人玩家间实时中继
      c1.ws.send(JSON.stringify({ type: 'VOICE_FRAME', seq: 1, sampleRate: 16000, data: 'AAAA' }));
      const voiceRx = await c2.waitFor(
        (m) => m.type === 'VOICE_FRAME' && m.fromSeat === 0 && m.data === 'AAAA',
      );
      assert.equal(voiceRx.type, 'VOICE_FRAME');

      // 4. 模拟两名真人按状态陆续出牌完赛并验证落库
      const driveHuman = (client: typeof c1) => {
        const handler = (raw: WebSocket.RawData) => {
          const m = JSON.parse(raw.toString('utf8')) as ServerMessage;
          if (m.type !== 'GAME_STATE' || m.view.phase === 'FINISHED') return;
          const act = decideBotAction(m.view, 'standard');
          if (act) {
            client.ws.send(JSON.stringify({ type: 'GAME_ACTION', action: act }));
          }
        };
        client.ws.on('message', handler);
        // 触发当前回合
        const latest = [...client.msgs].reverse().find((m) => m.type === 'GAME_STATE');
        if (latest && latest.type === 'GAME_STATE' && latest.view.phase !== 'FINISHED') {
          const act = decideBotAction(latest.view, 'standard');
          if (act) client.ws.send(JSON.stringify({ type: 'GAME_ACTION', action: act }));
        }
      };
      driveHuman(c1);
      driveHuman(c2);

      const doneMsg = await c1.waitFor(
        (m) => m.type === 'GAME_STATE' && m.view.phase === 'FINISHED',
        8000,
      );
      assert.equal(doneMsg.type, 'GAME_STATE');
      assert.ok(doneMsg.view.settlement !== null);

      const recRes = await fetch(`${baseHttp}/api/records`);
      const recJson = (await recRes.json()) as { records: unknown[] };
      assert.equal(recJson.records.length, 1);

      c1.ws.close();
      c2.ws.close();
    } finally {
      await srv.close();
    }
  });
});
