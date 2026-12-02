import {
  DEFAULT_ASKING_TIMEOUT_SEC,
  DEFAULT_DISCARD_TIMEOUT_SEC,
  DEFAULT_SCORE_CAP,
  SEAT_DEFAULT_BOT_NAMES,
  VOICE_IDS,
  generateRandomBotPersonality,
  isValidAskingTimeoutSec,
  isValidDiscardTimeoutSec,
  isValidRoundLimit,
  isValidScoreCap,
  voiceIdToGender,
  type AskingTimeoutSec,
  type BotArchetype,
  type BotLevel,
  type BotPersonalityProfile,
  type DiscardTimeoutSec,
  type GameAction,
  type Gender,
  type PauseInfo,
  type PlayerView,
  type RoomSeatInfo,
  type RoomStateView,
  type RoomSummary,
  type RoundLimit,
  type RoundSettlement,
  type ScoreCap,
  type Seat,
  type ServerMessage,
  type VoiceId,
  type VoteDissolveView,
} from '@fengjing/protocol';
import { decideBotAction } from './bot.js';
import {
  INITIAL_PLAYER_SCORE,
  RuleError,
  applyGameAction,
  applyTimeoutFallback,
  createRoundState,
  getPlayerView,
  type EngineState,
  type SeatSeedInfo,
} from './engine.js';

export interface PeerSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface RoomHistorySink {
  recordRound(roomId: string, settlement: RoundSettlement, names: [string, string, string, string], isBots: [boolean, boolean, boolean, boolean]): void;
}

export interface RoomTimingOptions {
  /** 机器人基础出牌思考延迟（ms）；<=0 表示即时执行（用于自动化测试） */
  botDelayMs?: number;
  /** 机器人随机额外思考抖动上限（ms），默认 300ms（配合基础延迟形成 0.75s~1.05s 拟真节奏） */
  botDelayJitterMs?: number;
  /** 0 表示不启用人类操作超时（如纯单机休闲模式） */
  discardTimeoutMs?: number;
  askingTimeoutMs?: number;
  disconnectGraceMs?: number;
  voteTimeoutMs?: number;
}

export class RoomAdmissionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface SeatSlot {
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
  socket: PeerSocketLike | null;
  disconnectTimer: ReturnType<typeof setTimeout> | null;
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function sendMsg(socket: PeerSocketLike | null, msg: ServerMessage): void {
  if (socket && socket.readyState === 1) {
    socket.send(JSON.stringify(msg));
  }
}

export class MahjongRoom {
  readonly roomId: string;
  private status: 'WAITING' | 'IN_GAME' | 'FINISHED' = 'WAITING';
  private hostSeat: Seat = 0;
  private botLevel: BotLevel;
  private debugMode: boolean;
  private debugOpenHands = false;
  private roundNumber = 0;
  private roundLimit: RoundLimit;
  private scoreCap: ScoreCap;
  private nextBanker: Seat = 0;

  private readonly seats: [SeatSlot, SeatSlot, SeatSlot, SeatSlot];
  private engine: EngineState | null = null;
  private voteDissolve: VoteDissolveView | null = null;

  private botTimer: ReturnType<typeof setTimeout> | null = null;
  private turnTimer: ReturnType<typeof setTimeout> | null = null;
  private turnDeadlineAt: number | null = null;
  private voteTimer: ReturnType<typeof setTimeout> | null = null;
  /** 开局掷骰子+发牌+翻百搭仪式结束时间戳（ms），避免庄家机器人抢跑出牌；人类庄家出牌后立即清零绝不误卡下家 */
  private openingGraceUntil = 0;
  /** 多人真人模式暂停态与暂停时冻结的倒计时余量 */
  private pausedBy: PauseInfo | null = null;
  private pausedTurnRemainingMs: number | null = null;

  private readonly botDelayMs: number;
  private readonly botDelayJitterMs: number;
  private discardTimeoutMs: number;
  private askingTimeoutMs: number;
  private discardTimeoutSec: DiscardTimeoutSec;
  private askingTimeoutSec: AskingTimeoutSec;
  private readonly disconnectGraceMs: number;
  private readonly voteTimeoutMs: number;
  private readonly historySink?: RoomHistorySink;
  private readonly onChanged?: () => void;
  private disposed = false;

