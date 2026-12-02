import {
  DEFAULT_SCORE_CAP,
  TILE_NONE,
  TILE_TYPE_COUNT,
  computeOpeningDiceInfo,
  nextSeat,
  seatDistance,
  type AskingActionKind,
  type AskingActionPrompt,
  type BotLevel,
  type BotPersonalityProfile,
  type GameAction,
  type GamePhase,
  type Gender,
  type Meld,
  type OpeningDiceInfo,
  type PauseInfo,
  type PlayerView,
  type RoundSettlement,
  type ScoreCap,
  type Seat,
  type SeatView,
  type SelfActionPrompt,
  type TableEvent,
  type Tile,
  type VoiceId,
  type VoteDissolveView,
} from '@fengjing/protocol';
import {
  calculateScore,
  canMingKong,
  canPong,
  canWin,
  canWinRobKong,
  countTile,
  getSelfKongOptions,
} from './judge.js';
import { createRandomSeed, createSeededRng, shuffleInPlace } from './rng.js';

export const INITIAL_PLAYER_SCORE = 1000;

export interface EnginePlayerState {
  seat: Seat;
  playerId: string | null;
  name: string;
  gender: Gender;
  voiceId: VoiceId;
  botPersonality?: BotPersonalityProfile;
  isBot: boolean;
  isOnline: boolean;
  isReady: boolean;
  autoBot: boolean;
  score: number;
  hand: Tile[];
  /** 起手按牌墙真实抓牌顺序（未排序）留档，仅用于开局发牌动画展示 */
  initialDealHand: Tile[];
  lastDrawnTile: Tile | null;
  melds: Meld[];
  discards: Tile[];
}

export interface PendingAskingEntry {
  seat: Seat;
  actions: AskingActionKind[];
  decision: 'pending' | 'win' | 'pass';
}

export interface PendingAskingState {
  reason: 'discard' | 'rob_kong';
  tile: Tile;
  fromSeat: Seat;
  entries: Map<Seat, PendingAskingEntry>;
}

export interface EngineState {
  phase: GamePhase;
  roundNumber: number;
  banker: Seat;
  turn: Seat;
  scoreCap: ScoreCap;
  wall: Tile[];
  wallIndex: number;
  baida: Tile;
  displayTile: Tile;
  openingDice: OpeningDiceInfo;
  players: [EnginePlayerState, EnginePlayerState, EnginePlayerState, EnginePlayerState];

  /** 特殊番型与行牌上下文 */
  tianHuEligible: boolean;
  diHuEligible: [boolean, boolean, boolean, boolean];
  lastActionWasKong: boolean;
  /** 刚碰完的牌，本回合禁止立刻对同一张牌补杠 */
  justPongedTile: Tile;

  lastDiscard: { seat: Seat; tile: Tile } | null;
  pendingAsking: PendingAskingState | null;
  selfPrompt: SelfActionPrompt | null;

  eventSeq: number;
  lastEvent: TableEvent | null;
  recentEvents: TableEvent[];
  settlement: RoundSettlement | null;
}

export class RuleError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function sortHand(hand: Tile[], baida: Tile): Tile[] {
  hand.sort((a, b) => {
    const aIsBaida = a === baida ? 0 : 1;
    const bIsBaida = b === baida ? 0 : 1;
    if (aIsBaida !== bIsBaida) return aIsBaida - bIsBaida; // 百搭统一排在最左侧方便辨认
    return a - b;
  });
  return hand;
}

export function buildShuffledWall(seed?: number): Tile[] {
  const wall: Tile[] = [];
  for (let t = 0; t < TILE_TYPE_COUNT; t++) {
    for (let copy = 0; copy < 4; copy++) {
      wall.push(t);
    }
  }
  const rng = createSeededRng(seed ?? createRandomSeed());
  return shuffleInPlace(wall, rng);
}

export interface SeatSeedInfo {
  playerId: string | null;
  name: string;
  gender: Gender;
  voiceId?: VoiceId;
  botPersonality?: BotPersonalityProfile;
  isBot: boolean;
  isOnline: boolean;
  score?: number;
}

