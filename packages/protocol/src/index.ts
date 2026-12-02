/**
 * 枫泾麻将前后端共享协议与领域类型（@fengjing/protocol）
 */

/** 34 种牌面 ID（0..33） */
export type Tile = number;

export const TILE_NONE = -1;
export const TILE_TYPE_COUNT = 34;
export const TOTAL_WALL_TILES = 136;

export const TileId = {
  Man1: 0,
  Man2: 1,
  Man3: 2,
  Man4: 3,
  Man5: 4,
  Man6: 5,
  Man7: 6,
  Man8: 7,
  Man9: 8,

  Pin1: 9,
  Pin2: 10,
  Pin3: 11,
  Pin4: 12,
  Pin5: 13,
  Pin6: 14,
  Pin7: 15,
  Pin8: 16,
  Pin9: 17,

  Sou1: 18,
  Sou2: 19,
  Sou3: 20,
  Sou4: 21,
  Sou5: 22,
  Sou6: 23,
  Sou7: 24,
  Sou8: 25,
  Sou9: 26,

  East: 27,
  South: 28,
  West: 29,
  North: 30,

  Red: 31,
  Green: 32,
  White: 33,
} as const;

export type TileSuit = 'man' | 'pin' | 'sou' | 'wind' | 'dragon';

export type Seat = 0 | 1 | 2 | 3;
export type Gender = 'male' | 'female';
export type VoiceId =
  | 'male'
  | 'female'
  | 'yunxi'
  | 'yunyang'
  | 'xiaoyi'
  | 'dongbei'
  | 'shanghai'
  | 'shanghai-male';

export const DISCARD_TIMEOUT_OPTIONS = [10, 15, 20] as const;
export type DiscardTimeoutSec = (typeof DISCARD_TIMEOUT_OPTIONS)[number];
export const DEFAULT_DISCARD_TIMEOUT_SEC: DiscardTimeoutSec = 10;

export const ASKING_TIMEOUT_OPTIONS = [5, 7, 10] as const;
export type AskingTimeoutSec = (typeof ASKING_TIMEOUT_OPTIONS)[number];
export const DEFAULT_ASKING_TIMEOUT_SEC: AskingTimeoutSec = 5;

export function isValidDiscardTimeoutSec(v: unknown): v is DiscardTimeoutSec {
  return v === 10 || v === 15 || v === 20;
}

export function isValidAskingTimeoutSec(v: unknown): v is AskingTimeoutSec {
  return v === 5 || v === 7 || v === 10;
}

export const ROUND_LIMIT_OPTIONS = [10, 20, 40, 'unlimited'] as const;
export type RoundLimit = (typeof ROUND_LIMIT_OPTIONS)[number];

export function isValidRoundLimit(v: unknown): v is RoundLimit {
  return v === 10 || v === 20 || v === 40 || v === 'unlimited';
}

export const SCORE_CAP_OPTIONS = [16, 32, 'unlimited'] as const;
export type ScoreCap = (typeof SCORE_CAP_OPTIONS)[number];
export const DEFAULT_SCORE_CAP: ScoreCap = 16;

export function isValidScoreCap(v: unknown): v is ScoreCap {
  return v === 16 || v === 32 || v === 'unlimited';
}

export type BotLevel = 'casual' | 'standard' | 'master';

export type BotArchetype =
  | 'gambler'
  | 'berserker'
  | 'steady'
  | 'speedster'
  | 'artisan'
  | 'tricky';

/** 机器人五维性格属性（总属性点固定 250，单项 15..95 随机分配） */
export interface BotPersonalityStats {
  /** 大牌野心（15..95）：追清一色/字一色/碰碰胡/大吊车，甚至早中盘过水 1 分垃圾胡 */
  ambition: number;
  /** 碰杠激进（15..95）：主动碰牌冲碰碰胡/大吊车，积极明暗补杠追杠开 */
  aggression: number;
  /** 沉稳防守（15..95）：防喂对手清一色/字一色/大吊车，残局慎补杠避抢杠 */
  caution: number;
  /** 清一色执念（15..95）：偏好清门留同花色或全字牌，绝少碰杂牌毁大牌 */
  suitFocus: number;
  /** 快攻效率（15..95）：偏重极速降向听与最大进张，快速自摸截断对手做牌 */
  tempo: number;
}