  constructor(
    roomId: string,
    options: {
      botLevel?: BotLevel;
      debugMode?: boolean;
      roundLimit?: RoundLimit;
      scoreCap?: ScoreCap;
      historySink?: RoomHistorySink;
      onChanged?: () => void;
    } & RoomTimingOptions = {},
  ) {
    this.roomId = roomId;
    this.botLevel = options.botLevel ?? 'master';
    this.debugMode = options.debugMode ?? false;
    this.roundLimit = options.roundLimit ?? 'unlimited';
    this.scoreCap = options.scoreCap ?? DEFAULT_SCORE_CAP;
    this.botDelayMs = options.botDelayMs ?? 750;
    this.botDelayJitterMs =
      options.botDelayJitterMs ?? (this.botDelayMs >= 100 ? 300 : 0);
    this.discardTimeoutSec = DEFAULT_DISCARD_TIMEOUT_SEC;
    this.askingTimeoutSec = DEFAULT_ASKING_TIMEOUT_SEC;
    this.discardTimeoutMs = options.discardTimeoutMs ?? this.discardTimeoutSec * 1000;
    this.askingTimeoutMs = options.askingTimeoutMs ?? this.askingTimeoutSec * 1000;
    if (options.discardTimeoutMs && isValidDiscardTimeoutSec(Math.round(options.discardTimeoutMs / 1000))) {
      this.discardTimeoutSec = Math.round(options.discardTimeoutMs / 1000) as DiscardTimeoutSec;
    }
    if (options.askingTimeoutMs && isValidAskingTimeoutSec(Math.round(options.askingTimeoutMs / 1000))) {
      this.askingTimeoutSec = Math.round(options.askingTimeoutMs / 1000) as AskingTimeoutSec;
    }
    this.disconnectGraceMs = options.disconnectGraceMs ?? 20_000;
    this.voteTimeoutMs = options.voteTimeoutMs ?? 20_000;
    this.historySink = options.historySink;
    this.onChanged = options.onChanged;

    this.seats = [0, 1, 2, 3].map((idx) => ({
      seat: idx as Seat,
      playerId: null,
      name: '',
      gender: idx % 2 === 0 ? 'male' : 'female',
      voiceId: idx % 2 === 0 ? 'male' : 'female',
      isBot: false,
      isOnline: false,
      isReady: false,
      autoBot: false,
      score: INITIAL_PLAYER_SCORE,
      socket: null,
      disconnectTimer: null,
    })) as [SeatSlot, SeatSlot, SeatSlot, SeatSlot];
  }

  getSummary(): RoomSummary {
    let occupied = 0;
    let humanCount = 0;
    for (const s of this.seats) {
      if (s.playerId !== null || s.isBot) occupied++;
      if (s.playerId !== null && !s.isBot) humanCount++;
    }
    const host = this.seats[this.hostSeat];
    return {
      roomId: this.roomId,
      hostName: host.name || '枫泾房主',
      status: this.status,
      occupied,
      humanCount,
      maxSeats: 4,
      roundNumber: this.roundNumber,
    };
  }

  hasHumans(): boolean {
    return this.seats.some((s) => !s.isBot && s.playerId !== null);
  }

  hasOnlineHumans(): boolean {
    return this.seats.some((s) => !s.isBot && s.playerId !== null && s.isOnline);
  }

  getSeatByPlayerId(playerId: string, socket?: PeerSocketLike): Seat | null {
    for (const s of this.seats) {
      if (s.playerId === playerId) {
        if (socket && s.socket && s.socket !== socket) {
          return null;
        }
        return s.seat;
      }
    }
    return null;
  }

  hasPlayerId(playerId: string): boolean {
    return this.seats.some((s) => s.playerId === playerId);
  }

