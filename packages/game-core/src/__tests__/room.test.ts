import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ServerMessage } from '@fengjing/protocol';
import { LocalHostController, type PeerSocketLike } from '../index.js';

function createMockSocket() {
  const messages: ServerMessage[] = [];
  const socket: PeerSocketLike = {
    readyState: 1,
    send(raw: string) {
      messages.push(JSON.parse(raw) as ServerMessage);
    },
    close() {
      // noop
    },
  };
  return { socket, messages };
}

describe('LocalHostController & MahjongRoom 全流程测试', () => {
  it('创建单机房 + 3 机器人 + 自动开局 + 断线重连 + 下一局连庄', () => {
    const recorded: unknown[] = [];
    const host = new LocalHostController({
      botDelayMs: 0,
      discardTimeoutMs: 0,
      askingTimeoutMs: 0,
      onRoundRecorded: (ev) => recorded.push(ev),
    });

    const p0 = createMockSocket();
    host.connectPeer('local', p0.socket);
    host.handleMessage('local', {
      type: 'CREATE_ROOM',
      playerName: '枫泾测试员',
      fillBots: true,
      autoStart: true,
    });

    const joined = p0.messages.find((m) => m.type === 'ROOM_JOINED');
    assert.ok(joined && joined.type === 'ROOM_JOINED');
    const lastGameState = [...p0.messages].reverse().find((m) => m.type === 'GAME_STATE');
    assert.ok(lastGameState && lastGameState.type === 'GAME_STATE');
    assert.equal(lastGameState.view.seats[0].hand?.length, 14);
    assert.equal(lastGameState.view.seats[1].hand, null); // 严格隐藏他家手牌
    // 验证本桌 4 位玩家（1 真人 + 3 机器人）分配到 4 个互不相同的语音包
    const seatVoices = lastGameState.view.seats.map((s) => s.voiceId);
    assert.equal(new Set(seatVoices).size, 4, `四家语音应互不相同，实际: ${seatVoices.join(',')}`);

    // 开启托管让该局自动完赛
    host.handleMessage('local', { type: 'SET_AUTO_BOT', enabled: true });
    const finalMsg = [...p0.messages].reverse().find((m) => m.type === 'GAME_STATE');
    assert.ok(finalMsg && finalMsg.type === 'GAME_STATE');
    assert.equal(finalMsg.view.phase, 'FINISHED');
    assert.equal(recorded.length, 1);

    // 点击下一局立即开第二局
    host.handleMessage('local', { type: 'SET_AUTO_BOT', enabled: false });
    host.handleMessage('local', { type: 'NEXT_ROUND' });
    const round2 = [...p0.messages].reverse().find((m) => m.type === 'GAME_STATE');
    assert.ok(round2 && round2.type === 'GAME_STATE');
    assert.equal(round2.view.roundNumber, 2);

    // 模拟断线重连
    const p0Reconnect = createMockSocket();
    host.connectPeer('local-2', p0Reconnect.socket);
    host.handleMessage('local-2', {
      type: 'RECONNECT',
      roomId: joined.roomId,
      playerId: joined.playerId,
    });
    const reState = [...p0Reconnect.messages].reverse().find((m) => m.type === 'GAME_STATE');
    assert.ok(reState && reState.type === 'GAME_STATE');
    assert.equal(reState.view.roundNumber, 2);

    host.dispose();
  });
});