export interface BotPersonalityProfile {
  archetype: BotArchetype;
  /** 性格全称，如「狂赌大牌」「沉稳防守」 */
  label: string;
  /** 牌桌铭牌短徽章，如「狂赌」「沉稳」 */
  shortLabel: string;
  /** 性格简要描述 */
  description: string;
  stats: BotPersonalityStats;
}

export const BOT_PERSONALITY_BUDGET = 250;
export const BOT_ARCHETYPES: readonly BotArchetype[] = [
  'gambler',
  'berserker',
  'steady',
  'speedster',
  'artisan',
  'tricky',
];

const ARCHETYPE_META: Record<
  BotArchetype,
  { label: string; shortLabel: string; description: string; weights: [number, number, number, number, number] }
> = {
  gambler: {
    label: '狂赌大牌',
    shortLabel: '狂赌',
    description: '敢拆听、敢过水小屁胡，专冲清一色、字一色与勒子大牌',
    weights: [86, 46, 22, 74, 22],
  },
  berserker: {
    label: '暴躁碰杠',
    shortLabel: '碰杠',
    description: '见对就碰、有杠必杠，热衷碰碰胡、杠上开花与大吊车',
    weights: [64, 88, 22, 34, 42],
  },
  steady: {
    label: '沉稳防守',
    shortLabel: '沉稳',
    description: '读牌严密、严防喂大牌与抢杠，稳中求胜主打高活张听牌',
    weights: [42, 30, 84, 42, 52],
  },
  speedster: {
    label: '闪电快胡',
    shortLabel: '快攻',
    description: '极致追求向听效率与最大进张，专以快胡打断对手做大牌',
    weights: [32, 48, 42, 38, 90],
  },
  artisan: {
    label: '巧手做牌',
    shortLabel: '巧手',
    description: '攻守兼备，起手顺则精做清一色/碰碰胡，牌散则转稳健无百搭',
    weights: [72, 38, 66, 48, 26],
  },
  tricky: {
    label: '鬼才变阵',
    shortLabel: '鬼才',
    description: '打法多变不按常理，常在中盘果断变阵偷鸡大吊车或字一色',
    weights: [62, 62, 36, 54, 36],
  },
};

export function classifyBotPersonality(stats: BotPersonalityStats): BotPersonalityProfile {
  const { ambition, aggression, caution, suitFocus, tempo } = stats;
  let archetype: BotArchetype = 'tricky';
  if (ambition + suitFocus >= 142 && caution <= 45) {
    archetype = 'gambler';
  } else if (aggression >= 72 && aggression >= caution + 18) {
    archetype = 'berserker';
  } else if (caution >= 70 && caution >= ambition + 10) {
    archetype = 'steady';
  } else if (tempo >= 72 && tempo >= ambition + 12) {
    archetype = 'speedster';
  } else if (ambition >= 60 && caution >= 54) {
    archetype = 'artisan';
  } else {
    // 按最突出维度兜底归类
    const entries: Array<[BotArchetype, number]> = [
      ['gambler', ambition * 0.6 + suitFocus * 0.55 - caution * 0.25],
      ['berserker', aggression * 1.05 + ambition * 0.2],
      ['steady', caution * 1.08],
      ['speedster', tempo * 1.08],
      ['artisan', (ambition + caution) * 0.54],
      ['tricky', 54],
    ];
    entries.sort((a, b) => b[1] - a[1]);
    archetype = entries[0][0];
  }
  const meta = ARCHETYPE_META[archetype];
  return {
    archetype,
    label: meta.label,
    shortLabel: meta.shortLabel,
    description: meta.description,
    stats: { ...stats },
  };
}

export const DEFAULT_BOT_PERSONALITY: BotPersonalityProfile = classifyBotPersonality({
  ambition: 60,
  aggression: 52,
  caution: 50,
  suitFocus: 48,
  tempo: 40,
});

/**
 * 为机器人生成一套随机性格属性（严格分配 250 点到 5 个参数，单项 15..95）。
 * 可传入已占用性格数组以尽量保证同桌 3 个机器人性格迥异。
 */
