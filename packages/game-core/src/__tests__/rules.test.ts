import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SCORE_CAP_OPTIONS, TileId, computeOpeningDiceInfo, type Meld, type Seat, type Tile } from '@fengjing/protocol';
import {
  RuleError,
  applyGameAction,
  applyTimeoutFallback,
  calculateScore,
  canMingKong,
  canPong,
  canWin,
  canWinRobKong,
  computeStandardShanten,
  createRoundState,
  decideBotAction,
  getAnKongTiles,
  getBuKongTiles,
  getLocalPlayHint,
  getPlayerView,
  getWaitingTiles,
  getWallRemaining,
  isAllPongs,
  type SeatSeedInfo,
} from '../index.js';

const {
  Man1, Man2, Man3, Man4, Man5, Man6, Man7, Man8, Man9,
  Pin1, Pin2, Pin3, Pin4, Pin5, Pin6, Pin7, Pin8, Pin9,
  Sou1, Sou2, Sou3, Sou4, Sou5, Sou6, Sou7, Sou8, Sou9,
  East, South, West, North, Red, Green, White,
} = TileId;

function makeSeats(): [SeatSeedInfo, SeatSeedInfo, SeatSeedInfo, SeatSeedInfo] {
  return [
    { playerId: 'p0', name: '东家', gender: 'male', isBot: false, isOnline: true },
    { playerId: 'p1', name: '南家', gender: 'female', isBot: false, isOnline: true },
    { playerId: 'p2', name: '西家', gender: 'male', isBot: false, isOnline: true },
    { playerId: 'p3', name: '北家', gender: 'female', isBot: false, isOnline: true },
  ];
}

