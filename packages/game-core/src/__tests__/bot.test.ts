import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BOT_ARCHETYPES,
  BOT_PERSONALITY_BUDGET,
  TileId,
  classifyBotPersonality,
  generateRandomBotPersonality,
  type Seat,
  type ServerMessage,
} from '@fengjing/protocol';
import {
  LocalHostController,
  applyGameAction,
  createRoundState,
  decideBotAction,
  decideBotActionWithReason,
  getPlayerView,
  type SeatSeedInfo,
} from '../index.js';

const {
  Man1, Man2, Man3, Man4, Man5, Man6, Man7, Man8, Man9,
  Pin1, Pin2, Pin3, Pin4, Pin5, Pin6, Pin7,
  Sou3, Sou4, Sou5, Sou6, Sou7, Sou8, Sou9,
  East, South, West, North, Red, Green, White,
} = TileId;

function makeBotSeats(): [SeatSeedInfo, SeatSeedInfo, SeatSeedInfo, SeatSeedInfo] {
  return [
    { playerId: 'b0', name: '阿东', gender: 'male', isBot: true, isOnline: true },
    { playerId: 'b1', name: '阿南', gender: 'female', isBot: true, isOnline: true },
    { playerId: 'b2', name: '阿西', gender: 'male', isBot: true, isOnline: true },
    { playerId: 'b3', name: '阿北', gender: 'female', isBot: true, isOnline: true },
  ];
}