export function generateRandomBotPersonality(options: {
  excludeArchetypes?: BotArchetype[];
  preferredArchetype?: BotArchetype;
  rng?: () => number;
} = {}): BotPersonalityProfile {
  const rand = options.rng ?? Math.random;
  const exclude = new Set(options.excludeArchetypes ?? []);
  const pool = BOT_ARCHETYPES.filter((a) => !exclude.has(a));
  const targetArchetype =
    options.preferredArchetype ??
    (pool.length > 0
      ? pool[Math.floor(rand() * pool.length)]
      : BOT_ARCHETYPES[Math.floor(rand() * BOT_ARCHETYPES.length)]);

  const base = ARCHETYPE_META[targetArchetype].weights;
  const raw = base.map((w) => w * (0.78 + rand() * 0.44));
  const rawSum = raw.reduce((a, b) => a + b, 0);

  const vals = raw.map((v) =>
    Math.max(15, Math.min(95, Math.round((v / rawSum) * BOT_PERSONALITY_BUDGET))),
  );

  // 精确回补舍入误差，确保 5 项之和严格等于 BOT_PERSONALITY_BUDGET (250)
  let diff = BOT_PERSONALITY_BUDGET - vals.reduce((a, b) => a + b, 0);
  let guard = 0;
  while (diff !== 0 && guard < 200) {
    guard++;
    const step = diff > 0 ? 1 : -1;
    const idx = Math.floor(rand() * vals.length);
    const next = vals[idx] + step;
    if (next >= 15 && next <= 95) {
      vals[idx] = next;
      diff -= step;
    }
  }

  const stats: BotPersonalityStats = {
    ambition: vals[0],
    aggression: vals[1],
    caution: vals[2],
    suitFocus: vals[3],
    tempo: vals[4],
  };

  // 属性按目标原型模板生成，统一保留目标性格名：
  // 若再用 classifyBotPersonality 重新归类，部分原型（如「鬼才变阵」）几乎必被判为其他原型，
  // 导致该性格永远不出现且同桌性格撞车。
  const finalArchetype = options.preferredArchetype ?? targetArchetype;
  const meta = ARCHETYPE_META[finalArchetype];
  return {
    archetype: finalArchetype,
    label: meta.label,
    shortLabel: meta.shortLabel,
    description: meta.description,
    stats,
  };
}

export const VOICE_IDS: readonly VoiceId[] = [
  'male',
  'female',
  'yunxi',
  'yunyang',
  'xiaoyi',
  'dongbei',
  'shanghai',
  'shanghai-male',
];

export const VOICE_PACK_META: ReadonlyArray<{
  id: VoiceId;
  name: string;
  tag: string;
  gender: Gender;
}> = [
  { id: 'male', name: '云健', tag: '沉稳豪迈男', gender: 'male' },
  { id: 'female', name: '晓晓', tag: '温婉江南女', gender: 'female' },
  { id: 'yunxi', name: '云希', tag: '阳光青年男', gender: 'male' },
  { id: 'yunyang', name: '云扬', tag: '磁性播音男', gender: 'male' },
  { id: 'xiaoyi', name: '晓伊', tag: '灵动俏皮女', gender: 'female' },
  { id: 'dongbei', name: '晓北', tag: '爽朗东北姐', gender: 'female' },
  { id: 'shanghai', name: '沪语女声', tag: '地道上海话', gender: 'female' },
  { id: 'shanghai-male', name: '沪语男声', tag: '上海话', gender: 'male' },
];

export function isVoiceId(v: unknown): v is VoiceId {
  return typeof v === 'string' && (VOICE_IDS as readonly string[]).includes(v);
}

export function voiceIdToGender(v: VoiceId): Gender {
  const found = VOICE_PACK_META.find((m) => m.id === v);
  return found ? found.gender : 'male';
}

export type MeldType = 'pong' | 'ming_kong' | 'an_kong' | 'bu_kong';

export interface Meld {
  type: MeldType;
  /** 对他家隐藏暗杠牌面时为 null，本家/结算/调试视角为真实 Tile */
  tile: Tile | null;
  fromSeat: Seat | null;
}