export function createRoundState(
  seats: [SeatSeedInfo, SeatSeedInfo, SeatSeedInfo, SeatSeedInfo],
  options: {
    banker?: Seat;
    roundNumber?: number;
    seed?: number;
    customWall?: Tile[];
    scoreCap?: ScoreCap;
  } = {},
): EngineState {
  const banker: Seat = options.banker ?? 0;
  const roundNumber = options.roundNumber ?? 1;
  const effectiveSeed = options.seed ?? createRandomSeed();
  const wall = options.customWall ? [...options.customWall] : buildShuffledWall(effectiveSeed);
  if (wall.length < 55) {
    throw new RuleError('INVALID_WALL', '牌墙张数不足以开局');
  }

  // 庄家掷两颗真随机骰子（可复现种子）
  const diceRng = createSeededRng((effectiveSeed ^ 0x9e3779b9) >>> 0);
  const d1 = 1 + Math.floor(diceRng() * 6);
  const d2 = 1 + Math.floor(diceRng() * 6);
  const openingDice = computeOpeningDiceInfo(banker, d1, d2);

  let wallIndex = 0;
  // 翻 1 张指示牌：该牌本身即百搭，牌局剩余 3 张百搭
  const displayTile = wall[wallIndex++];
  const baida = displayTile;

  const players = [0, 1, 2, 3].map((idx) => {
    const info = seats[idx];
    const hand: Tile[] = [];
    for (let k = 0; k < 13; k++) {
      hand.push(wall[wallIndex++]);
    }
    const initialDealHand = [...hand];
    sortHand(hand, baida);
    return {
      seat: idx as Seat,
      playerId: info.playerId,
      name: info.name,
      gender: info.gender,
      voiceId: info.voiceId ?? (info.gender === 'female' ? 'female' : 'male'),
      botPersonality: info.botPersonality,
      isBot: info.isBot,
      isOnline: info.isOnline,
      isReady: true,
      autoBot: false,
      score: info.score ?? INITIAL_PLAYER_SCORE,
      hand,
      initialDealHand,
      lastDrawnTile: null,
      melds: [],
      discards: [],
    } satisfies EnginePlayerState;
  }) as unknown as [EnginePlayerState, EnginePlayerState, EnginePlayerState, EnginePlayerState];

  const diHuEligible: [boolean, boolean, boolean, boolean] = [true, true, true, true];
  diHuEligible[banker] = false;

  const state: EngineState = {
    phase: 'PLAYING',
    roundNumber,
    banker,
    turn: banker,
    scoreCap: options.scoreCap ?? DEFAULT_SCORE_CAP,
    wall,
    wallIndex,
    baida,
    displayTile,
    openingDice,
    players,
    tianHuEligible: true,
    diHuEligible,
    lastActionWasKong: false,
    justPongedTile: TILE_NONE,
    lastDiscard: null,
    pendingAsking: null,
    selfPrompt: null,
    eventSeq: 1,
    lastEvent: { seq: 1, seat: banker, kind: 'round_start', tile: displayTile },
    recentEvents: [{ seq: 1, seat: banker, kind: 'round_start', tile: displayTile }],
    settlement: null,
  };

  // 庄家摸第 14 张起手牌（墙余 82 张）
  drawTileForCurrentTurn(state, true);
  return state;
}

export function getWallRemaining(state: EngineState): number {
  return Math.max(0, state.wall.length - state.wallIndex);
}

function emitEvent(
  state: EngineState,
  seat: Seat,
  kind: TableEvent['kind'],
  tile?: Tile,
  fromSeat?: Seat,
): void {
  state.eventSeq += 1;
  const ev: TableEvent = { seq: state.eventSeq, seat, kind, tile, fromSeat };
  state.lastEvent = ev;
  state.recentEvents.push(ev);
  if (state.recentEvents.length > 8) {
    state.recentEvents.shift();
  }
}

