import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ROUND_LIMIT_OPTIONS, type ServerMessage } from '@fengjing/protocol';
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

  it('多人联机防作弊：牌桌 >= 2 位真人时严禁任何人（含房主）开启明牌透视', () => {
    const host = new LocalHostController({
      botDelayMs: 0,
      discardTimeoutMs: 0,
      askingTimeoutMs: 0,
    });
    const p0 = createMockSocket();
    const p1 = createMockSocket();
    host.connectPeer('p0', p0.socket);
    host.connectPeer('p1', p1.socket);
    host.handleMessage('p0', {
      type: 'CREATE_ROOM',
      playerName: '房主甲',
      fillBots: false,
      autoStart: false,
    });
    const joined0 = p0.messages.find((m) => m.type === 'ROOM_JOINED');
    assert.ok(joined0 && joined0.type === 'ROOM_JOINED');

    host.handleMessage('p1', {
      type: 'JOIN_ROOM',
      roomId: joined0.roomId,
      playerName: '亲友乙',
    });
    host.handleMessage('p1', { type: 'SET_READY', ready: true });
    host.handleMessage('p0', { type: 'SET_SEAT_BOT', seat: 2, isBot: true });
    host.handleMessage('p0', { type: 'SET_SEAT_BOT', seat: 3, isBot: true });
    host.handleMessage('p0', { type: 'START_GAME' });

    // 房主尝试开启明牌透视必须被服务端拒绝
    host.handleMessage('p0', { type: 'TOGGLE_DEBUG_OPEN_HANDS', enabled: true });
    const errMsg = [...p0.messages].reverse().find((m) => m.type === 'ACTION_ERROR');
    assert.ok(errMsg && errMsg.type === 'ACTION_ERROR');
    assert.equal(errMsg.code, 'DEBUG_FORBIDDEN_MULTIPLAYER');

    host.dispose();
  });

  it('只有房主可在开局前调整局数，选项同步给同桌', () => {
    const host = new LocalHostController({ botDelayMs: 0, discardTimeoutMs: 0, askingTimeoutMs: 0 });
    try {
      const p0 = createMockSocket();
      const p1 = createMockSocket();
      host.connectPeer('p0', p0.socket);
      host.connectPeer('p1', p1.socket);
      host.handleMessage('p0', '{"type":"CREATE_ROOM","roundLimit":15}');
      assert.equal(p0.messages.findLast((m) => m.type === 'ACTION_ERROR')?.code, 'INVALID_ROUND_LIMIT');
      assert.equal(host.listRooms().length, 0);

      host.handleMessage('p0', { type: 'CREATE_ROOM', playerName: '房主甲' });
      const joined = p0.messages.find((m) => m.type === 'ROOM_JOINED');
      assert.ok(joined);
      host.handleMessage('p1', { type: 'JOIN_ROOM', roomId: joined.roomId, playerName: '牌友乙' });
      assert.equal(p1.messages.findLast((m) => m.type === 'ROOM_STATE')?.room.roundLimit, 'unlimited');
      assert.equal(p1.messages.findLast((m) => m.type === 'ROOM_STATE')?.room.scoreCap, 16);
      host.handleMessage('p1', { type: 'SET_ROUND_LIMIT', roundLimit: 40 });
      assert.equal(p1.messages.findLast((m) => m.type === 'ACTION_ERROR')?.code, 'HOST_ONLY');
      host.handleMessage('p0', '{"type":"SET_ROUND_LIMIT","roundLimit":15}');
      assert.equal(p0.messages.findLast((m) => m.type === 'ACTION_ERROR')?.code, 'INVALID_ROUND_LIMIT');
      host.handleMessage('p0', { type: 'SET_ROUND_LIMIT', roundLimit: 20 });
      assert.equal(p1.messages.findLast((m) => m.type === 'ROOM_STATE')?.room.roundLimit, 20);

      host.handleMessage('p1', { type: 'SET_READY', ready: true });
      host.handleMessage('p0', { type: 'SET_SEAT_BOT', seat: 2, isBot: true });
      host.handleMessage('p0', { type: 'SET_SEAT_BOT', seat: 3, isBot: true });
      host.handleMessage('p0', { type: 'START_GAME' });
      host.handleMessage('p0', { type: 'SET_ROUND_LIMIT', roundLimit: 'unlimited' });
      assert.equal(p0.messages.findLast((m) => m.type === 'ACTION_ERROR')?.code, 'ROOM_IN_GAME');
    } finally {
      host.dispose();
    }
  });

  it('房主设置的番数封顶同步给同桌，开局后锁定', () => {
    const host = new LocalHostController({ botDelayMs: 0, discardTimeoutMs: 0, askingTimeoutMs: 0 });
    try {
      const p0 = createMockSocket();
      const p1 = createMockSocket();
      host.connectPeer('p0', p0.socket);
      host.connectPeer('p1', p1.socket);
      host.handleMessage('p0', '{"type":"CREATE_ROOM","scoreCap":64}');
      assert.equal(p0.messages.findLast((m) => m.type === 'ACTION_ERROR')?.code, 'INVALID_SCORE_CAP');
      assert.equal(host.listRooms().length, 0);

      host.handleMessage('p0', { type: 'CREATE_ROOM', playerName: '房主甲', scoreCap: 32 });
      const joined = p0.messages.find((m) => m.type === 'ROOM_JOINED');
      assert.ok(joined);
      host.handleMessage('p1', { type: 'JOIN_ROOM', roomId: joined.roomId, playerName: '牌友乙' });
      assert.equal(p1.messages.findLast((m) => m.type === 'ROOM_STATE')?.room.scoreCap, 32);
      host.handleMessage('p1', { type: 'SET_SCORE_CAP', scoreCap: 'unlimited' });
      assert.equal(p1.messages.findLast((m) => m.type === 'ACTION_ERROR')?.code, 'HOST_ONLY');
      host.handleMessage('p0', '{"type":"SET_SCORE_CAP","scoreCap":"32"}');
      assert.equal(p0.messages.findLast((m) => m.type === 'ACTION_ERROR')?.code, 'INVALID_SCORE_CAP');
      host.handleMessage('p0', { type: 'SET_SCORE_CAP', scoreCap: 'unlimited' });
      assert.equal(p1.messages.findLast((m) => m.type === 'ROOM_STATE')?.room.scoreCap, 'unlimited');

      host.handleMessage('p1', { type: 'SET_READY', ready: true });
      host.handleMessage('p0', { type: 'SET_SEAT_BOT', seat: 2, isBot: true });
      host.handleMessage('p0', { type: 'SET_SEAT_BOT', seat: 3, isBot: true });
      host.handleMessage('p0', { type: 'START_GAME' });
      assert.equal(p1.messages.findLast((m) => m.type === 'GAME_STATE')?.view.scoreCap, 'unlimited');
      host.handleMessage('p0', { type: 'SET_SCORE_CAP', scoreCap: 16 });
      assert.equal(p0.messages.findLast((m) => m.type === 'ACTION_ERROR')?.code, 'ROOM_IN_GAME');
    } finally {
      host.dispose();
    }
  });

  for (const limit of ROUND_LIMIT_OPTIONS) {
    it(`局数设为 ${limit} 时正确结算、续局和重新连接`, () => {
      const recordedRounds: number[] = [];
      const host = new LocalHostController({
        botDelayMs: 0,
        discardTimeoutMs: 0,
        askingTimeoutMs: 0,
        onRoundRecorded: ({ settlement }) => recordedRounds.push(settlement.roundNumber),
      });
      try {
        const p0 = createMockSocket();
        host.connectPeer('p0', p0.socket);
        host.handleMessage('p0', {
          type: 'CREATE_ROOM', playerName: '房主甲', roundLimit: limit, fillBots: true, autoStart: true,
        });
        const joined = p0.messages.find((m) => m.type === 'ROOM_JOINED');
        assert.ok(joined);
        host.handleMessage('p0', { type: 'SET_AUTO_BOT', enabled: true });
        const rounds = limit === 'unlimited' ? 41 : limit;
        for (let round = 1; round <= rounds; round++) {
          if (round > 1) host.handleMessage('p0', { type: 'NEXT_ROUND' });
          const view = p0.messages.findLast((m) => m.type === 'GAME_STATE')?.view;
          assert.equal(view?.settlement?.roundNumber, round);
          p0.messages.length = 0;
        }
        assert.deepEqual(recordedRounds, Array.from({ length: rounds }, (_, index) => index + 1));

        if (limit !== 'unlimited') {
          host.handleMessage('p0', { type: 'NEXT_ROUND' });
          assert.equal(p0.messages.findLast((m) => m.type === 'ACTION_ERROR')?.code, 'ROUND_LIMIT_REACHED');
          assert.equal(recordedRounds.length, limit);
          assert.equal(host.listRooms()[0]?.status, 'FINISHED');

          host.disconnectPeer('p0');
          const reconnect = createMockSocket();
          host.connectPeer('reconnect', reconnect.socket);
          host.handleMessage('reconnect', { type: 'RECONNECT', roomId: joined.roomId, playerId: joined.playerId });
          assert.equal(reconnect.messages.findLast((m) => m.type === 'ROOM_STATE')?.room.roundLimit, limit);
          assert.equal(reconnect.messages.findLast((m) => m.type === 'GAME_STATE')?.view.settlement?.roundNumber, limit);
          host.handleMessage('reconnect', { type: 'NEXT_ROUND' });
          assert.equal(reconnect.messages.findLast((m) => m.type === 'ACTION_ERROR')?.code, 'ROUND_LIMIT_REACHED');
          host.handleMessage('reconnect', { type: 'LEAVE_ROOM' });
          assert.equal(host.listRooms().length, 0);
        }
      } finally {
        host.dispose();
      }
    });
  }

  it('人类坐庄开局打出首张牌后，下家机器人正常节奏接续，不会误触发 4.85s 开局缓冲卡顿', async () => {
    const host = new LocalHostController({
      botDelayMs: 120,
      botDelayJitterMs: 0,
      discardTimeoutMs: 0,
      askingTimeoutMs: 0,
    });
    const p0 = createMockSocket();
    host.connectPeer('local', p0.socket);
    host.handleMessage('local', {
      type: 'CREATE_ROOM',
      playerName: '人类庄家',
      fillBots: true,
      autoStart: true,
    });

    const initialGame = [...p0.messages].reverse().find((m) => m.type === 'GAME_STATE');
    assert.ok(initialGame && initialGame.type === 'GAME_STATE');
    assert.equal(initialGame.view.banker, 0);
    const firstTile = initialGame.view.seats[0].hand![initialGame.view.seats[0].hand!.length - 1];

    const countBefore = p0.messages.length;
    const t0 = Date.now();
    host.handleMessage('local', {
      type: 'GAME_ACTION',
      action: { type: 'DISCARD', tile: firstTile },
    });

    // 等待下家机器人完成首次动作（预期 ~450ms，若误触发开局 4850ms 缓冲则会超时失败）
    let botActedAt: number | null = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 40));
      const newer = p0.messages.slice(countBefore).filter((m) => m.type === 'GAME_STATE');
      const botMoved = newer.some((m) => {
        if (m.type !== 'GAME_STATE') return false;
        const events = m.view.recentEvents ?? (m.view.lastEvent ? [m.view.lastEvent] : []);
        return events.some(
          (ev) =>
            ev.seat !== 0 &&
            (ev.kind === 'discard' ||
              ev.kind === 'pong' ||
              ev.kind === 'ming_kong' ||
              ev.kind === 'an_kong' ||
              ev.kind === 'bu_kong' ||
              ev.kind === 'win'),
        );
      });
      if (botMoved) {
        botActedAt = Date.now() - t0;
        break;
      }
    }

    host.dispose();
    assert.ok(botActedAt !== null, '下家机器人应在 1.6s 内响应人类庄家首张出牌，而非卡死等待开局缓冲');
    assert.ok(botActedAt! < 1200, `下家机器人响应过慢 (${botActedAt}ms)，疑似误吃开局缓冲`);
  });

  it('联机决策倒计时三档可调（10/15/20s 与 5/7/10s），且真人局禁托管、支持任意人暂停与继续', () => {
    const host = new LocalHostController({
      botDelayMs: 0,
      discardTimeoutMs: 10_000,
      askingTimeoutMs: 5_000,
    });
    const p0 = createMockSocket();
    const p1 = createMockSocket();
    host.connectPeer('p0', p0.socket);
    host.connectPeer('p1', p1.socket);
    host.handleMessage('p0', { type: 'CREATE_ROOM', playerName: '房主甲', fillBots: false, autoStart: false });
    const joined0 = p0.messages.find((m) => m.type === 'ROOM_JOINED');
    assert.ok(joined0 && joined0.type === 'ROOM_JOINED');

    // 默认 10 秒出牌 + 5 秒事件决策
    const initRoom = [...p0.messages].reverse().find((m) => m.type === 'ROOM_STATE');
    assert.ok(initRoom && initRoom.type === 'ROOM_STATE');
    assert.equal(initRoom.room.discardTimeoutSec, 10);
    assert.equal(initRoom.room.askingTimeoutSec, 5);

    // 房主调整为 15 秒 / 7 秒
    host.handleMessage('p0', { type: 'SET_TURN_TIMERS', discardTimeoutSec: 15, askingTimeoutSec: 7 });
    const updatedRoom = [...p0.messages].reverse().find((m) => m.type === 'ROOM_STATE');
    assert.ok(updatedRoom && updatedRoom.type === 'ROOM_STATE');
    assert.equal(updatedRoom.room.discardTimeoutSec, 15);
    assert.equal(updatedRoom.room.askingTimeoutSec, 7);

    // 加入第 2 名真人并开局
    host.handleMessage('p1', { type: 'JOIN_ROOM', roomId: joined0.roomId, playerName: '牌友乙' });
    host.handleMessage('p1', { type: 'SET_READY', ready: true });
    host.handleMessage('p0', { type: 'SET_SEAT_BOT', seat: 2, isBot: true });
    host.handleMessage('p0', { type: 'SET_SEAT_BOT', seat: 3, isBot: true });
    host.handleMessage('p0', { type: 'START_GAME' });

    // 真人局严禁托管
    host.handleMessage('p0', { type: 'SET_AUTO_BOT', enabled: true });
    const errAuto = [...p0.messages].reverse().find((m) => m.type === 'ACTION_ERROR');
    assert.ok(errAuto && errAuto.type === 'ACTION_ERROR' && errAuto.code === 'AUTO_BOT_FORBIDDEN_MULTIPLAYER');

    // 玩家 0 暂停 -> 禁止出牌 -> 玩家 1 可恢复继续
    host.handleMessage('p0', { type: 'SET_PAUSED', paused: true });
    const pausedView = [...p1.messages].reverse().find((m) => m.type === 'GAME_STATE');
    assert.ok(pausedView && pausedView.type === 'GAME_STATE' && pausedView.view.pausedBy?.seat === 0);

    const tile0 = pausedView.view.seats[0].hand?.[0] ?? 0;
    host.handleMessage('p0', { type: 'GAME_ACTION', action: { type: 'DISCARD', tile: tile0 } });
    const errPaused = [...p0.messages].reverse().find((m) => m.type === 'ACTION_ERROR');
    assert.ok(errPaused && errPaused.type === 'ACTION_ERROR' && errPaused.code === 'GAME_PAUSED');

    // 另一位玩家 p1 点击继续对局
    host.handleMessage('p1', { type: 'SET_PAUSED', paused: false });
    const resumedView = [...p0.messages].reverse().find((m) => m.type === 'GAME_STATE');
    assert.ok(resumedView && resumedView.type === 'GAME_STATE' && resumedView.view.pausedBy === null);

    host.dispose();
  });
});