export type GamePhase = 'WAITING' | 'PLAYING' | 'ASKING' | 'FINISHED';

export type FanKey =
  | 'ZiYiSe'
  | 'QingYiSe'
  | 'DanDiao'
  | 'ThreeBaidas'
  | 'PengPengHu'
  | 'NoBaida'
  | 'KongBloom'
  | 'RobbingKong'
  | 'TianHu'
  | 'DiHu'
  | 'BaseWin';

export interface FanItem {
  key: FanKey;
  label: string;
  multiplier: number;
}

export interface KongOption {
  tile: Tile;
  kind: 'an_kong' | 'bu_kong';
}

export interface SelfActionPrompt {
  canWin: boolean;
  kongOptions: KongOption[];
}

export type AskingActionKind = 'pong' | 'ming_kong' | 'win' | 'pass';

export interface AskingActionPrompt {
  reason: 'discard' | 'rob_kong';
  tile: Tile;
  fromSeat: Seat;
  actions: AskingActionKind[];
}

export type GameAction =
  | { type: 'DISCARD'; tile: Tile }
  | { type: 'PONG' }
  | { type: 'MING_KONG' }
  | { type: 'AN_KONG'; tile: Tile }
  | { type: 'BU_KONG'; tile: Tile }
  | { type: 'WIN' }
  | { type: 'PASS' };

export type TableEventKind =
  | 'round_start'
  | 'draw'
  | 'discard'
  | 'pong'
  | 'ming_kong'
  | 'an_kong'
  | 'bu_kong'
  | 'win'
  | 'rob_kong'
  | 'draw_game';

export interface TableEvent {
  seq: number;
  seat: Seat;
  kind: TableEventKind;
  tile?: Tile;
  fromSeat?: Seat;
}

export interface RoundSettlement {
  roundNumber: number;
  isDraw: boolean;
  isRobbingKong: boolean;
  winnerSeat: Seat | null;
  /** 抢杠包牌者座位；自摸/流局为 null */
  loserSeat: Seat | null;
  winningTile: Tile | null;
  bankerSeat: Seat;
  nextBankerSeat: Seat;
  baida: Tile;
  fanItems: FanItem[];
  rawMultiplier: number;
  totalMultiplier: number;
  isLezi: boolean;
  scoreDeltas: [number, number, number, number];
  totalScores: [number, number, number, number];
  allHands: [Tile[], Tile[], Tile[], Tile[]];
  allMelds: [Meld[], Meld[], Meld[], Meld[]];
  timestamp: number;
}

export interface SeatView {
  seat: Seat;
  playerId: string | null;
  name: string;
  gender: Gender;
  voiceId?: VoiceId;
  botPersonality?: BotPersonalityProfile;
  isBot: boolean;
  isOnline: boolean;
  isReady: boolean;
  autoBot: boolean;
  score: number;
  handCount: number;
  /** 仅本家、结算或调试上帝视角下发 */
  hand: Tile[] | null;
  /** 本局起手按牌墙真实抓牌顺序（未理牌）下发给本家，用于真实 4-4-4-1 发牌动画后理牌 */
  initialDealHand?: Tile[];
  /** 本回合最新摸到的牌（仅本家下发，用于摸牌分离高亮） */
  lastDrawnTile: Tile | null;
  melds: Meld[];
  discards: Tile[];
}

export interface VoteDissolveView {
  initiatorSeat: Seat;
  agreedSeats: Seat[];
  deadlineMs: number;
}

export interface OpeningDiceInfo {
  /** 庄家掷出的两颗骰子点数（1..6） */
  dice: [number, number];
  /** 两颗骰子点数之和（2..12） */
  sum: number;
  /** 开门摸牌所在牌墙座位（4的倍数=庄家上家，非4但2的倍数=下家，3/7/11=对家，5/9=庄家） */
  openWallSeat: Seat;
  /** 开门牌墙从左往右跳过较小点数的牌堆，从下一堆开始摸（2..7） */
  startStackFromLeft: number;
  /** 翻百搭所在牌墙座位（开门牌墙的上一家） */
  baidaWallSeat: Seat;
  /** 从翻百搭牌墙从右往左第几堆的上面那张翻出百搭（1..6，取两骰较大值） */
  baidaStackFromRight: number;
}