function removeOneTile(hand: Tile[], tile: Tile): boolean {
  const idx = hand.indexOf(tile);
  if (idx === -1) return false;
  hand.splice(idx, 1);
  return true;
}

function removeTiles(hand: Tile[], tile: Tile, count: number): boolean {
  if (countTile(hand, tile) < count) return false;
  for (let i = 0; i < count; i++) {
    removeOneTile(hand, tile);
  }
  return true;
}

function clearAllDiHu(state: EngineState): void {
  state.diHuEligible = [false, false, false, false];
}

function computeSelfPrompt(state: EngineState, seat: Seat): SelfActionPrompt | null {
  const p = state.players[seat];
  // 只有本回合实际摸牌后才可自摸胡；刚碰完牌（未摸牌）严禁直接胡牌
  const winAllowed =
    state.justPongedTile === TILE_NONE &&
    p.lastDrawnTile !== null &&
    canWin(p.hand, p.melds, state.baida);
  const kongOptions = getSelfKongOptions(
    p.hand,
    p.melds,
    state.baida,
    state.justPongedTile,
  );
  if (!winAllowed && kongOptions.length === 0) return null;
  return {
    canWin: winAllowed,
    kongOptions,
  };
}

function finishAsDraw(state: EngineState): void {
  state.phase = 'FINISHED';
  state.selfPrompt = null;
  state.pendingAsking = null;
  state.lastActionWasKong = false;

  const totalScores = state.players.map((p) => p.score) as [number, number, number, number];
  const allHands = state.players.map((p) => [...p.hand]) as [Tile[], Tile[], Tile[], Tile[]];
  const allMelds = state.players.map((p) => p.melds.map((m) => ({ ...m }))) as [
    Meld[],
    Meld[],
    Meld[],
    Meld[],
  ];

  // 流局：上局庄家继续连庄
  state.settlement = {
    roundNumber: state.roundNumber,
    isDraw: true,
    isRobbingKong: false,
    winnerSeat: null,
    loserSeat: null,
    winningTile: null,
    bankerSeat: state.banker,
    nextBankerSeat: state.banker,
    baida: state.baida,
    fanItems: [],
    rawMultiplier: 0,
    totalMultiplier: 0,
    isLezi: false,
    scoreDeltas: [0, 0, 0, 0],
    totalScores,
    allHands,
    allMelds,
    timestamp: Date.now(),
  };

  for (const p of state.players) {
    p.isReady = false;
  }
  emitEvent(state, state.turn, 'draw_game');
}

function drawTileForCurrentTurn(state: EngineState, isInitialBankerDraw = false): void {
  if (state.wallIndex >= state.wall.length) {
    finishAsDraw(state);
    return;
  }

  const tile = state.wall[state.wallIndex++];
  const p = state.players[state.turn];
  p.hand.push(tile);
  if (isInitialBankerDraw) {
    p.initialDealHand.push(tile);
  }
  sortHand(p.hand, state.baida);
  p.lastDrawnTile = tile;
  state.justPongedTile = TILE_NONE;
  state.selfPrompt = computeSelfPrompt(state, state.turn);

  if (!isInitialBankerDraw) {
    emitEvent(state, state.turn, 'draw', tile);
  }
}