  /** 为机器人随机分配本桌尚未被占用的语音包，确保四家声音各不相同 */
  private pickUniqueRandomVoice(excludeSeat: Seat): VoiceId {
    const used = new Set<VoiceId>();
    for (const s of this.seats) {
      if (s.seat === excludeSeat) continue;
      if (s.playerId !== null || s.isBot) {
        used.add(s.voiceId);
      }
    }
    const available = VOICE_IDS.filter((id) => !used.has(id));
    const pool = available.length > 0 ? available : VOICE_IDS;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  addHuman(
    name: string,
    gender: Gender,
    socket: PeerSocketLike,
    preferredSeat?: Seat,
    voiceId?: VoiceId,
  ): { seat: Seat; playerId: string } {
    if (this.status !== 'WAITING') {
      throw new RoomAdmissionError('ROOM_IN_GAME', '该房间正在对局中，无法中途加入');
    }

    let targetSeat: Seat | null = null;
    if (preferredSeat !== undefined) {
      const slot = this.seats[preferredSeat];
      if (!slot.isBot && slot.playerId === null) {
        targetSeat = preferredSeat;
      }
    }
    if (targetSeat === null) {
      for (const s of this.seats) {
        if (!s.isBot && s.playerId === null) {
          targetSeat = s.seat;
          break;
        }
      }
    }
    if (targetSeat === null) {
      // 如果有空余机器位，在等待阶段优先替掉一个机器人让真人入座
      for (let i = 3; i >= 0; i--) {
        if (this.seats[i].isBot) {
          targetSeat = i as Seat;
          break;
        }
      }
    }
    if (targetSeat === null) {
      throw new RoomAdmissionError('ROOM_FULL', '房间人数已满（4/4）');
    }

    const hadHumanBefore = this.hasHumans();
    const playerId = generateUuid();
    const slot = this.seats[targetSeat];
    this.clearDisconnectTimer(slot);
    const resolvedVoice: VoiceId = voiceId ?? (gender === 'female' ? 'female' : 'male');
    slot.playerId = playerId;
    slot.name = name || `牌友${targetSeat + 1}`;
    slot.gender = voiceIdToGender(resolvedVoice);
    slot.voiceId = resolvedVoice;
    slot.isBot = false;
    slot.isOnline = true;
    slot.isReady = !hadHumanBefore; // 房主默认准备
    slot.autoBot = false;
    slot.score = INITIAL_PLAYER_SCORE;
    slot.socket = socket;

    if (!hadHumanBefore) {
      this.hostSeat = targetSeat;
    }

    sendMsg(socket, { type: 'ROOM_JOINED', roomId: this.roomId, playerId, seat: targetSeat });
    this.broadcastRoomState();
    this.onChanged?.();
    return { seat: targetSeat, playerId };
  }

  reconnect(playerId: string, socket: PeerSocketLike): Seat {
    const slot = this.seats.find((s) => s.playerId === playerId && !s.isBot);
    if (!slot) {
      throw new RoomAdmissionError('RECONNECT_EXPIRED', '原座位已失效，请重新加入');
    }
    this.clearDisconnectTimer(slot);
    if (slot.socket && slot.socket !== socket) {
      try {
        slot.socket.close(4000, 'Replaced by reconnect');
      } catch {
        // ignore
      }
    }
    slot.socket = socket;
    slot.isOnline = true;
    slot.autoBot = false;

    if (this.engine) {
      const ep = this.engine.players[slot.seat];
      ep.isOnline = true;
      ep.autoBot = false;
    }

    sendMsg(socket, { type: 'ROOM_JOINED', roomId: this.roomId, playerId, seat: slot.seat });
    this.broadcastRoomState();
    if (this.engine) {
      this.broadcastGameState();
    }
    this.onChanged?.();
    return slot.seat;
  }

  handleDisconnect(playerId: string, socket: PeerSocketLike): void {
    const slot = this.seats.find((s) => s.playerId === playerId && !s.isBot);
    if (!slot || (slot.socket && slot.socket !== socket)) return;
    slot.socket = null;
    slot.isOnline = false;
    if (this.engine) {
      this.engine.players[slot.seat].isOnline = false;
    }

    this.broadcastRoomState();
    if (this.engine) this.broadcastGameState();

    this.clearDisconnectTimer(slot);
    if (this.disconnectGraceMs > 0) {
      slot.disconnectTimer = setTimeout(() => {
        slot.disconnectTimer = null;
        if (this.disposed || slot.isOnline) return;
        if (this.status === 'WAITING') {
          this.removeHumanFromWaiting(slot);
        } else if (this.engine && !this.hasReachedRoundLimit() && !this.isMultiplayerHumanRoom()) {
          // 仅单人离线局掉线可切换托管；多人真人局绝不开启 AI 托管（避免不公平优势），改由倒计时超时随机出牌兜底
          slot.autoBot = true;
          this.engine.players[slot.seat].autoBot = true;
          this.broadcastGameState();
          this.scheduleBotIfNeeded();
        }
      }, this.disconnectGraceMs);
    }
    this.onChanged?.();
  }

  leave(playerId: string, socket?: PeerSocketLike): void {
    const slot = this.seats.find((s) => s.playerId === playerId && !s.isBot);
    if (!slot || (socket && slot.socket && slot.socket !== socket)) return;
    this.clearDisconnectTimer(slot);

    if (this.status === 'WAITING') {
      this.removeHumanFromWaiting(slot);
      return;
    }

    // 对局中主动离开：若无人在线，直接结束清理；多人真人局不开 AI 托管，由倒计时超时随机扔牌维持流畅
    slot.socket = null;
    slot.isOnline = false;
    const matchFinished = this.hasReachedRoundLimit();
    if (matchFinished) slot.playerId = null;
    const allowBotTakeover = !matchFinished && !this.isMultiplayerHumanRoom();
    if (allowBotTakeover) {
      slot.autoBot = true;
    }
    if (this.engine) {
      this.engine.players[slot.seat].isOnline = false;
      if (allowBotTakeover) {
        this.engine.players[slot.seat].autoBot = true;
      }
    }

    if (!matchFinished && !this.hasOnlineHumans()) {
      this.clearAllTimers();
      this.status = 'WAITING';
      this.engine = null;
    } else {
      this.broadcastRoomState();
      if (this.engine) {
        this.broadcastGameState();
        this.scheduleBotIfNeeded();
      }
    }
    this.onChanged?.();
  }

  private removeHumanFromWaiting(slot: SeatSlot): void {
    slot.playerId = null;
    slot.name = '';
    slot.isBot = false;
    slot.isOnline = false;
    slot.isReady = false;
    slot.autoBot = false;
    slot.socket = null;

    if (slot.seat === this.hostSeat) {
      const nextHuman = this.seats.find((s) => !s.isBot && s.playerId !== null);
      if (nextHuman) {
        this.hostSeat = nextHuman.seat;
        nextHuman.isReady = true;
      }
    }

    this.broadcastRoomState();
    this.onChanged?.();
  }

  private pickUniqueRandomPersonality(targetSeat: Seat): BotPersonalityProfile {
    const used: BotArchetype[] = [];
    for (const s of this.seats) {
      if (s.seat === targetSeat) continue;
      if (s.isBot && s.botPersonality) {
        used.push(s.botPersonality.archetype);
      }
    }
    return generateRandomBotPersonality({ excludeArchetypes: used });
  }

  fillEmptySeatsWithBots(): void {
    for (const s of this.seats) {
      if (s.playerId === null && !s.isBot) {
        const botVoice = this.pickUniqueRandomVoice(s.seat);
        s.isBot = true;
        s.playerId = `bot-${this.roomId}-${s.seat}`;
        s.name = SEAT_DEFAULT_BOT_NAMES[s.seat];
        s.voiceId = botVoice;
        s.gender = voiceIdToGender(botVoice);
        s.botPersonality = this.pickUniqueRandomPersonality(s.seat);
        s.isOnline = true;
        s.isReady = true;
        s.autoBot = false;
        s.score = INITIAL_PLAYER_SCORE;
      }
    }
    this.broadcastRoomState();
    this.onChanged?.();
  }

  setSeatBot(actorSeat: Seat, targetSeat: Seat, isBot: boolean): void {
    if (this.status !== 'WAITING') {
      throw new RuleError('ROOM_IN_GAME', '对局开始后不可增删机器人');
    }
    if (actorSeat !== this.hostSeat) {
      throw new RuleError('HOST_ONLY', '仅房主可管理机器人座位');
    }
    const slot = this.seats[targetSeat];
    if (isBot) {
      if (!slot.isBot && slot.playerId !== null) {
        throw new RuleError('SEAT_OCCUPIED', '该座位已有真人玩家');
      }
      const botVoice = this.pickUniqueRandomVoice(targetSeat);
      slot.isBot = true;
      slot.playerId = `bot-${this.roomId}-${targetSeat}`;
      slot.name = SEAT_DEFAULT_BOT_NAMES[targetSeat];
      slot.voiceId = botVoice;
      slot.gender = voiceIdToGender(botVoice);
      slot.botPersonality = this.pickUniqueRandomPersonality(targetSeat);
      slot.isOnline = true;
      slot.isReady = true;
      slot.score = INITIAL_PLAYER_SCORE;
    } else {
      if (!slot.isBot) return;
      slot.isBot = false;
      slot.playerId = null;
      slot.name = '';
      slot.botPersonality = undefined;
      slot.isOnline = false;
      slot.isReady = false;
    }
    this.broadcastRoomState();
    this.onChanged?.();
  }

  swapSeat(actorSeat: Seat, targetSeat: Seat): void {
    if (this.status !== 'WAITING') {
      throw new RuleError('ROOM_IN_GAME', '对局开始后不可换座');
    }
    if (actorSeat === targetSeat) return;
    const from = this.seats[actorSeat];
    const to = this.seats[targetSeat];
    if (!to.isBot && to.playerId !== null) {
      throw new RuleError('SEAT_OCCUPIED', '目标座位已有其他真人玩家');
    }

    // 交换两个座位的全部玩家属性
    const snapshot = { ...from };
    Object.assign(from, {
      playerId: to.playerId,
      name: to.name,
      gender: to.gender,
      voiceId: to.voiceId,
      botPersonality: to.botPersonality,
      isBot: to.isBot,
      isOnline: to.isOnline,
      isReady: to.isReady,
      autoBot: to.autoBot,
      score: to.score,
      socket: to.socket,
      disconnectTimer: to.disconnectTimer,
    });
    Object.assign(to, {
      playerId: snapshot.playerId,
      name: snapshot.name,
      gender: snapshot.gender,
      voiceId: snapshot.voiceId,
      botPersonality: snapshot.botPersonality,
      isBot: snapshot.isBot,
      isOnline: snapshot.isOnline,
      isReady: snapshot.isReady,
      autoBot: snapshot.autoBot,
      score: snapshot.score,
      socket: snapshot.socket,
      disconnectTimer: snapshot.disconnectTimer,
    });

    if (from.isBot) from.name = SEAT_DEFAULT_BOT_NAMES[from.seat];
    if (to.isBot) to.name = SEAT_DEFAULT_BOT_NAMES[to.seat];

    if (this.hostSeat === actorSeat) {
      this.hostSeat = targetSeat;
    }

    if (to.socket && to.playerId) {
      sendMsg(to.socket, {
        type: 'ROOM_JOINED',
        roomId: this.roomId,
        playerId: to.playerId,
        seat: targetSeat,
      });
    }
    this.broadcastRoomState();
    this.onChanged?.();
  }

  setReady(actorSeat: Seat, ready: boolean): void {
    if (this.status !== 'WAITING') return;
    this.seats[actorSeat].isReady = ready;
    this.broadcastRoomState();
  }

  setBotLevel(actorSeat: Seat, level: BotLevel): void {
    if (actorSeat !== this.hostSeat) {
      throw new RuleError('HOST_ONLY', '仅房主可调整机器人难度');
    }
    this.botLevel = level;
    this.broadcastRoomState();
    if (this.engine) this.broadcastGameState();
  }

  setTurnTimers(
    actorSeat: Seat,
    opts: { discardTimeoutSec?: DiscardTimeoutSec; askingTimeoutSec?: AskingTimeoutSec },
  ): void {
    if (this.status !== 'WAITING') {
      throw new RuleError('ROOM_IN_GAME', '对局开始后不可修改决策倒计时');
    }
    if (actorSeat !== this.hostSeat) {
      throw new RuleError('HOST_ONLY', '仅房主可调整决策倒计时');
    }
    if (opts.discardTimeoutSec !== undefined) {
      if (!isValidDiscardTimeoutSec(opts.discardTimeoutSec)) {
        throw new RuleError('INVALID_TIMER', '出牌限时仅支持 10 / 15 / 20 秒');
      }
      this.discardTimeoutSec = opts.discardTimeoutSec;
      this.discardTimeoutMs = opts.discardTimeoutSec * 1000;
    }
    if (opts.askingTimeoutSec !== undefined) {
      if (!isValidAskingTimeoutSec(opts.askingTimeoutSec)) {
        throw new RuleError('INVALID_TIMER', '事件决策限时仅支持 5 / 7 / 10 秒');
      }
      this.askingTimeoutSec = opts.askingTimeoutSec;
      this.askingTimeoutMs = opts.askingTimeoutSec * 1000;
    }
    this.broadcastRoomState();
  }

  setRoundLimit(actorSeat: Seat, roundLimit: RoundLimit): void {
    if (this.status !== 'WAITING') {
      throw new RuleError('ROOM_IN_GAME', '对局开始后不可修改局数');
    }
    if (actorSeat !== this.hostSeat) {
      throw new RuleError('HOST_ONLY', '仅房主可调整局数');
    }
    if (!isValidRoundLimit(roundLimit)) {
      throw new RuleError('INVALID_ROUND_LIMIT', '局数仅支持 10 局、20 局、40 局或无限');
    }
    this.roundLimit = roundLimit;
    this.broadcastRoomState();
  }

  setScoreCap(actorSeat: Seat, scoreCap: ScoreCap): void {
    if (this.status !== 'WAITING') {
      throw new RuleError('ROOM_IN_GAME', '对局开始后不可修改番数封顶');
    }
    if (actorSeat !== this.hostSeat) {
      throw new RuleError('HOST_ONLY', '仅房主可调整番数封顶');
    }
    if (!isValidScoreCap(scoreCap)) {
      throw new RuleError('INVALID_SCORE_CAP', '番数封顶仅支持 16 倍、32 倍或不限');
    }
    this.scoreCap = scoreCap;
    this.broadcastRoomState();
  }

  private hasReachedRoundLimit(): boolean {
    return this.status === 'FINISHED' && this.roundLimit !== 'unlimited'
      && this.roundNumber >= this.roundLimit;
  }

  private isMultiplayerHumanRoom(): boolean {
    let humans = 0;
    for (const s of this.seats) {
      if (!s.isBot && s.playerId !== null) humans++;
    }
    return humans >= 2;
  }

  setAutoBot(actorSeat: Seat, enabled: boolean): void {
    // 非纯人机单机模式（>= 2 位真人）全面禁止 AI 托管，防止借机器人代打获得不公平优势
    if (enabled && this.isMultiplayerHumanRoom()) {
      throw new RuleError('AUTO_BOT_FORBIDDEN_MULTIPLAYER', '多人真人对局禁止开启托管');
    }
    const slot = this.seats[actorSeat];
    slot.autoBot = enabled;
    if (this.engine) {
      this.engine.players[actorSeat].autoBot = enabled;
      this.broadcastGameState();
      if (enabled) this.scheduleBotIfNeeded();
    }
  }

  setPaused(actorSeat: Seat, paused: boolean): void {
    if (!this.engine || this.engine.phase === 'FINISHED') {
      throw new RuleError('GAME_NOT_ACTIVE', '当前对局未在进行中');
    }
    if (!this.isMultiplayerHumanRoom()) {
      throw new RuleError('PAUSE_MULTIPLAYER_ONLY', '仅多人真人对局支持暂停');
    }
    if (paused) {
      if (this.pausedBy !== null) return;
      this.pausedTurnRemainingMs =
        this.turnDeadlineAt !== null ? Math.max(1000, this.turnDeadlineAt - Date.now()) : null;
      this.clearBotTimer();
      this.clearTurnTimer();
      this.pausedBy = {
        seat: actorSeat,
        name: this.seats[actorSeat].name || `玩家${actorSeat + 1}`,
        pausedAt: Date.now(),
      };
      this.broadcastGameState();
      return;
    }

    // 暂停后牌桌内任意真人玩家均可点击继续恢复对局
    if (this.pausedBy === null) return;
    const savedRemaining = this.pausedTurnRemainingMs;
    this.pausedBy = null;
    this.pausedTurnRemainingMs = null;
    this.scheduleTurnTimerIfNeeded(savedRemaining ?? undefined);
    this.broadcastGameState();
    this.scheduleBotIfNeeded();
  }

  relayVoiceFrame(actorSeat: Seat, seq: number, sampleRate: number, data: string): void {
    if (!this.isMultiplayerHumanRoom() && !this.hasOnlineHumans()) return;
    if (!data || data.length > 6000) return;
    const msg: ServerMessage = {
      type: 'VOICE_FRAME',
      fromSeat: actorSeat,
      seq,
      sampleRate,
      data,
    };
    for (const s of this.seats) {
      if (s.seat !== actorSeat && !s.isBot && s.socket) {
        sendMsg(s.socket, msg);
      }
    }
  }

  relayVoiceState(actorSeat: Seat, talking: boolean): void {
    const msg: ServerMessage = {
      type: 'VOICE_STATE',
      fromSeat: actorSeat,
      talking,
    };
    for (const s of this.seats) {
      if (s.seat !== actorSeat && !s.isBot && s.socket) {
        sendMsg(s.socket, msg);
      }
    }
  }

  toggleDebugOpenHands(actorSeat: Seat, enabled: boolean): void {
    // 联机防作弊：只要牌桌上有 >= 2 位真人玩家，严禁任何人（包括房主）开启明牌透视！
    const humanCount = this.seats.filter((s) => !s.isBot && s.playerId !== null).length;
    if (humanCount >= 2) {
      throw new RuleError('DEBUG_FORBIDDEN_MULTIPLAYER', '多人联机对局严禁开启明牌透视');
    }
    if (!this.debugMode && actorSeat !== this.hostSeat) {
      throw new RuleError('DEBUG_NOT_ENABLED', '当前房间未开启调试视角');
    }
    this.debugOpenHands = enabled;
    if (this.engine) this.broadcastGameState();
  }

  startGame(actorSeat: Seat, seed?: number): void {
    if (this.status !== 'WAITING') {
      throw new RuleError('ALREADY_STARTED', '对局已经开始');
    }
    if (actorSeat !== this.hostSeat) {
      throw new RuleError('HOST_ONLY', '仅房主可点击开始对局');
    }

    for (const s of this.seats) {
      if (s.playerId === null && !s.isBot) {
        throw new RuleError('NOT_ENOUGH_PLAYERS', '需要满 4 人（或补齐机器人）才能开局');
      }
      if (!s.isBot && s.seat !== this.hostSeat && !s.isReady) {
        throw new RuleError('NOT_ALL_READY', `还有牌友（${s.name}）尚未准备`);
      }
    }

    this.roundNumber = 1;
    this.nextBanker = 0;
    this.beginRound(seed);
  }

  nextRound(actorSeat: Seat, seed?: number): void {
    if (!this.engine || this.engine.phase !== 'FINISHED') {
      throw new RuleError('ROUND_NOT_FINISHED', '当前局尚未结束');
    }
    if (this.hasReachedRoundLimit()) {
      throw new RuleError('ROUND_LIMIT_REACHED', '已达到设定局数，本场牌局结束');
    }
    this.seats[actorSeat].isReady = true;
    this.engine.players[actorSeat].isReady = true;

    // 机器人与托管玩家自动准备下一局
    for (const s of this.seats) {
      if (s.isBot || s.autoBot || !s.isOnline) {
        s.isReady = true;
        this.engine.players[s.seat].isReady = true;
      }
    }

    const allReady = this.seats.every((s) => s.isReady);
    if (allReady) {
      this.roundNumber += 1;
      this.beginRound(seed);
    } else {
      this.broadcastGameState();
    }
  }

  private beginRound(seed?: number): void {
    this.clearAllTimers();
    this.voteDissolve = null;
    this.pausedBy = null;
    this.pausedTurnRemainingMs = null;
    this.status = 'IN_GAME';

    const seedInfos = this.seats.map((s) => ({
      playerId: s.playerId,
      name: s.name || SEAT_DEFAULT_BOT_NAMES[s.seat],
      gender: s.gender,
      voiceId: s.voiceId,
      botPersonality: s.botPersonality,
      isBot: s.isBot,
      isOnline: s.isOnline,
      score: s.score,
    })) as [SeatSeedInfo, SeatSeedInfo, SeatSeedInfo, SeatSeedInfo];

    this.engine = createRoundState(seedInfos, {
      banker: this.nextBanker,
      roundNumber: this.roundNumber,
      scoreCap: this.scoreCap,
      seed,
    });
    const isMulti = this.isMultiplayerHumanRoom();
    for (const s of this.seats) {
      if (isMulti) s.autoBot = false;
      this.engine.players[s.seat].autoBot = s.autoBot;
    }
    this.openingGraceUntil = this.botDelayMs >= 100 ? Date.now() + 4250 : 0;

    this.broadcastRoomState();
    this.afterStateAdvanced();
    this.onChanged?.();
  }

  handleGameAction(actorSeat: Seat, action: GameAction): void {
    if (!this.engine) {
      throw new RuleError('GAME_NOT_ACTIVE', '对局尚未开始');
    }
    if (this.pausedBy !== null) {
      throw new RuleError('GAME_PAUSED', '对局已暂停，请先点击继续对局');
    }
    applyGameAction(this.engine, actorSeat, action);
    // 人类玩家已提交本局首个有效操作，说明客户端开局发牌仪式已结束，立刻解除开局缓冲避免误卡下家机器人
    this.openingGraceUntil = 0;
    this.afterStateAdvanced();
  }

  proposeDissolve(actorSeat: Seat): void {
    if (!this.engine || this.engine.phase === 'FINISHED') {
      throw new RuleError('GAME_NOT_ACTIVE', '当前无需投票解散');
    }
    if (this.voteDissolve) {
      throw new RuleError('VOTE_IN_PROGRESS', '已有解散投票正在进行');
    }

    const agreed: Seat[] = [actorSeat];
    // 机器人与离线托管自动同意
    for (const s of this.seats) {
      if (s.seat !== actorSeat && (s.isBot || !s.isOnline)) {
        agreed.push(s.seat);
      }
    }

    if (agreed.length >= 3) {
      this.dissolveBackToWaiting('全员同意解散牌局');
      return;
    }

    this.voteDissolve = {
      initiatorSeat: actorSeat,
      agreedSeats: agreed,
      deadlineMs: Date.now() + this.voteTimeoutMs,
    };
    this.broadcastGameState();

    this.voteTimer = setTimeout(() => {
      this.voteTimer = null;
      if (!this.disposed && this.voteDissolve) {
        this.dissolveBackToWaiting('解散投票超时自动通过');
      }
    }, this.voteTimeoutMs);
  }

  voteForDissolve(actorSeat: Seat, agree: boolean): void {
    if (!this.voteDissolve) return;
    if (!agree) {
      this.clearVoteTimer();
      this.voteDissolve = null;
      this.broadcastGameState();
      return;
    }
    if (!this.voteDissolve.agreedSeats.includes(actorSeat)) {
      this.voteDissolve.agreedSeats.push(actorSeat);
    }
    if (this.voteDissolve.agreedSeats.length >= 3) {
      this.dissolveBackToWaiting('投票通过，牌局已解散');
      return;
    }
    this.broadcastGameState();
  }

  private dissolveBackToWaiting(reason: string): void {
    this.clearAllTimers();
    this.voteDissolve = null;
    this.pausedBy = null;
    this.pausedTurnRemainingMs = null;
    this.engine = null;
    this.status = 'WAITING';
    for (const s of this.seats) {
      s.isReady = s.isBot || s.seat === this.hostSeat;
    }
    this.broadcastRoomState();
    for (const s of this.seats) {
      if (s.socket) {
        sendMsg(s.socket, {
          type: 'ACTION_ERROR',
          code: 'DISSOLVED',
          message: reason,
        });
      }
    }
    this.onChanged?.();
  }

  private afterStateAdvanced(): void {
    if (!this.engine) return;
    this.clearBotTimer();
    this.clearTurnTimer();

    if (this.engine.phase === 'FINISHED') {
      this.status = 'FINISHED';
      if (this.hasReachedRoundLimit()) {
        this.clearVoteTimer();
        this.voteDissolve = null;
      }
      const settlement = this.engine.settlement;
      if (settlement) {
        this.nextBanker = settlement.nextBankerSeat;
        for (let i = 0; i < 4; i++) {
          this.seats[i].score = settlement.totalScores[i];
          this.seats[i].isReady = false;
        }
        const names = this.seats.map((s) => s.name) as [string, string, string, string];
        const isBots = this.seats.map((s) => s.isBot) as [boolean, boolean, boolean, boolean];
        this.historySink?.recordRound(this.roomId, settlement, names, isBots);
      }
      this.broadcastRoomState();
      this.broadcastGameState();
      this.onChanged?.();
      return;
    }

    this.scheduleTurnTimerIfNeeded();
    this.broadcastGameState();
    this.scheduleBotIfNeeded();
  }

  private isPureSingleHumanOffline(): boolean {
    let humans = 0;
    for (const s of this.seats) {
      if (!s.isBot && s.playerId !== null) humans++;
    }
    return humans <= 1;
  }

  private scheduleTurnTimerIfNeeded(overrideTimeoutMs?: number): void {
    if (!this.engine || this.engine.phase === 'FINISHED') return;
    if (this.pausedBy !== null) return;
    // 单人离线局不开启倒计时催促，多人联机才启用限时
    if (this.isPureSingleHumanOffline()) return;

    const baseTimeoutMs =
      overrideTimeoutMs !== undefined
        ? overrideTimeoutMs
        : this.engine.phase === 'ASKING'
          ? this.askingTimeoutMs
          : this.discardTimeoutMs;
    if (baseTimeoutMs <= 0) return;

    // 如果当前只剩机器人待行动，无需开启人类倒计时
    if (!this.hasPendingHumanAction()) return;

    // 首轮人类坐庄时补齐开局掷骰发牌仪式耗时，确保玩家拿到完整倒计时
    const introExtraMs =
      overrideTimeoutMs === undefined && this.openingGraceUntil > 0
        ? Math.max(0, this.openingGraceUntil - Date.now())
        : 0;
    const timeoutMs = baseTimeoutMs + introExtraMs;

    this.turnDeadlineAt = Date.now() + timeoutMs;
    this.turnTimer = setTimeout(() => {
      this.turnTimer = null;
      this.turnDeadlineAt = null;
      if (this.disposed || this.pausedBy !== null || !this.engine || this.engine.phase === 'FINISHED') return;
      if (applyTimeoutFallback(this.engine)) {
        this.afterStateAdvanced();
      }
    }, timeoutMs);
  }

  private hasPendingHumanAction(): boolean {
    if (!this.engine) return false;
    if (this.engine.phase === 'PLAYING') {
      const s = this.seats[this.engine.turn];
      return !s.isBot && !s.autoBot;
    }
    if (this.engine.phase === 'ASKING' && this.engine.pendingAsking) {
      for (const entry of this.engine.pendingAsking.entries.values()) {
        if (entry.decision !== 'pending') continue;
        const s = this.seats[entry.seat];
        if (!s.isBot && !s.autoBot) return true;
      }
    }
    return false;
  }

  private findNextBotActionSeat(): Seat | null {
    if (!this.engine || this.engine.phase === 'FINISHED') return null;

    if (this.engine.phase === 'ASKING' && this.engine.pendingAsking) {
      for (const entry of this.engine.pendingAsking.entries.values()) {
        if (entry.decision !== 'pending') continue;
        const slot = this.seats[entry.seat];
        if (slot.isBot || slot.autoBot) {
          return entry.seat;
        }
      }
      return null;
    }

    if (this.engine.phase === 'PLAYING') {
      const slot = this.seats[this.engine.turn];
      if (slot.isBot || slot.autoBot) {
        return this.engine.turn;
      }
    }

    return null;
  }

  private scheduleBotIfNeeded(): void {
    if (this.disposed || this.pausedBy !== null || !this.engine || this.engine.phase === 'FINISHED') return;
    const botSeat = this.findNextBotActionSeat();
    if (botSeat === null) return;

    this.clearBotTimer();
    const runStep = () => {
      this.botTimer = null;
      if (this.disposed || !this.engine || this.engine.phase === 'FINISHED') return;
      const targetSeat = this.findNextBotActionSeat();
      if (targetSeat === null) return;

      const view = this.buildViewFor(targetSeat);
      const action = decideBotAction(view, this.botLevel);
      if (!action) return;

      try {
        applyGameAction(this.engine, targetSeat, action);
        this.afterStateAdvanced();
      } catch {
        // 兜底安全策略
        if (applyTimeoutFallback(this.engine)) {
          this.afterStateAdvanced();
        }
      }
    };

    if (this.botDelayMs <= 0) {
      runStep();
    } else {
      // 在原有节奏基础上叠加 0.3~0.6s 拟人随机思考停顿：
      // PLAYING 出牌约 750~1050ms，ASKING 碰/杠/过约 600~900ms
      // 若刚开局，额外等待开局掷骰子+起手发牌+翻百搭仪式完成（约 4.9s）
      const isAsking = this.engine.phase === 'ASKING';
      const botStats = this.seats[botSeat]?.botPersonality?.stats;
      // 性格微调思考节拍：快攻/激进出牌稍爽快，沉稳防守略多停顿思考（仅真实对局生效）
      const paceDelta =
        this.botDelayMs >= 100 && botStats
          ? Math.round((botStats.caution - botStats.tempo) * 1.6)
          : 0;
      const base = Math.max(
        this.botDelayMs >= 100 ? 450 : 1,
        (isAsking ? Math.round(this.botDelayMs * 0.8) : this.botDelayMs) + paceDelta,
      );
      const jitter =
        this.botDelayJitterMs > 0
          ? Math.floor(Math.random() * (this.botDelayJitterMs + 1))
          : 0;
      const openingGrace =
        this.openingGraceUntil > 0 ? Math.max(0, this.openingGraceUntil - Date.now()) : 0;
      if (openingGrace === 0) {
        this.openingGraceUntil = 0;
      }
      this.botTimer = setTimeout(runStep, base + jitter + openingGrace);
    }
  }

  private buildRoomStateFor(viewerSeat: Seat): RoomStateView {
    const seats = this.seats.map((s) => ({
      seat: s.seat,
      occupied: s.playerId !== null || s.isBot,
      name: s.name,
      gender: s.gender,
      voiceId: s.voiceId,
      botPersonality: s.botPersonality,
      isBot: s.isBot,
      isOnline: s.isOnline,
      isReady: s.isReady,
      isHost: s.seat === this.hostSeat,
      score: s.score,
    })) as [RoomSeatInfo, RoomSeatInfo, RoomSeatInfo, RoomSeatInfo];

    return {
      roomId: this.roomId,
      status: this.status,
      hostSeat: this.hostSeat,
      mySeat: viewerSeat,
      roundNumber: this.roundNumber,
      roundLimit: this.roundLimit,
      scoreCap: this.scoreCap,
      botLevel: this.botLevel,
      discardTimeoutSec: this.discardTimeoutSec,
      askingTimeoutSec: this.askingTimeoutSec,
      debugMode: this.debugMode,
      seats,
    };
  }

  private buildViewFor(viewerSeat: Seat): PlayerView {
    if (!this.engine) {
      throw new Error('Engine not initialized');
    }
    const remainingMs =
      this.pausedBy !== null
        ? this.pausedTurnRemainingMs
        : this.turnDeadlineAt !== null
          ? Math.max(0, this.turnDeadlineAt - Date.now())
          : null;
    return getPlayerView(this.engine, viewerSeat, {
      roomId: this.roomId,
      botLevel: this.botLevel,
      remainingMs,
      pausedBy: this.pausedBy ? { ...this.pausedBy } : null,
      voteDissolve: this.voteDissolve ? { ...this.voteDissolve, agreedSeats: [...this.voteDissolve.agreedSeats] } : null,
      debugOpenHands: this.debugOpenHands,
    });
  }

  broadcastRoomState(): void {
    for (const s of this.seats) {
      if (!s.isBot && s.socket) {
        sendMsg(s.socket, {
          type: 'ROOM_STATE',
          room: this.buildRoomStateFor(s.seat),
        });
      }
    }
  }

  broadcastGameState(): void {
    if (!this.engine) return;
    for (const s of this.seats) {
      if (!s.isBot && s.socket) {
        sendMsg(s.socket, {
          type: 'GAME_STATE',
          view: this.buildViewFor(s.seat),
        });
      }
    }
  }

  private clearBotTimer(): void {
    if (this.botTimer !== null) {
      clearTimeout(this.botTimer);
      this.botTimer = null;
    }
  }

  private clearTurnTimer(): void {
    if (this.turnTimer !== null) {
      clearTimeout(this.turnTimer);
      this.turnTimer = null;
    }
    this.turnDeadlineAt = null;
  }

  private clearVoteTimer(): void {
    if (this.voteTimer !== null) {
      clearTimeout(this.voteTimer);
      this.voteTimer = null;
    }
  }

  private clearDisconnectTimer(slot: SeatSlot): void {
    if (slot.disconnectTimer !== null) {
      clearTimeout(slot.disconnectTimer);
      slot.disconnectTimer = null;
    }
  }

  private clearAllTimers(): void {
    this.clearBotTimer();
    this.clearTurnTimer();
    this.clearVoteTimer();
    this.openingGraceUntil = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.clearAllTimers();
    for (const s of this.seats) {
      this.clearDisconnectTimer(s);
    }
  }
}