/** 根据庄家座位与两颗骰子点数计算开门牌墙、起摸堆位与翻百搭堆位 */
export function computeOpeningDiceInfo(banker: Seat, d1: number, d2: number): OpeningDiceInfo {
  const c1 = Math.max(1, Math.min(6, Math.round(d1)));
  const c2 = Math.max(1, Math.min(6, Math.round(d2)));
  const sum = c1 + c2;
  // 4的倍数(4,8,12)->上家(banker+3); 非4但2的倍数(2,6,10)->下家(banker+1); 3/7/11->对家(banker+2); 5/9->庄家(banker)
  let offset = 0;
  if (sum % 4 === 0) offset = 3;
  else if (sum % 2 === 0) offset = 1;
  else if (sum === 3 || sum === 7 || sum === 11) offset = 2;
  else offset = 0;
  const openWallSeat = ((banker + offset) % 4) as Seat;
  const baidaWallSeat = ((openWallSeat + 3) % 4) as Seat;
  return {
    dice: [c1, c2],
    sum,
    openWallSeat,
    startStackFromLeft: Math.min(c1, c2) + 1,
    baidaWallSeat,
    baidaStackFromRight: Math.max(c1, c2),
  };
}

export interface PauseInfo {
  seat: Seat;
  name: string;
  pausedAt: number;
}

export interface PlayerView {
  roomId: string;
  phase: GamePhase;
  roundNumber: number;
  banker: Seat;
  turn: Seat;
  baida: Tile;
  displayTile: Tile;
  wallCount: number;
  /** 开局庄家掷骰子与开门/翻百搭几何信息 */
  openingDice?: OpeningDiceInfo;
  lastDiscard: { seat: Seat; tile: Tile } | null;
  lastEvent: TableEvent | null;
  /** 最近若干条原子事件流水（防止出牌/杠牌后紧跟摸牌覆盖 lastEvent 导致客户端漏播音效与动画） */
  recentEvents?: TableEvent[];
  mySeat: Seat;
  botLevel: BotLevel;
  /** 旧房服未提供时按 16 倍封顶处理 */
  scoreCap?: ScoreCap;
  seats: [SeatView, SeatView, SeatView, SeatView];
  selfPrompt: SelfActionPrompt | null;
  askingPrompt: AskingActionPrompt | null;
  /** 当前操作倒计时剩余毫秒数 */
  remainingMs: number | null;
  /** 多人真人模式暂停状态（非 null 时牌局与倒计时冻结，任意真人均可恢复） */
  pausedBy: PauseInfo | null;
  settlement: RoundSettlement | null;
  voteDissolve: VoteDissolveView | null;
  debugOpenHands: boolean;
}

export interface RoomSeatInfo {
  seat: Seat;
  occupied: boolean;
  name: string;
  gender: Gender;
  voiceId?: VoiceId;
  botPersonality?: BotPersonalityProfile;
  isBot: boolean;
  isOnline: boolean;
  isReady: boolean;
  isHost: boolean;
  score: number;
}

export interface RoomStateView {
  roomId: string;
  status: 'WAITING' | 'IN_GAME' | 'FINISHED';
  hostSeat: Seat;
  mySeat: Seat;
  roundNumber: number;
  /** 旧房服未提供时按无限局处理 */
  roundLimit?: RoundLimit;
  /** 旧房服未提供时按 16 倍封顶处理 */
  scoreCap?: ScoreCap;
  botLevel: BotLevel;
  /** 联机出牌限时（秒）：10 / 15 / 20 */
  discardTimeoutSec: DiscardTimeoutSec;
  /** 联机碰杠/抢杠决策限时（秒）：5 / 7 / 10 */
  askingTimeoutSec: AskingTimeoutSec;
  debugMode: boolean;
  seats: [RoomSeatInfo, RoomSeatInfo, RoomSeatInfo, RoomSeatInfo];
}

export interface RoomSummary {
  roomId: string;
  hostName: string;
  status: 'WAITING' | 'IN_GAME' | 'FINISHED';
  occupied: number;
  humanCount: number;
  maxSeats: 4;
  roundNumber: number;
}