function finishAsWin(
  state: EngineState,
  winnerSeat: Seat,
  opts: {
    isZimo: boolean;
    isRobbingKong: boolean;
    loserSeat: Seat | null;
    winningTile: Tile;
  },
): void {
  const winner = state.players[winnerSeat];

  // 抢杠胡时先将被抢的牌从被抢者手牌移至赢家手牌，保证牌总数严格守恒 136 张且亮牌均为准确张数
  if (opts.isRobbingKong) {
    if (opts.loserSeat !== null) {
      removeOneTile(state.players[opts.loserSeat].hand, opts.winningTile);
    }
    winner.hand.push(opts.winningTile);
    sortHand(winner.hand, state.baida);
    winner.lastDrawnTile = opts.winningTile;
  }

  const isTianHu = opts.isZimo && winnerSeat === state.banker && state.tianHuEligible;
  const isDiHu = opts.isZimo && winnerSeat !== state.banker && state.diHuEligible[winnerSeat];
  const isKongBloom = opts.isZimo && state.lastActionWasKong;

  const scoreEval = calculateScore(winner.hand, winner.melds, state.baida, {
    isZimo: opts.isZimo,
    isKongBloom,
    isRobbingKong: opts.isRobbingKong,
    isTianHu,
    isDiHu,
    winningTile: opts.winningTile,
  }, state.scoreCap);

  const deltas: [number, number, number, number] = [0, 0, 0, 0];
  const unit = scoreEval.totalMultiplier;

  if (opts.isRobbingKong && opts.loserSeat !== null) {
    // 抢杠包三家：被抢杠者独自支付 3 倍分数
    deltas[winnerSeat] = unit * 3;
    deltas[opts.loserSeat] = -unit * 3;
  } else {
    // 自摸：其余三家各付 unit，赢家 +3*unit
    for (let i = 0; i < 4; i++) {
      if (i === winnerSeat) deltas[i] = unit * 3;
      else deltas[i] = -unit;
    }
  }

  for (let i = 0; i < 4; i++) {
    state.players[i].score += deltas[i];
    state.players[i].isReady = false;
  }

  // 坐庄规则：自摸/天胡/地胡由赢家坐庄；抢杠胡由上局庄家继续连庄
  const nextBankerSeat: Seat = opts.isRobbingKong ? state.banker : winnerSeat;

  const totalScores = state.players.map((p) => p.score) as [number, number, number, number];
  const allHands = state.players.map((p) => [...p.hand]) as [Tile[], Tile[], Tile[], Tile[]];
  const allMelds = state.players.map((p) => p.melds.map((m) => ({ ...m }))) as [
    Meld[],
    Meld[],
    Meld[],
    Meld[],
  ];

  state.phase = 'FINISHED';
  state.selfPrompt = null;
  state.pendingAsking = null;
  state.lastActionWasKong = false;

  state.settlement = {
    roundNumber: state.roundNumber,
    isDraw: false,
    isRobbingKong: opts.isRobbingKong,
    winnerSeat,
    loserSeat: opts.loserSeat,
    winningTile: opts.winningTile,
    bankerSeat: state.banker,
    nextBankerSeat,
    baida: state.baida,
    fanItems: scoreEval.fanItems,
    rawMultiplier: scoreEval.rawMultiplier,
    totalMultiplier: scoreEval.totalMultiplier,
    isLezi: scoreEval.isLezi,
    scoreDeltas: deltas,
    totalScores,
    allHands,
    allMelds,
    timestamp: Date.now(),
  };

  emitEvent(
    state,
    winnerSeat,
    opts.isRobbingKong ? 'rob_kong' : 'win',
    opts.winningTile,
    opts.loserSeat ?? undefined,
  );
}

function executeBuKongNow(state: EngineState, seat: Seat, tile: Tile): void {
  const p = state.players[seat];
  if (!removeOneTile(p.hand, tile)) {
    throw new RuleError('TILE_NOT_IN_HAND', '手牌中缺少该补杠牌');
  }
  const meld = p.melds.find((m) => m.type === 'pong' && m.tile === tile);
  if (!meld) {
    throw new RuleError('NO_MATCHING_PONG', '未找到可补杠的碰牌副露');
  }
  meld.type = 'bu_kong';
  p.lastDrawnTile = null;
  state.tianHuEligible = false;
  clearAllDiHu(state);
  state.lastActionWasKong = true;
  state.phase = 'PLAYING';
  state.turn = seat;
  state.pendingAsking = null;

  emitEvent(state, seat, 'bu_kong', tile);
  drawTileForCurrentTurn(state);
}