describe('规则型离线麻将机器人测试', () => {
  it('绝不随意打百搭，但满手双百搭大吊车时允许打出 1 张百搭', () => {
    const st = createRoundState(makeBotSeats(), { seed: 100 });
    st.baida = Red;
    st.phase = 'PLAYING';
    st.turn = 0;
    st.players[0].hand = [Red, Red, Man1, Man2, Man3, Pin4, Pin5, Pin6, Sou7, Sou8, Sou9, East, South, West];
    st.players[0].melds = [];
    st.selfPrompt = null;

    const view = getPlayerView(st, 0, {
      roomId: '000001', botLevel: 'master', remainingMs: null, voteDissolve: null, debugOpenHands: false,
    });
    const act = decideBotAction(view, 'master');
    assert.equal(act?.type, 'DISCARD');
    if (act?.type === 'DISCARD') {
      assert.notEqual(act.tile, Red);
    }

    // 大吊车场景（4 副露 + 2 张百搭）：
    // (a) 刚碰出第 4 副露尚未摸牌时，禁止胡牌，必须打出 1 张百搭保持单百搭大吊车听牌
    st.players[0].melds = [
      { type: 'pong', tile: Man1, fromSeat: 1 },
      { type: 'pong', tile: Pin2, fromSeat: 2 },
      { type: 'pong', tile: Sou3, fromSeat: 3 },
      { type: 'pong', tile: East, fromSeat: 1 },
    ];
    st.players[0].hand = [Red, Red];
    st.players[0].lastDrawnTile = null;
    st.justPongedTile = East;
    st.selfPrompt = null;
    const viewAfterPong = getPlayerView(st, 0, {
      roomId: '000001', botLevel: 'master', remainingMs: null, voteDissolve: null, debugOpenHands: false,
    });
    assert.deepEqual(decideBotAction(viewAfterPong, 'master'), { type: 'DISCARD', tile: Red });

    // (b) 正常摸到第 2 张百搭时，可直接自摸大吊车胡牌
    st.players[0].lastDrawnTile = Red;
    st.justPongedTile = -1;
    st.selfPrompt = { canWin: true, kongOptions: [] };
    const viewWin = getPlayerView(st, 0, {
      roomId: '000001', botLevel: 'master', remainingMs: null, voteDissolve: null, debugOpenHands: false,
    });
    assert.equal(decideBotAction(viewWin, 'master')?.type, 'WIN');
  });

  it('听牌选择：优先打出能直接听牌且活张最多的牌', () => {
    const st = createRoundState(makeBotSeats(), { seed: 200 });
    st.baida = Red;
    st.phase = 'PLAYING';
    st.turn = 0;
    // 123M 456P 789S 23P 55S + North(孤张) -> 必须打 North 听 1P/4P
    st.players[0].hand = [Man1, Man2, Man3, Pin2, Pin3, Pin4, Pin5, Pin6, Sou5, Sou5, Sou7, Sou8, Sou9, North];
    st.players[0].melds = [];
    st.selfPrompt = null;

    const view = getPlayerView(st, 0, {
      roomId: '000001', botLevel: 'master', remainingMs: null, voteDissolve: null, debugOpenHands: false,
    });
    const hint = decideBotActionWithReason(view, 'master');
    assert.deepEqual(hint?.action, { type: 'DISCARD', tile: North });
    assert.ok(hint?.waitTiles && hint.waitTiles.includes(Pin1) && hint.waitTiles.includes(Pin4));
  });

  it('50 局全自动 4 机器人完整对局：零异常、零死锁、每局耗时极低', () => {
    const start = Date.now();
    let wins = 0;
    let draws = 0;
    let robKongs = 0;
    let totalActions = 0;

    for (let g = 1; g <= 50; g++) {
      const st = createRoundState(makeBotSeats(), { banker: ((g - 1) % 4) as Seat, seed: g * 9973 });
      let steps = 0;
      while (st.phase !== 'FINISHED') {
        steps++;
        assert.ok(steps < 400, `第 ${g} 局步数异常超过 400 步`);

        let actorSeat: Seat | null = null;
        if (st.phase === 'PLAYING') {
          actorSeat = st.turn;
        } else if (st.phase === 'ASKING' && st.pendingAsking) {
          for (const e of st.pendingAsking.entries.values()) {
            if (e.decision === 'pending') {
              actorSeat = e.seat;
              break;
            }
          }
        }
        assert.notEqual(actorSeat, null);
        const view = getPlayerView(st, actorSeat!, {
          roomId: 'sim', botLevel: 'master', remainingMs: null, voteDissolve: null, debugOpenHands: false,
        });
        const action = decideBotAction(view, 'master');
        assert.ok(action !== null);
        if (st.phase === 'PLAYING' && action!.type === 'WIN') {
          assert.notEqual(
            st.players[actorSeat!].lastDrawnTile,
            null,
            'PLAYING 阶段严禁在未摸牌（如刚碰牌）时胡牌',
          );
          assert.equal(st.justPongedTile, -1, '刚碰完牌同回合绝不能直接胡牌');
        }
        applyGameAction(st, actorSeat!, action!);
        totalActions++;
      }

      assert.ok(st.settlement !== null);
      if (st.settlement!.isDraw) draws++;
      else wins++;
      if (st.settlement!.isRobbingKong) robKongs++;
    }

    const elapsedMs = Date.now() - start;
    assert.ok(wins > 20, `50 局机器人自博弈和牌率应合理（当前 ${wins}/50，流局 ${draws}）`);
    assert.ok(elapsedMs < 15_000, `50 局总耗时过慢: ${elapsedMs}ms`);
    console.log(
      `[Bot 50局回归] 和牌=${wins}, 流局=${draws}, 抢杠=${robKongs}, 总动作=${totalActions}, 耗时=${elapsedMs}ms (均 ${(elapsedMs / totalActions).toFixed(2)}ms/步)`,
    );
  });

  it('大师机器人具备全番型做牌与胡牌能力（字一色 / 清一色 / 大吊车 / 天胡 / 地胡）', () => {
    const st = createRoundState(makeBotSeats(), { banker: 0, seed: 303 });
    st.baida = White;
    st.phase = 'PLAYING';
    st.turn = 0;

    // 1. 字一色底子（11 字牌 + 1 百搭 + 2 张杂数牌）：应坚决弃掉数牌追字一色 ×16 勒子
    st.players[0].hand = [East, East, South, South, West, West, North, Red, Red, Green, Green, White, Man3, Pin7];
    st.players[0].melds = [];
    st.selfPrompt = null;
    const ziAct = decideBotAction(
      getPlayerView(st, 0, { roomId: '1', botLevel: 'master', remainingMs: null, voteDissolve: null, debugOpenHands: false }),
      'master',
    );
    assert.equal(ziAct?.type, 'DISCARD');
    if (ziAct?.type === 'DISCARD') {
      assert.ok(ziAct.tile === Man3 || ziAct.tile === Pin7, '应优先舍去非字牌追字一色');
    }

    // 2. 清一色底子（11 万子 + 1 对杂筒）：对手打出杂筒时应拒碰保清一色 ×8/×16
    st.players[0].hand = [Man1, Man2, Man3, Man4, Man5, Man6, Man7, Man8, Man9, Man2, Man3, Pin5, Pin5];
    st.players[0].melds = [];
    st.phase = 'ASKING';
    st.pendingAsking = {
      reason: 'discard',
      tile: Pin5,
      fromSeat: 1,
      entries: new Map([[0, { seat: 0, actions: ['pong', 'pass'], decision: 'pending' }]]),
    };
    const qingPongAct = decideBotAction(
      getPlayerView(st, 0, { roomId: '1', botLevel: 'master', remainingMs: null, voteDissolve: null, debugOpenHands: false }),
      'master',
    );
    assert.deepEqual(qingPongAct, { type: 'PASS' });

    // 3. 大吊车机会（已有 3 副露 + 手持 1 对 + 2 张）：应果断碰第 4 组进大吊车 ×8
    st.players[0].melds = [
      { type: 'pong', tile: Man1, fromSeat: 1 },
      { type: 'pong', tile: Man4, fromSeat: 2 },
      { type: 'pong', tile: Pin2, fromSeat: 3 },
    ];
    st.players[0].hand = [Sou5, Sou5, Sou8, Sou9];
    st.pendingAsking = {
      reason: 'discard',
      tile: Sou5,
      fromSeat: 2,
      entries: new Map([[0, { seat: 0, actions: ['pong', 'pass'], decision: 'pending' }]]),
    };
    const daDiaoAct = decideBotAction(
      getPlayerView(st, 0, { roomId: '1', botLevel: 'master', remainingMs: null, voteDissolve: null, debugOpenHands: false }),
      'master',
    );
    assert.deepEqual(daDiaoAct, { type: 'PONG' });

    // 4. 天胡开局满张直接胡牌
    const stTian = createRoundState(makeBotSeats(), { banker: 0, seed: 404 });
    stTian.baida = White;
    stTian.players[0].hand = [Man1, Man2, Man3, Man4, Man5, Man6, Pin1, Pin2, Pin3, Sou7, Sou8, Sou9, East, East];
    stTian.players[0].lastDrawnTile = East;
    stTian.selfPrompt = { canWin: true, kongOptions: [] };
    const tianAct = decideBotAction(
      getPlayerView(stTian, 0, { roomId: '1', botLevel: 'master', remainingMs: null, voteDissolve: null, debugOpenHands: false }),
      'master',
    );
    assert.deepEqual(tianAct, { type: 'WIN' });
    applyGameAction(stTian, 0, tianAct!);
    assert.ok(stTian.settlement?.fanItems.some((f) => f.key === 'TianHu'));
  });

  it('机器人五维随机性格系统：250 点属性预算恒定、同桌性格迥异且真实分化打法', () => {
    // 1. 100 次随机性格生成：总点数恒为 250，单项严格落在 15..95
    for (let i = 0; i < 100; i++) {
      const p = generateRandomBotPersonality();
      const s = p.stats;
      const sum = s.ambition + s.aggression + s.caution + s.suitFocus + s.tempo;
      assert.equal(sum, BOT_PERSONALITY_BUDGET);
      for (const v of [s.ambition, s.aggression, s.caution, s.suitFocus, s.tempo]) {
        assert.ok(v >= 15 && v <= 95, `属性越界: ${v}`);
      }
    }

    // 2. 房间补齐 3 个机器人时，应自动分配 3 种互不相同的性格原型
    const msgs: ServerMessage[] = [];
    const host = new LocalHostController({ botDelayMs: 0, discardTimeoutMs: 0, askingTimeoutMs: 0 });
    host.connectPeer('p0', {
      readyState: 1,
      send(raw: string) { msgs.push(JSON.parse(raw) as ServerMessage); },
      close() {},
    });
    host.handleMessage('p0', { type: 'CREATE_ROOM', playerName: '人类房主', fillBots: true, autoStart: false });
    const roomMsg = [...msgs].reverse().find((m) => m.type === 'ROOM_STATE');
    assert.ok(roomMsg && roomMsg.type === 'ROOM_STATE');
    const botSeats = roomMsg.room.seats.filter((s) => s.isBot);
    assert.equal(botSeats.length, 3);
    const uniqueArchs = new Set(botSeats.map((s) => s.botPersonality?.archetype));
    assert.equal(uniqueArchs.size, 3, '同桌 3 位机器人应分配不同性格');
    host.dispose();

    // 3. 同一副早盘 1 分小屁胡手牌（含百搭但同时临近清一色）：狂赌大牌敢于过水冲清一色，闪电快胡直接胡牌
    const gambler = classifyBotPersonality({
      ambition: 92,
      aggression: 42,
      caution: 18,
      suitFocus: 80,
      tempo: 18,
    });
    const speedster = classifyBotPersonality({
      ambition: 25,
      aggression: 45,
      caution: 45,
      suitFocus: 40,
      tempo: 95,
    });

    const st = createRoundState(makeBotSeats(), { banker: 0, seed: 707 });
    st.baida = White;
    st.phase = 'PLAYING';
    st.turn = 0;
    st.players[0].discards = [East]; // 非首巡（非天胡）
    // 123M 456M 789M + 11M + White(百搭) + 2P 3P -> 当前可 1 分自摸，但弃 2P/3P 后 11 万+百搭立刻清一色听牌！
    st.players[0].hand = [
      Man1, Man2, Man3, Man4, Man5, Man6, Man7, Man8, Man9, Man1, Man1, White, Pin2, Pin3,
    ];
    st.players[0].lastDrawnTile = Pin3;
    st.players[0].melds = [];
    st.selfPrompt = { canWin: true, kongOptions: [] };

    const baseView = getPlayerView(st, 0, {
      roomId: '1', botLevel: 'master', remainingMs: null, voteDissolve: null, debugOpenHands: false,
    });
    const speedAct = decideBotAction(baseView, 'master', speedster);
    const gamblerAct = decideBotAction(baseView, 'master', gambler);
    assert.equal(speedAct?.type, 'WIN', '闪电快胡应立刻拿下自摸');
    assert.equal(gamblerAct?.type, 'DISCARD', '狂赌大牌早盘应放弃 1 分小胡直冲清一色');
  });

  it('随机性格生成严格保留目标原型（修复「鬼才变阵」被重新归类为「暴躁碰杠」导致同桌撞车）', () => {
    for (const target of BOT_ARCHETYPES) {
      const others = BOT_ARCHETYPES.filter((a) => a !== target);
      for (let i = 0; i < 200; i++) {
        const p = generateRandomBotPersonality({ excludeArchetypes: others });
        assert.equal(p.archetype, target);
      }
    }
  });

  it('补杠期望值决策：大牌听牌且相邻牌已现世（几乎不可能被抢）时补杠；廉价听牌且残局对手多听时放弃补杠', () => {
    const viewOf = (st: ReturnType<typeof createRoundState>) =>
      getPlayerView(st, 0, { roomId: '1', botLevel: 'master', remainingMs: null, voteDissolve: null, debugOpenHands: false });

    // 1. 低风险高收益：3 副露（含 5 万碰）+ 手牌 5万 22万 88万 → 补杠后双碰听 2万/8万（清一色碰碰胡无百搭 = 勒子，杠开仍勒子）
    //    4万、6万已全部现世，对手开局不久 → 5万几乎不可能被抢杠
    const safe = createRoundState(makeBotSeats(), { banker: 0, seed: 909 });
    safe.baida = Red;
    safe.phase = 'PLAYING';
    safe.turn = 0;
    safe.players[0].melds = [
      { type: 'pong', tile: Man5, fromSeat: 1 },
      { type: 'pong', tile: Man1, fromSeat: 2 },
      { type: 'pong', tile: Man9, fromSeat: 3 },
    ];
    safe.players[0].hand = [Man2, Man2, Man5, Man8, Man8];
    safe.players[0].discards = [East];
    safe.players[1].discards = [Man4, Man4, Man6];
    safe.players[2].discards = [Man4, Man6];
    safe.players[3].discards = [Man4, Man6];
    safe.selfPrompt = { canWin: false, kongOptions: [{ tile: Man5, kind: 'bu_kong' }] };
    assert.deepEqual(decideBotAction(viewOf(safe), 'master'), { type: 'BU_KONG', tile: Man5 });

    // 2. 高风险低收益：有百搭的 1 分听牌，5 万相邻牌全部未见，对手已打出 11 张且有人 2 副露 → 放弃补杠
    const risky = createRoundState(makeBotSeats(), { banker: 0, seed: 910 });
    risky.baida = Red;
    risky.phase = 'PLAYING';
    risky.turn = 0;
    risky.players[0].melds = [{ type: 'pong', tile: Man5, fromSeat: 1 }];
    risky.players[0].hand = [Man5, Pin1, Pin2, Pin3, Sou4, Sou5, Sou6, East, East, Pin7, Red];
    risky.players[0].discards = [North, South, West, Green, Pin4, Sou9, Sou8, Man9, Man1, Pin1, Sou3];
    const lateDiscards = [North, South, West, Green, Pin4, Sou9, Sou8, Man9, Man1, Pin6, Sou3];
    for (const s of [1, 2, 3] as const) risky.players[s].discards = [...lateDiscards];
    risky.players[2].melds = [
      { type: 'pong', tile: Pin5, fromSeat: 1 },
      { type: 'pong', tile: Sou7, fromSeat: 3 },
    ];
    risky.selfPrompt = { canWin: false, kongOptions: [{ tile: Man5, kind: 'bu_kong' }] };
    const riskyAct = decideBotAction(viewOf(risky), 'master');
    assert.notEqual(riskyAct?.type, 'BU_KONG');
    assert.equal(riskyAct?.type, 'DISCARD');
  });
});