export interface LocalRecordEntry {
  id: string;
  roomId: string;
  roundNumber: number;
  timestamp: number;
  mode: 'offline' | 'lan' | 'online';
  isDraw: boolean;
  winnerName: string | null;
  winnerSeat: Seat | null;
  mySeat: Seat;
  myDelta: number;
  myScore: number;
  totalMultiplier: number;
  isLezi: boolean;
  fanLabels: string[];
  players: Array<{
    seat: Seat;
    name: string;
    isBot: boolean;
    delta: number;
    score: number;
  }>;
}

export type ClientMessage =
  | { type: 'PING'; ts: number }
  | {
      type: 'CREATE_ROOM';
      playerName: string;
      gender?: Gender;
      voiceId?: VoiceId;
      fillBots?: boolean;
      autoStart?: boolean;
      debugMode?: boolean;
      botLevel?: BotLevel;
      roundLimit?: RoundLimit;
      scoreCap?: ScoreCap;
    }
  | {
      type: 'JOIN_ROOM';
      roomId: string;
      playerName: string;
      gender?: Gender;
      voiceId?: VoiceId;
      preferredSeat?: Seat;
      playerId?: string;
    }
  | { type: 'RECONNECT'; roomId: string; playerId: string }
  | { type: 'LEAVE_ROOM' }
  | { type: 'SET_SEAT_BOT'; seat: Seat; isBot: boolean }
  | { type: 'SWAP_SEAT'; targetSeat: Seat }
  | { type: 'SET_READY'; ready: boolean }
  | { type: 'SET_BOT_LEVEL'; level: BotLevel }
  | { type: 'SET_ROUND_LIMIT'; roundLimit: RoundLimit }
  | { type: 'SET_SCORE_CAP'; scoreCap: ScoreCap }
  | { type: 'SET_TURN_TIMERS'; discardTimeoutSec?: DiscardTimeoutSec; askingTimeoutSec?: AskingTimeoutSec }
  | { type: 'START_GAME' }
  | { type: 'NEXT_ROUND' }
  | { type: 'GAME_ACTION'; action: GameAction }
  | { type: 'SET_AUTO_BOT'; enabled: boolean }
  | { type: 'SET_PAUSED'; paused: boolean }
  | { type: 'VOICE_FRAME'; seq: number; sampleRate: number; data: string }
  | { type: 'VOICE_STATE'; talking: boolean }
  | { type: 'TOGGLE_DEBUG_OPEN_HANDS'; enabled: boolean }
  | { type: 'PROPOSE_DISSOLVE' }
  | { type: 'VOTE_DISSOLVE'; agree: boolean };

export type ServerMessage =
  | { type: 'PONG'; ts: number; serverTs: number }
  | { type: 'ROOM_JOINED'; roomId: string; playerId: string; seat: Seat }
  | { type: 'ROOM_STATE'; room: RoomStateView }
  | { type: 'GAME_STATE'; view: PlayerView }
  | { type: 'VOICE_FRAME'; fromSeat: Seat; seq: number; sampleRate: number; data: string }
  | { type: 'VOICE_STATE'; fromSeat: Seat; talking: boolean }
  | { type: 'ROOM_LEFT'; reason?: string }
  | { type: 'ACTION_ERROR'; code: string; message: string }
  | { type: 'ROOMS_LIST'; rooms: RoomSummary[] };

export const WIND_LABELS: readonly [string, string, string, string] = ['东', '南', '西', '北'];

export const SEAT_DEFAULT_BOT_NAMES: readonly [string, string, string, string] = [
  '枫泾阿东',
  '古镇阿南',
  '三桥阿西',
  '长廊阿北',
];

export const FAN_LABELS: Record<FanKey, string> = {
  ZiYiSe: '全风向',
  QingYiSe: '清一色',
  DanDiao: '大吊车',
  ThreeBaidas: '三百搭',
  PengPengHu: '碰碰胡',
  NoBaida: '无百搭',
  KongBloom: '杠上开花',
  RobbingKong: '抢杠胡',
  TianHu: '天胡',
  DiHu: '地胡',
  BaseWin: '自摸',
};