function checkDiscardInterrupts(state: EngineState, fromSeat: Seat, tile: Tile): boolean {
  if (tile === state.baida) return false; // 百搭不可被碰或明杠

  const entries = new Map<Seat, PendingAskingEntry>();
  for (let offset = 1; offset <= 3; offset++) {
    const seat = ((fromSeat + offset) % 4) as Seat;
    const p = state.players[seat];
    const actions: AskingActionKind[] = [];
    if (canPong(p.hand, tile, state.baida)) actions.push('pong');
    if (canMingKong(p.hand, tile, state.baida)) actions.push('ming_kong');
    if (actions.length > 0) {
      actions.push('pass');
      entries.set(seat, { seat, actions, decision: 'pending' });
    }
  }

  if (entries.size === 0) return false;

  state.phase = 'ASKING';
  state.selfPrompt = null;
  state.pendingAsking = {
    reason: 'discard',
    tile,
    fromSeat,
    entries,
  };
  return true;
}

function checkRobKongInterrupts(state: EngineState, kongSeat: Seat, tile: Tile): boolean {
  if (tile === state.baida) return false;

  const entries = new Map<Seat, PendingAskingEntry>();
  for (let offset = 1; offset <= 3; offset++) {
    const seat = ((kongSeat + offset) % 4) as Seat;
    const p = state.players[seat];
    if (canWinRobKong(p.hand, p.melds, state.baida, tile)) {
      entries.set(seat, { seat, actions: ['win', 'pass'], decision: 'pending' });
    }
  }

  if (entries.size === 0) return false;

  state.phase = 'ASKING';
  state.selfPrompt = null;
  state.pendingAsking = {
    reason: 'rob_kong',
    tile,
    fromSeat: kongSeat,
    entries,
  };
  return true;
}

function tryResolveRobKong(state: EngineState): void {
  const asking = state.pendingAsking;
  if (!asking || asking.reason !== 'rob_kong') return;

  // 按距离补杠者的逆时针顺位优先裁决
  const ordered = Array.from(asking.entries.values()).sort(
    (a, b) => seatDistance(asking.fromSeat, a.seat) - seatDistance(asking.fromSeat, b.seat),
  );

  for (const entry of ordered) {
    if (entry.decision === 'pass') continue;
    if (entry.decision === 'pending') {
      // 更高顺位玩家尚未表态，继续等待
      return;
    }
    if (entry.decision === 'win') {
      // 最高有效顺位玩家选择抢杠胡！注意：先清 lastActionWasKong 避免误带杠开
      state.lastActionWasKong = false;
      finishAsWin(state, entry.seat, {
        isZimo: false,
        isRobbingKong: true,
        loserSeat: asking.fromSeat,
        winningTile: asking.tile,
      });
      return;
    }
  }

  // 所有可抢杠玩家均选择过 -> 完成补杠并补摸 1 张
  const { fromSeat, tile } = asking;
  executeBuKongNow(state, fromSeat, tile);
}

/**
 * 权威执行玩家动作（原地更新 state；非法动作直接抛 RuleError 且不污染状态）。
 */