describe('枫泾麻将规则引擎 — 漏洞回归与边界校验', () => {
  it('牌墙 136 张：翻 1 张百搭 + 发 52 张 + 庄家摸 1 张 = 余 82 张，且牌局只有 3 张百搭', () => {
    const state = createRoundState(makeSeats(), { seed: 42 });
    assert.equal(getWallRemaining(state), 82);
    assert.equal(state.players[0].hand.length, 14);
    assert.equal(state.players[1].hand.length, 13);
    assert.equal(state.baida, state.displayTile);

    // 统计全部 4 家手牌 + 剩余牌墙中百搭总数必为 3
    let baidaInPlay = 0;
    for (const p of state.players) {
      for (const t of p.hand) if (t === state.baida) baidaInPlay++;
    }
    for (let i = state.wallIndex; i < state.wall.length; i++) {
      if (state.wall[i] === state.baida) baidaInPlay++;
    }
    assert.equal(baidaInPlay, 3);
  });

  it('修复旧漏洞 #1：手牌含 4 张同牌（c===4）时胡牌与碰碰胡均能正确判定', () => {
    // 1M 1M + 234M + 567P + East*4 + 2 Baida (Red) -> East*3 + (East+2Red)
    const hand1 = [Man1, Man1, Man2, Man3, Man4, Pin5, Pin6, Pin7, East, East, East, East, Red, Red];
    assert.equal(canWin(hand1, [], Red), true);

    // 4 张同牌拆刻子+顺子（0 百搭）：1M 1M 1M 1M 2M 3M + 456P + 789S + South South
    const hand2 = [Man1, Man1, Man1, Man1, Man2, Man3, Pin4, Pin5, Pin6, Sou7, Sou8, Sou9, South, South];
    assert.equal(canWin(hand2, [], Red), true);

    // 碰碰胡含 4 张同牌 + 2 百搭：East*4 + South*3 + West*3 + North*2 + 2 Baida(Red)
    const hand3 = [East, East, East, East, South, South, South, West, West, West, North, North, Red, Red];
    assert.equal(isAllPongs(hand3, [], Red), true);
  });

  it('修复旧漏洞 #2：百搭向左补顺子（8M 9M + 百搭）与听牌检测', () => {
    const hand = [Man8, Man9, Red, Pin1, Pin2, Pin3, Sou4, Sou5, Sou6, East, East, East, South, South];
    assert.equal(canWin(hand, [], Red), true);

    // 13 张听牌：8M 9M + 百搭(构成789M) + 3面子 + 单张南风 -> 听南风/百搭等
    const hand13 = [Man8, Man9, Red, Pin1, Pin2, Pin3, Sou4, Sou5, Sou6, East, East, East, South];
    const waits = getWaitingTiles(hand13, [], Red);
    assert.ok(waits.some((w) => w.tile === South));
    assert.ok(waits.some((w) => w.tile === Man7));
    assert.equal(computeStandardShanten(hand13, 0, Red), 0);
  });

  it('大吊车本身 ×2 且因禁吃必然同时构成碰碰胡 ×4，有百搭 1×4×2=8、无百搭 16 勒子', () => {
    const melds: Meld[] = [
      { type: 'pong', tile: Man1, fromSeat: 1 },
      { type: 'pong', tile: Pin2, fromSeat: 2 },
      { type: 'pong', tile: Sou3, fromSeat: 3 },
      { type: 'an_kong', tile: East, fromSeat: null },
    ];

    // 大吊车 + 1 百搭 = 碰碰胡(×4) × 大吊车(×2) = 8 分
    const withBaida = calculateScore([South, Red], melds, Red, {
      isZimo: true, isKongBloom: false, isRobbingKong: false, isTianHu: false, isDiHu: false, winningTile: South,
    });
    assert.equal(withBaida.totalMultiplier, 8);
    assert.equal(withBaida.isLezi, false);
    assert.ok(withBaida.fanItems.some((f) => f.key === 'PengPengHu' && f.multiplier === 4));
    assert.ok(withBaida.fanItems.some((f) => f.key === 'DanDiao' && f.multiplier === 2));

    // 大吊车 + 无百搭 = 碰碰胡(×4) × 大吊车(×2) × 无百搭(×2) = 16 勒子
    const noBaida = calculateScore([South, South], melds, Red, {
      isZimo: true, isKongBloom: false, isRobbingKong: false, isTianHu: false, isDiHu: false, winningTile: South,
    });
    assert.equal(noBaida.totalMultiplier, 16);
    assert.equal(noBaida.isLezi, true);
    assert.ok(noBaida.fanItems.some((f) => f.key === 'PengPengHu' && f.multiplier === 4));
    assert.ok(noBaida.fanItems.some((f) => f.key === 'DanDiao' && f.multiplier === 2));
    assert.ok(noBaida.fanItems.some((f) => f.key === 'NoBaida' && f.multiplier === 2));

    // 普通碰碰胡（非大吊车）：有百搭 4 分，无百搭 8 分
    const pongWithBaida = calculateScore(
      [Man1, Man1, Man1, Pin2, Pin2, Pin2, Sou3, Sou3, Sou3, East, East, South, South, Red],
      [],
      Red,
      { isZimo: true, isKongBloom: false, isRobbingKong: false, isTianHu: false, isDiHu: false, winningTile: East },
    );
    assert.equal(pongWithBaida.totalMultiplier, 4);
    assert.ok(pongWithBaida.fanItems.some((f) => f.key === 'PengPengHu' && f.multiplier === 4));
    assert.ok(!pongWithBaida.fanItems.some((f) => f.key === 'DanDiao'));

    const pongNoBaida = calculateScore(
      [Man1, Man1, Man1, Pin2, Pin2, Pin2, Sou3, Sou3, Sou3, East, East, East, South, South],
      [],
      Red,
      { isZimo: true, isKongBloom: false, isRobbingKong: false, isTianHu: false, isDiHu: false, winningTile: South },
    );
    assert.equal(pongNoBaida.totalMultiplier, 8);

    // 对比清一色：有百搭 8 分，无百搭 16 勒子
    const qingWithBaida = calculateScore(
      [Man1, Man2, Man3, Man4, Man5, Man6, Man7, Man8, Man9, Man2, Man2, Man5, Man5, Red],
      [],
      Red,
      { isZimo: true, isKongBloom: false, isRobbingKong: false, isTianHu: false, isDiHu: false, winningTile: Man5 },
    );
    assert.equal(qingWithBaida.totalMultiplier, 8);

    const qingNoBaida = calculateScore(
      [Man1, Man2, Man3, Man4, Man5, Man6, Man7, Man8, Man9, Man2, Man2, Man2, Man5, Man5],
      [],
      Red,
      { isZimo: true, isKongBloom: false, isRobbingKong: false, isTianHu: false, isDiHu: false, winningTile: Man5 },
    );
    assert.equal(qingNoBaida.totalMultiplier, 16);
    assert.equal(qingNoBaida.isLezi, true);
  });

  it('字一色无需面子结构，有百搭时基础倍率为 16', () => {
    const hand = [East, East, South, West, West, North, Green, White, Red, East, South, North, Green, White];
    assert.equal(canWin(hand, [], Red), true);
    const res = calculateScore(hand, [], Red, {
      isZimo: true, isKongBloom: false, isRobbingKong: false, isTianHu: false, isDiHu: false, winningTile: White,
    });
    assert.equal(res.totalMultiplier, 16);
    assert.equal(res.isLezi, true);
    assert.deepEqual(res.fanItems.map((fan) => fan.key), ['ZiYiSe']);
    assert.equal(calculateScore(hand, [], Red, {
      isZimo: true, isKongBloom: false, isRobbingKong: false, isTianHu: false, isDiHu: false, winningTile: White,
    }, 32).isLezi, false);
  });

  it('全风向叠加无百搭、碰碰胡或杠开后按房间档位结算，听牌采用同一上限', () => {
    const context = {
      isZimo: true, isKongBloom: false, isRobbingKong: false, isTianHu: false, isDiHu: false, winningTile: White,
    };
    const hardHonors = [East, East, South, West, West, North, Green, White, West, East, South, North, Green, White];
    const hardScore = calculateScore(hardHonors, [], Red, context, 'unlimited');
    assert.equal(hardScore.totalMultiplier, 32);
    assert.deepEqual(hardScore.fanItems.map((fan) => fan.key), ['ZiYiSe', 'NoBaida']);

    const hand = [East, East, East, South, South, South, West, West, West, White, Man1];
    const melds: Meld[] = [{ type: 'an_kong', tile: North, fromSeat: null }];
    for (const scoreCap of SCORE_CAP_OPTIONS) {
      const score = calculateScore(hand, melds, Man1, { ...context, isKongBloom: true }, scoreCap);
      assert.deepEqual(score.fanItems.map((fan) => fan.key), ['ZiYiSe', 'PengPengHu', 'KongBloom']);
      assert.equal(score.rawMultiplier, 128);
      assert.equal(score.totalMultiplier, scoreCap === 'unlimited' ? 128 : scoreCap);
      assert.equal(score.isLezi, scoreCap !== 'unlimited');

      const wait = getWaitingTiles(hand.slice(0, -2).concat(Man1), melds, Man1, scoreCap)
        .find((item) => item.tile === White);
      assert.equal(wait?.totalMultiplier, scoreCap === 'unlimited' ? 64 : scoreCap);
    }
  });

  it('百搭禁碰、禁明杠、禁暗杠、禁补杠，但允许玩家主动打出', () => {
    assert.equal(canPong([Red, Red, Man1], Red, Red), false);
    assert.equal(canMingKong([Red, Red, Red, Man1], Red, Red), false);
    assert.deepEqual(getAnKongTiles([Red, Red, Red, Red, Man1], Red), []);
    assert.deepEqual(
      getBuKongTiles([Red, Man1], [{ type: 'pong', tile: Red, fromSeat: 1 }], Red),
      [],
    );

    // 模拟大吊车手握 2 张百搭，主动打出 1 张百搭，其他玩家即使手里有百搭也不触发碰杠
    const customWall: Tile[] = [
      Red, // displayTile = baida = Red
      // Seat 0..3 hands (52 tiles) + remaining wall
      ...Array(13).fill(Man1),
      Red, Red, ...Array(11).fill(Pin1),
      ...Array(13).fill(Sou1),
      ...Array(13).fill(East),
      Red, // Seat 0 initial 14th tile (Red)
      Pin2, Pin3, Pin4, Pin5,
    ];
    const state = createRoundState(makeSeats(), { customWall });
    applyGameAction(state, 0, { type: 'DISCARD', tile: Red });
    // 不应进入 ASKING（即使 Seat 1 手里有 2 张 Red），直接轮到 Seat 1 摸牌
    assert.equal(state.phase, 'PLAYING');
    assert.equal(state.turn, 1);
  });

  it('天胡、地胡各为 64 倍，叠加无百搭后按房间上限付分，且胡牌者下局坐庄', () => {
    // 天胡：庄家起手 14 张直接胡
    const bankerHand = [Man1, Man2, Man3, Pin4, Pin5, Pin6, Sou7, Sou8, Sou9, East, East, East, South];
    const customWall: Tile[] = [
      Red, // baida
      ...bankerHand, // seat 0 (13)
      ...Array(13).fill(Man9), // seat 1
      ...Array(13).fill(Pin9), // seat 2
      ...Array(13).fill(Sou9), // seat 3
      South, // banker's 14th tile -> completes South pair -> TianHu!
      White, White, White,
    ];
    // 地胡：庄家打 1 张废牌，闲家 1 首次摸牌直接自摸 -> DiHu + 闲家 1 下局坐庄
    const s1Hand = [Man1, Man2, Man3, Pin4, Pin5, Pin6, Sou7, Sou8, Sou9, East, East, East, West];
    const wallDiHu: Tile[] = [
      Red,
      Man4, Man6, Man8, Pin1, Pin3, Pin7, Pin9, Sou1, Sou3, Sou5, North, Green, White, // seat 0 non-winning
      ...s1Hand, // seat 1 (13)
      ...Array(13).fill(Pin8),
      ...Array(13).fill(Sou8),
      Man9, // seat 0 14th tile
      West, // seat 1 1st draw -> completes West pair -> DiHu!
      Man5, Man5,
    ];
    for (const scoreCap of SCORE_CAP_OPTIONS) {
      const expected = scoreCap === 'unlimited' ? 128 : scoreCap;
      const tianHu = createRoundState(makeSeats(), { banker: 0, customWall, scoreCap });
      assert.equal(tianHu.selfPrompt?.canWin, true);
      applyGameAction(tianHu, 0, { type: 'WIN' });
      assert.equal(tianHu.phase, 'FINISHED');
      assert.equal(tianHu.settlement?.fanItems.find((fan) => fan.key === 'TianHu')?.multiplier, 64);
      assert.equal(tianHu.settlement?.rawMultiplier, 128);
      assert.equal(tianHu.settlement?.totalMultiplier, expected);
      assert.deepEqual(tianHu.settlement?.scoreDeltas, [3 * expected, -expected, -expected, -expected]);
      assert.equal(tianHu.settlement?.nextBankerSeat, 0);

      const diHu = createRoundState(makeSeats(), { banker: 0, customWall: wallDiHu, scoreCap });
      applyGameAction(diHu, 0, { type: 'DISCARD', tile: Man9 });
      assert.equal(diHu.turn, 1);
      assert.equal(diHu.selfPrompt?.canWin, true);
      applyGameAction(diHu, 1, { type: 'WIN' });
      assert.equal(diHu.settlement?.fanItems.find((fan) => fan.key === 'DiHu')?.multiplier, 64);
      assert.equal(diHu.settlement?.rawMultiplier, 128);
      assert.equal(diHu.settlement?.totalMultiplier, expected);
      assert.deepEqual(diHu.settlement?.scoreDeltas, [-expected, 3 * expected, -expected, -expected]);
      assert.equal(diHu.settlement?.nextBankerSeat, 1);
    }
  });

  it('修复旧漏洞 #5：抢杠胡补齐 14 张算分、包三家、多人顺位优先、上局庄家继续连庄', () => {
    // 校验抢杠百搭禁代规则：听 5M 的手牌用 4M 6M 可抢 5M，但单张 5M 不会存在；若只有 4M + Baida 抢 5M，
    // Baida 可代 6M（不是被抢的 5M），因此合法；而想用 Baida 当作第二张 5M 做将则非法！
    const robHandInvalid = [Man1, Man2, Man3, Pin4, Pin5, Pin6, Sou7, Sou8, Sou9, East, East, East, Red];
    // 只有 1 张百搭，抢 5M 时若把 Red 当 5M 配对非法！
    assert.equal(canWinRobKong(robHandInvalid, [], Red, Man5), false);
    // 而 4M 6M + 3面子 + 对子 抢 5M 合法
    const robHandValid = [Man4, Man6, Pin1, Pin2, Pin3, Sou4, Sou5, Sou6, East, East, East, South, South];
    assert.equal(canWinRobKong(robHandValid, [], Red, Man5), true);

    // 百搭可顶替 1 张相邻牌抢杠，但不能 2 张百搭同时顶替两张相邻牌（3 副露 + 4 张手牌，抢 7筒）
    const threeMelds = [
      { type: 'pong' as const, tile: Sou1, fromSeat: 1 as Seat },
      { type: 'pong' as const, tile: Sou5, fromSeat: 2 as Seat },
      { type: 'pong' as const, tile: East, fromSeat: 3 as Seat },
    ];
    assert.equal(canWinRobKong([Man1, Man1, Pin5, Red], threeMelds, Red, Pin7), true, '5筒+百搭(6筒)+7筒 合法');
    assert.equal(canWinRobKong([Man1, Man1, Pin9, Red], threeMelds, Red, Pin7), true, '7筒+百搭(8筒)+9筒 合法');
    assert.equal(canWinRobKong([Man1, Man1, Pin8, Red], threeMelds, Red, Pin7), true, '7筒+8筒+百搭 合法');
    assert.equal(canWinRobKong([Man1, Man1, Red, Red], threeMelds, Red, Pin7), false, '两张百搭顶替两张相邻牌 非法');
    assert.equal(canWinRobKong([Man1, Red, Red, Red], threeMelds, Red, Pin7), false, '百搭做将 + 两百搭配被抢牌 非法');
    // 同样的手牌自摸 7筒（非抢杠）不受此限制
    assert.equal(canWin([Man1, Man1, Red, Red, Pin7], threeMelds, Red), true);

    // 完整多人抢杠优先顺位 + 连庄 + 包三家测试
    const st = createRoundState(makeSeats(), { banker: 0, seed: 7 });
    // 构造现场：轮到 Seat 1 补杠 Man5，Seat 2 和 Seat 3 均可抢杠
    st.baida = Red;
    st.banker = 0;
    st.turn = 1;
    st.phase = 'PLAYING';
    st.lastActionWasKong = true; // 模拟刚杠完又补杠：抢杠赢家不应误带 KongBloom
    st.players[1].hand = [Man5, Pin1, Pin2, Pin3, Sou1, Sou2, Sou3, East, East, West, West];
    st.players[1].melds = [{ type: 'pong', tile: Man5, fromSeat: 0 }];
    st.players[2].hand = [...robHandValid];
    st.players[2].melds = [];
    st.players[3].hand = [...robHandValid];
    st.players[3].melds = [];

    applyGameAction(st, 1, { type: 'BU_KONG', tile: Man5 });
    assert.equal(st.phase, 'ASKING');
    assert.equal(st.pendingAsking?.reason, 'rob_kong');

    // 未授权的座位（如 Seat 0）发动作必须报错
    assert.throws(() => applyGameAction(st, 0, { type: 'WIN' }), RuleError);

    // 下家 Seat 3（顺位低于 Seat 2）先点 WIN -> 应等待更高顺位 Seat 2 表态！
    applyGameAction(st, 3, { type: 'WIN' });
    assert.equal(st.phase, 'ASKING');

    // Seat 2 点 PASS -> 立即由 Seat 3 抢杠胡结算！
    applyGameAction(st, 2, { type: 'PASS' });
    assert.equal(st.phase, 'FINISHED');
    assert.equal(st.settlement?.winnerSeat, 3);
    assert.equal(st.settlement?.loserSeat, 1);
    assert.equal(st.settlement?.isRobbingKong, true);
    assert.equal(st.settlement?.allHands[3].length, 14); // 已补入被抢的 Man5
    assert.equal(st.settlement?.allHands[1].length, 10); // 被抢的 Man5 已从座 1 移除，保证全局 136 张牌守恒
    assert.ok(!st.settlement?.fanItems.some((f) => f.key === 'KongBloom')); // 无杠开污染
    assert.deepEqual(st.settlement?.scoreDeltas, [0, -48, 0, 48]); // 包三家
    assert.equal(st.settlement?.nextBankerSeat, 0); // 抢杠胡 -> 原庄家 0 继续连庄！
  });

  it('修复旧漏洞 #6：多人待响应超时全部自动 PASS，且出牌超时绝不误打百搭', () => {
    const st = createRoundState(makeSeats(), { banker: 0, seed: 11 });
    st.baida = Red;
    st.turn = 0;
    st.phase = 'PLAYING';
    st.players[0].hand = [Red, Red, Man1, Man2, Man3, Pin4, Pin5, Pin6, Sou7, Sou8, Sou9, East, South, West];
    st.players[0].lastDrawnTile = Red; // 刚摸到百搭，但超时不能自动打出百搭！

    applyTimeoutFallback(st);
    assert.notEqual(st.lastDiscard?.tile, Red);

    // 多人抢杠同时超时：一次性全部过掉并完成补杠
    const robHandValid = [Man4, Man6, Pin1, Pin2, Pin3, Sou4, Sou5, Sou6, East, East, East, South, South];
    st.phase = 'PLAYING';
    st.turn = 1;
    st.players[1].hand = [Man5, Pin1, Pin2, Pin3, Sou1, Sou2, Sou3, East, East, West, West];
    st.players[1].melds = [{ type: 'pong', tile: Man5, fromSeat: 0 }];
    st.players[2].hand = [...robHandValid];
    st.players[2].melds = [];
    st.players[3].hand = [...robHandValid];
    st.players[3].melds = [];
    applyGameAction(st, 1, { type: 'BU_KONG', tile: Man5 });
    assert.equal(st.phase, 'ASKING');

    applyTimeoutFallback(st);
    assert.equal(st.phase, 'PLAYING');
    assert.equal(st.turn, 1);
    assert.equal(st.players[1].melds[0].type, 'bu_kong');
  });

  it('流局时四家 0 分且上局庄家继续连庄', () => {
    const st = createRoundState(makeSeats(), { banker: 2, seed: 99 });
    // 将牌墙推进至只剩 0 张后由当前玩家打一张非碰牌触发流局
    st.wallIndex = st.wall.length;
    const cur = st.turn;
    const discardTile = st.players[cur].hand.find((t) => t !== st.baida) ?? st.players[cur].hand[0];
    // 清空其他玩家手牌避免触发碰
    for (let i = 0; i < 4; i++) {
      if (i !== cur) st.players[i].hand = [Man1, Man2, Man3, Pin4, Pin5, Pin6, Sou7, Sou8, Sou9, East, South, West, North];
    }
    applyGameAction(st, cur, { type: 'DISCARD', tile: discardTile });
    assert.equal(st.phase, 'FINISHED');
    assert.equal(st.settlement?.isDraw, true);
    assert.deepEqual(st.settlement?.scoreDeltas, [0, 0, 0, 0]);
    assert.equal(st.settlement?.nextBankerSeat, 2); // 原庄家 2 连庄
  });

  it('普通出牌与暗杠紧随摸牌时 recentEvents 保留完整流水且对外脱敏摸牌/暗杠牌面', () => {
    const st = createRoundState(makeSeats(), { banker: 0, seed: 77 });
    st.baida = White;
    st.turn = 0;
    st.phase = 'PLAYING';
    st.players[0].hand = [Man1, Man2, Man3, Man4, Man5, Man6, Pin1, Pin2, Pin3, Sou1, Sou2, Sou3, East, South];
    // 确保其余三家无碰/杠中断，使出牌后立刻流转下家摸牌
    for (const s of [1, 2, 3] as Seat[]) {
      st.players[s].hand = [Man7, Man8, Man9, Pin4, Pin5, Pin6, Pin7, Pin8, Pin9, Sou4, Sou5, Sou6, West];
    }

    applyGameAction(st, 0, { type: 'DISCARD', tile: South });
    const view0 = getPlayerView(st, 0, {
      roomId: '100001',
      botLevel: 'standard',
      remainingMs: null,
      voteDissolve: null,
      debugOpenHands: false,
    });
    const view1 = getPlayerView(st, 1, {
      roomId: '100001',
      botLevel: 'standard',
      remainingMs: null,
      voteDissolve: null,
      debugOpenHands: false,
    });

    const tail0 = (view0.recentEvents ?? []).slice(-2);
    assert.equal(tail0.length, 2);
    assert.equal(tail0[0].kind, 'discard');
    assert.equal(tail0[0].seat, 0);
    assert.equal(tail0[0].tile, South); // 出牌事件保留完整牌面，确保音效/语音必响
    assert.equal(tail0[1].kind, 'draw');
    assert.equal(tail0[1].seat, 1);
    assert.equal(tail0[1].tile, undefined); // 对座 0 隐藏座 1 摸到的暗牌

    const tail1 = (view1.recentEvents ?? []).slice(-2);
    assert.equal(tail1[1].kind, 'draw');
    assert.notEqual(tail1[1].tile, undefined); // 座 1 自己可以看到摸到的牌
  });

  it('开局掷双骰开门与翻百搭规则全覆盖（点数 2..12 全部准确对应）', () => {
    const banker: Seat = 1; // 庄家=1，下家=2，对家=3，上家=0
    const expectMap: Record<number, Seat> = {
      2: 2, 6: 2, 10: 2,   // 非4但2的倍数 -> 下家
      3: 3, 7: 3, 11: 3,   // 3/7/11 -> 对家
      4: 0, 8: 0, 12: 0,   // 4的倍数 -> 庄家上家
      5: 1, 9: 1,          // 5/9 -> 庄家自己
    };
    for (let d1 = 1; d1 <= 6; d1++) {
      for (let d2 = 1; d2 <= 6; d2++) {
        const info = computeOpeningDiceInfo(banker, d1, d2);
        assert.equal(info.sum, d1 + d2);
        assert.equal(info.openWallSeat, expectMap[d1 + d2]);
        assert.equal(info.startStackFromLeft, Math.min(d1, d2) + 1);
        assert.equal(info.baidaWallSeat, ((info.openWallSeat + 3) % 4) as Seat);
        assert.equal(info.baidaStackFromRight, Math.max(d1, d2));
      }
    }
    const st = createRoundState(makeSeats(), { banker: 2, seed: 125 });
    assert.deepEqual(st.openingDice, {
      dice: [2, 3],
      sum: 5,
      openWallSeat: 2,
      startStackFromLeft: 3,
      baidaWallSeat: 1,
      baidaStackFromRight: 3,
    });
  });

  it('严禁碰牌后不打牌直接胡牌：即使碰后手牌满足 canWin，引擎必须拒绝 WIN 且机器人/提示只能选出牌', () => {
    const st = createRoundState(makeSeats(), { banker: 0, seed: 515 });
    st.baida = Red;
    st.phase = 'PLAYING';
    st.turn = 0;
    // 座 0 手牌有 Man5 将被打出；座 1 手持 2 张 Man5 + 百搭 + 已听牌型（碰 Man5 后 11 张手牌本身即满足 canWin！）
    st.players[0].hand = [Man5, Man1, Man2, Man3, Pin1, Pin2, Pin3, Sou1, Sou2, Sou3, East, South, West, North];
    st.players[0].lastDrawnTile = Man5;
    st.players[1].hand = [Red, Man5, Man5, Man6, Man7, Pin4, Pin5, Pin6, Sou7, Sou8, Sou9, East, East];
    st.players[1].melds = [];
    st.players[2].hand = [Man1, Man2, Man3, Pin1, Pin2, Pin3, Sou1, Sou2, Sou3, South, West, North, Green];
    st.players[3].hand = [Man1, Man2, Man3, Pin1, Pin2, Pin3, Sou1, Sou2, Sou3, South, West, North, White];

    // 座 0 打出 Man5 -> 进入 ASKING，座 1 可碰
    applyGameAction(st, 0, { type: 'DISCARD', tile: Man5 });
    assert.equal(st.phase, 'ASKING');
    assert.ok(st.pendingAsking?.entries.get(1)?.actions.includes('pong'));

    // 座 1 执行碰 Man5
    applyGameAction(st, 1, { type: 'PONG' });
    assert.equal(st.phase, 'PLAYING');
    assert.equal(st.turn, 1);
    assert.equal(st.players[1].lastDrawnTile, null);
    // 验证确实是“碰后手牌形状恰好满足 canWin”的高危边界态
    assert.equal(canWin(st.players[1].hand, st.players[1].melds, st.baida), true);
    // 但权威 selfPrompt 绝不允许胡牌
    assert.notEqual(st.selfPrompt?.canWin, true);

    // 1. 引擎必须严厉拒绝 WIN（防点炮伪自摸漏洞）
    assert.throws(
      () => applyGameAction(st, 1, { type: 'WIN' }),
      (err: unknown) => err instanceof RuleError && err.code === 'CANNOT_WIN_AFTER_PONG',
    );

    // 2. 机器人决策与本地规则提示也必须选择出牌（DISCARD），绝不能返回 WIN
    const view1 = getPlayerView(st, 1, {
      roomId: '100001',
      botLevel: 'master',
      remainingMs: null,
      voteDissolve: null,
      debugOpenHands: false,
    });
    const botAct = decideBotAction(view1, 'master');
    assert.equal(botAct?.type, 'DISCARD');
    const hint = getLocalPlayHint(view1);
    assert.equal(hint?.action.type, 'DISCARD');
  });

  it('碰牌后允许接暗杠或补杠（非刚碰的牌），补摸成牌后可正常杠上开花胡牌', () => {
    // 场景 A：座 1 碰 Man5 后，手里还有 4 张 Pin2 -> 允许接暗杠 Pin2 -> 补牌成胡（杠上开花）
    const stA = createRoundState(makeSeats(), { banker: 0, seed: 616 });
    stA.baida = Red;
    stA.phase = 'PLAYING';
    stA.turn = 0;
    stA.players[0].hand = [Man5, Man1, Man2, Man3, Pin1, Pin3, Pin4, Sou1, Sou2, Sou3, East, South, West, North];
    stA.players[0].lastDrawnTile = Man5;
    // 座 1 手牌 13 张：Man5*2 + Pin2*4 + Sou7,Sou8,Sou9 + East*3 + South -> 碰 Man5 后剩 11 张，暗杠 Pin2 后剩 7 张，摸 South 杠开！
    stA.players[1].hand = [Man5, Man5, Pin2, Pin2, Pin2, Pin2, Sou7, Sou8, Sou9, East, East, East, South];
    stA.players[1].melds = [];
    stA.players[2].hand = [Man1, Man2, Man3, Pin1, Pin3, Pin4, Sou1, Sou2, Sou3, West, West, North, Green];
    stA.players[3].hand = [Man1, Man2, Man3, Pin1, Pin3, Pin4, Sou1, Sou2, Sou3, West, North, Green, White];
    stA.wall[stA.wallIndex] = South;

    applyGameAction(stA, 0, { type: 'DISCARD', tile: Man5 });
    applyGameAction(stA, 1, { type: 'PONG' });
    assert.equal(stA.selfPrompt?.canWin, false);
    assert.deepEqual(stA.selfPrompt?.kongOptions, [{ tile: Pin2, kind: 'an_kong' }]);

    applyGameAction(stA, 1, { type: 'AN_KONG', tile: Pin2 });
    assert.equal(stA.phase, 'PLAYING');
    assert.equal(stA.turn, 1);
    assert.equal(stA.players[1].lastDrawnTile, South);
    assert.equal(stA.selfPrompt?.canWin, true);

    applyGameAction(stA, 1, { type: 'WIN' });
    assert.equal(stA.phase, 'FINISHED');
    assert.equal(stA.settlement?.winnerSeat, 1);
    assert.ok(stA.settlement?.fanItems.some((f) => f.key === 'KongBloom'));

    // 场景 B：座 1 已有 Pin8 碰副露，碰 Man5 后手里还握有第 4 张 Pin8 -> 允许接补杠 Pin8 -> 补牌成胡（杠上开花）
    const stB = createRoundState(makeSeats(), { banker: 0, seed: 617 });
    stB.baida = Red;
    stB.phase = 'PLAYING';
    stB.turn = 0;
    stB.players[0].hand = [Man5, Man1, Man2, Man3, Pin1, Pin3, Pin4, Sou1, Sou2, Sou3, East, South, West, North];
    stB.players[0].lastDrawnTile = Man5;
    stB.players[1].melds = [{ type: 'pong', tile: Pin8, fromSeat: 2 }];
    // 座 1 手牌 10 张 + 1 副露 = 13 张：碰 Man5 后剩 8 张，补杠 Pin8 剩 7 张，补摸 South 成对胡牌！
    stB.players[1].hand = [Man5, Man5, Pin8, Sou7, Sou8, Sou9, East, East, East, South];
    stB.players[2].hand = [Man1, Man2, Man3, Pin1, Pin3, Pin4, Sou1, Sou2, Sou3, West, West, North, Green];
    stB.players[3].hand = [Man1, Man2, Man3, Pin1, Pin3, Pin4, Sou1, Sou2, Sou3, West, North, Green, White];
    stB.wall[stB.wallIndex] = South;

    applyGameAction(stB, 0, { type: 'DISCARD', tile: Man5 });
    applyGameAction(stB, 1, { type: 'PONG' });
    assert.equal(stB.selfPrompt?.canWin, false);
    assert.deepEqual(stB.selfPrompt?.kongOptions, [{ tile: Pin8, kind: 'bu_kong' }]);

    applyGameAction(stB, 1, { type: 'BU_KONG', tile: Pin8 });
    assert.equal(stB.phase, 'PLAYING');
    assert.equal(stB.turn, 1);
    assert.equal(stB.players[1].lastDrawnTile, South);
    assert.equal(stB.selfPrompt?.canWin, true);

    applyGameAction(stB, 1, { type: 'WIN' });
    assert.equal(stB.phase, 'FINISHED');
    assert.equal(stB.settlement?.winnerSeat, 1);
    assert.ok(stB.settlement?.fanItems.some((f) => f.key === 'KongBloom'));
  });

  it('起手真实抓牌顺序 initialDealHand 均匀随机（修复前4张总全是万子的排序展示偏差）', () => {
    let first4Man = 0;
    let next8Man = 0;
    const rounds = 1000;
    for (let i = 1; i <= rounds; i++) {
      const st = createRoundState(makeSeats(), { seed: i * 17 });
      const deal = st.players[0].initialDealHand;
      assert.equal(deal.length, 14);
      // 校验 initialDealHand 与排序后 hand 包含完全一致的多重集
      assert.deepEqual([...deal].sort((a, b) => a - b), [...st.players[0].hand].sort((a, b) => a - b));
      first4Man += deal.slice(0, 4).filter((t) => t >= Man1 && t <= Man9).length;
      next8Man += deal.slice(4, 12).filter((t) => t >= Man1 && t <= Man9).length;
    }
    const rateFirst4 = first4Man / (rounds * 4);
    const rateNext8 = next8Man / (rounds * 8);
    // 理论值 9/34 ≈ 0.2647，前4张与后8张万子比例应基本一致（误差 < 0.04）
    assert.ok(Math.abs(rateFirst4 - rateNext8) < 0.04, `分布应均匀: first4=${rateFirst4.toFixed(3)}, next8=${rateNext8.toFixed(3)}`);
  });
});