const CODE_TO_TILE: Record<string, Tile> = {
  '1M': 0, '2M': 1, '3M': 2, '4M': 3, '5M': 4, '6M': 5, '7M': 6, '8M': 7, '9M': 8,
  '1P': 9, '2P': 10, '3P': 11, '4P': 12, '5P': 13, '6P': 14, '7P': 15, '8P': 16, '9P': 17,
  '1S': 18, '2S': 19, '3S': 20, '4S': 21, '5S': 22, '6S': 23, '7S': 24, '8S': 25, '9S': 26,
  East: 27, South: 28, West: 29, North: 30,
  Red: 31, Green: 32, White: 33,
};

const TILE_TO_CODE: readonly string[] = [
  '1M', '2M', '3M', '4M', '5M', '6M', '7M', '8M', '9M',
  '1P', '2P', '3P', '4P', '5P', '6P', '7P', '8P', '9P',
  '1S', '2S', '3S', '4S', '5S', '6S', '7S', '8S', '9S',
  'East', 'South', 'West', 'North',
  'Red', 'Green', 'White',
];

const CN_DIGITS = ['一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;

export function isValidTile(t: number): t is Tile {
  return Number.isInteger(t) && t >= 0 && t < TILE_TYPE_COUNT;
}

export function isSuitTile(t: Tile): boolean {
  return t >= 0 && t <= 26;
}

export function isHonorTile(t: Tile): boolean {
  return t >= 27 && t <= 33;
}

export function getTileSuit(t: Tile): TileSuit {
  if (t >= 0 && t <= 8) return 'man';
  if (t >= 9 && t <= 17) return 'pin';
  if (t >= 18 && t <= 26) return 'sou';
  if (t >= 27 && t <= 30) return 'wind';
  return 'dragon';
}

/** 0=万, 1=筒, 2=条, -1=字牌 */
export function getNumericSuitIndex(t: Tile): number {
  if (t >= 0 && t <= 8) return 0;
  if (t >= 9 && t <= 17) return 1;
  if (t >= 18 && t <= 26) return 2;
  return -1;
}

/** 数牌返回 1..9，字牌返回 0 */
export function getTileRank(t: Tile): number {
  if (t >= 0 && t <= 26) return (t % 9) + 1;
  return 0;
}

export function tileToCode(t: Tile): string {
  return TILE_TO_CODE[t] ?? '?';
}

export function codeToTile(code: string): Tile {
  const trimmed = code.trim();
  if (trimmed in CODE_TO_TILE) return CODE_TO_TILE[trimmed];
  const upper = trimmed.toUpperCase();
  if (upper in CODE_TO_TILE) return CODE_TO_TILE[upper];
  throw new Error(`Invalid tile code: ${code}`);
}

export function tileToZhName(t: Tile): string {
  if (t >= 0 && t <= 8) return `${CN_DIGITS[t]}万`;
  if (t >= 9 && t <= 17) return `${CN_DIGITS[t - 9]}筒`;
  if (t >= 18 && t <= 26) return `${CN_DIGITS[t - 18]}条`;
  switch (t) {
    case 27: return '东风';
    case 28: return '南风';
    case 29: return '西风';
    case 30: return '北风';
    case 31: return '红中';
    case 32: return '发财';
    case 33: return '白板';
    default: return '?';
  }
}

export function tileToSoundFile(t: Tile): string | null {
  if (t >= 0 && t <= 8) return `${t + 1}wan.mp3`;
  if (t >= 9 && t <= 17) return `${t - 8}tong.mp3`;
  if (t >= 18 && t <= 26) return `${t - 17}tiao.mp3`;
  switch (t) {
    case 27: return 'east.mp3';
    case 28: return 'south.mp3';
    case 29: return 'west.mp3';
    case 30: return 'north.mp3';
    case 31: return 'red.mp3';
    case 32: return 'green.mp3';
    case 33: return 'white.mp3';
    default: return null;
  }
}

export function nextSeat(seat: Seat): Seat {
  return ((seat + 1) % 4) as Seat;
}

export function seatDistance(from: Seat, to: Seat): number {
  return (to - from + 4) % 4;
}