export function applyGameAction(state: EngineState, seat: Seat, action: GameAction): void {
  if (state.phase === 'FINISHED' || state.phase === 'WAITING') {
    throw new RuleError('GAME_NOT_ACTIVE', '当前对局未在进行中');
  }

  if (state.phase === 'PLAYING') {
    if (seat !== state.turn) {
      throw new RuleError('NOT_YOUR_TURN', '还没轮到你操作');
    }
    const p = state.players[seat];

    switch (action.type) {
      case 'PASS': {
        // 放弃本回合自摸/暗杠/补杠提示，继续正常出牌
        state.selfPrompt = null;
        return;
      }

      case 'WIN': {
        if (state.justPongedTile !== TILE_NONE || p.lastDrawnTile === null) {
          throw new RuleError('CANNOT_WIN_AFTER_PONG', '碰牌后必须打出一张牌，不能直接胡牌');
        }
        if (!state.selfPrompt?.canWin || !canWin(p.hand, p.melds, state.baida)) {
          throw new RuleError('CANNOT_WIN', '当前手牌未满足胡牌条件');
        }
        const winTile = p.lastDrawnTile;
        finishAsWin(state, seat, {
          isZimo: true,
          isRobbingKong: false,
          loserSeat: null,
          winningTile: winTile,
        });
        return;
      }

      case 'AN_KONG': {
        const tile = action.tile;
        if (tile === state.baida) {
          throw new RuleError('BAIDA_NO_KONG', '百搭牌不能暗杠');
        }
        if (countTile(p.hand, tile) < 4) {
          throw new RuleError('INVALID_AN_KONG', '手牌中不足 4 张，无法暗杠');
        }
        removeTiles(p.hand, tile, 4);
        p.melds.push({ type: 'an_kong', tile, fromSeat: null });
        p.lastDrawnTile = null;
        state.tianHuEligible = false;
        clearAllDiHu(state);
        state.lastActionWasKong = true;
        state.justPongedTile = TILE_NONE;
        emitEvent(state, seat, 'an_kong', tile);
        drawTileForCurrentTurn(state);
        return;
      }

      case 'BU_KONG': {
        const tile = action.tile;
        if (tile === state.baida) {
          throw new RuleError('BAIDA_NO_KONG', '百搭牌不能补杠');
        }
        if (tile === state.justPongedTile) {
          throw new RuleError('JUST_PONGED_NO_BU_KONG', '刚碰的牌不能在同回合补杠');
        }
        if (countTile(p.hand, tile) < 1) {
          throw new RuleError('TILE_NOT_IN_HAND', '手牌中没有该补杠牌');
        }
        const hasPong = p.melds.some((m) => m.type === 'pong' && m.tile === tile);
        if (!hasPong) {
          throw new RuleError('NO_MATCHING_PONG', '没有对应的碰牌副露，无法补杠');
        }

        // 先检测抢杠窗口（若有人可抢杠，则先进入 ASKING 阶段，暂不扣牌升级副露）
        if (checkRobKongInterrupts(state, seat, tile)) {
          return;
        }
        executeBuKongNow(state, seat, tile);
        return;
      }

      case 'DISCARD': {
        const tile = action.tile;
        if (!removeOneTile(p.hand, tile)) {
          throw new RuleError('TILE_NOT_IN_HAND', '手牌中没有这张牌');
        }
        sortHand(p.hand, state.baida);
        p.lastDrawnTile = null;
        p.discards.push(tile);

        state.selfPrompt = null;
        state.lastActionWasKong = false;
        state.justPongedTile = TILE_NONE;
        state.tianHuEligible = false;
        state.diHuEligible[seat] = false;
        state.lastDiscard = { seat, tile };

        emitEvent(state, seat, 'discard', tile);

        if (checkDiscardInterrupts(state, seat, tile)) {
          return;
        }
        state.turn = nextSeat(seat);
        drawTileForCurrentTurn(state);
        return;
      }

      default:
        throw new RuleError('INVALID_ACTION', `当前出牌阶段不支持动作 ${action.type}`);
    }
  }

  // ASKING 阶段（严密校验 PendingAsking）
  const asking = state.pendingAsking;
  if (!asking) {
    throw new RuleError('NO_PENDING_ACTION', '当前没有待响应的碰/杠/抢杠请求');
  }
  const entry = asking.entries.get(seat);
  if (!entry || entry.decision !== 'pending') {
    throw new RuleError('NOT_ELIGIBLE', '你当前没有待响应的操作');
  }

  if (asking.reason === 'rob_kong') {
    if (action.type === 'PASS') {
      entry.decision = 'pass';
      tryResolveRobKong(state);
      return;
    }
    if (action.type === 'WIN') {
      if (!entry.actions.includes('win')) {
        throw new RuleError('ACTION_NOT_ALLOWED', '不能抢杠胡');
      }
      entry.decision = 'win';
      tryResolveRobKong(state);
      return;
    }
    throw new RuleError('INVALID_ACTION', '抢杠窗口仅支持胡或过');
  }

  // asking.reason === 'discard'（碰 / 明杠 / 过）
  switch (action.type) {
    case 'PASS': {
      asking.entries.delete(seat);
      if (asking.entries.size === 0) {
        const next = nextSeat(asking.fromSeat);
        state.pendingAsking = null;
        state.phase = 'PLAYING';
        state.turn = next;
        drawTileForCurrentTurn(state);
      }
      return;
    }

    case 'PONG': {
      if (!entry.actions.includes('pong')) {
        throw new RuleError('ACTION_NOT_ALLOWED', '当前无法碰这张牌');
      }
      const p = state.players[seat];
      const fromP = state.players[asking.fromSeat];
      if (!removeTiles(p.hand, asking.tile, 2)) {
        throw new RuleError('INVALID_PONG', '手牌不足两张，无法碰');
      }
      if (fromP.discards.length > 0 && fromP.discards[fromP.discards.length - 1] === asking.tile) {
        fromP.discards.pop();
      }
      p.melds.push({ type: 'pong', tile: asking.tile, fromSeat: asking.fromSeat });
      p.lastDrawnTile = null;

      state.pendingAsking = null;
      state.phase = 'PLAYING';
      state.turn = seat;
      state.lastActionWasKong = false;
      state.tianHuEligible = false;
      clearAllDiHu(state);
      state.justPongedTile = asking.tile;

      // 碰后检测是否可对其他牌暗杠/补杠（排除刚碰的牌）
      const postPongKongs = getSelfKongOptions(p.hand, p.melds, state.baida, asking.tile);
      state.selfPrompt =
        postPongKongs.length > 0 ? { canWin: false, kongOptions: postPongKongs } : null;

      emitEvent(state, seat, 'pong', asking.tile, asking.fromSeat);
      return;
    }

    case 'MING_KONG': {
      if (!entry.actions.includes('ming_kong')) {
        throw new RuleError('ACTION_NOT_ALLOWED', '当前无法明杠这张牌');
      }
      const p = state.players[seat];
      const fromP = state.players[asking.fromSeat];
      if (!removeTiles(p.hand, asking.tile, 3)) {
        throw new RuleError('INVALID_MING_KONG', '手牌不足三张，无法明杠');
      }
      if (fromP.discards.length > 0 && fromP.discards[fromP.discards.length - 1] === asking.tile) {
        fromP.discards.pop();
      }
      p.melds.push({ type: 'ming_kong', tile: asking.tile, fromSeat: asking.fromSeat });
      p.lastDrawnTile = null;

      state.pendingAsking = null;
      state.phase = 'PLAYING';
      state.turn = seat;
      state.lastActionWasKong = true;
      state.tianHuEligible = false;
      clearAllDiHu(state);
      state.justPongedTile = TILE_NONE;

      emitEvent(state, seat, 'ming_kong', asking.tile, asking.fromSeat);
      drawTileForCurrentTurn(state);
      return;
    }

    default:
      throw new RuleError('INVALID_ACTION', `询问阶段不支持动作 ${action.type}`);
  }
}

/**
 * 超时自动处理：
 * - ASKING 阶段：将所有仍为 pending 的座位全部自动 PASS（修复旧版只过 1 人导致房间卡死漏洞）；
 * - PLAYING 阶段：优先打最近摸到的非百搭牌，否则打手牌中第一张非百搭牌，绝不误打百搭（除非满手全是百搭）。
 */
export function applyTimeoutFallback(state: EngineState): boolean {
  if (state.phase === 'ASKING' && state.pendingAsking) {
    const pendingSeats = Array.from(state.pendingAsking.entries.values())
      .filter((e) => e.decision === 'pending')
      .map((e) => e.seat);
    if (pendingSeats.length === 0) return false;
    for (const s of pendingSeats) {
      if (state.phase !== 'ASKING') break;
      applyGameAction(state, s, { type: 'PASS' });
    }
    return true;
  }

  if (state.phase === 'PLAYING') {
    const p = state.players[state.turn];
    if (p.hand.length === 0) return false;
    // 超时随机打出一张手牌（优先从非百搭牌中随机抽取，绝不误打百搭，除非满手全是百搭）
    const nonBaida = p.hand.filter((t) => t !== state.baida);
    const pool = nonBaida.length > 0 ? nonBaida : p.hand;
    const tileToDiscard = pool[Math.floor(Math.random() * pool.length)];
    applyGameAction(state, state.turn, { type: 'DISCARD', tile: tileToDiscard });
    return true;
  }

  return false;
}

/**
 * 生成针对 viewerSeat 的严格脱敏视图（信息隔离，防作弊）。
 */
export function getPlayerView(
  state: EngineState,
  viewerSeat: Seat,
  meta: {
    roomId: string;
    botLevel: BotLevel;
    remainingMs: number | null;
    pausedBy?: PauseInfo | null;
    voteDissolve: VoteDissolveView | null;
    debugOpenHands: boolean;
  },
): PlayerView {
  const revealAll = meta.debugOpenHands || state.phase === 'FINISHED';

  const seats = state.players.map((p) => {
    const isSelf = p.seat === viewerSeat;
    const showHand = isSelf || revealAll;
    const melds: Meld[] = p.melds.map((m) => ({
      type: m.type,
      tile: m.type === 'an_kong' && !showHand ? null : m.tile,
      fromSeat: m.fromSeat,
    }));

    return {
      seat: p.seat,
      playerId: p.playerId,
      name: p.name,
      gender: p.gender,
      voiceId: p.voiceId,
      botPersonality: p.botPersonality,
      isBot: p.isBot,
      isOnline: p.isOnline,
      isReady: p.isReady,
      autoBot: p.autoBot,
      score: p.score,
      handCount: p.hand.length,
      hand: showHand ? [...p.hand] : null,
      initialDealHand:
        isSelf && p.discards.length === 0 && p.melds.length === 0
          ? [...p.initialDealHand]
          : undefined,
      lastDrawnTile: isSelf ? p.lastDrawnTile : null,
      melds,
      discards: [...p.discards],
    } satisfies SeatView;
  }) as [SeatView, SeatView, SeatView, SeatView];

  const selfPrompt =
    state.phase === 'PLAYING' && state.turn === viewerSeat ? state.selfPrompt : null;

  let askingPrompt: AskingActionPrompt | null = null;
  if (state.phase === 'ASKING' && state.pendingAsking) {
    const entry = state.pendingAsking.entries.get(viewerSeat);
    if (entry && entry.decision === 'pending') {
      askingPrompt = {
        reason: state.pendingAsking.reason,
        tile: state.pendingAsking.tile,
        fromSeat: state.pendingAsking.fromSeat,
        actions: [...entry.actions],
      };
    }
  }

  const sanitizeEvent = (ev: TableEvent): TableEvent => {
    const hideTile =
      !revealAll &&
      ev.seat !== viewerSeat &&
      (ev.kind === 'draw' || ev.kind === 'an_kong');
    return hideTile ? { ...ev, tile: undefined } : { ...ev };
  };

  return {
    roomId: meta.roomId,
    phase: state.phase,
    roundNumber: state.roundNumber,
    banker: state.banker,
    turn: state.turn,
    baida: state.baida,
    displayTile: state.displayTile,
    wallCount: getWallRemaining(state),
    openingDice: state.openingDice,
    lastDiscard: state.lastDiscard ? { ...state.lastDiscard } : null,
    lastEvent: state.lastEvent ? sanitizeEvent(state.lastEvent) : null,
    recentEvents: state.recentEvents.map(sanitizeEvent),
    mySeat: viewerSeat,
    botLevel: meta.botLevel,
    scoreCap: state.scoreCap,
    seats,
    selfPrompt,
    askingPrompt,
    remainingMs: meta.remainingMs,
    pausedBy: meta.pausedBy ?? null,
    settlement: state.settlement,
    voteDissolve: meta.voteDissolve,
    debugOpenHands: meta.debugOpenHands,
  };
}
