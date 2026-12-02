import {
  isValidAskingTimeoutSec,
  isValidDiscardTimeoutSec,
  isValidRoundLimit,
  isValidScoreCap,
  isVoiceId,
  type BotLevel,
  type ClientMessage,
  type GameAction,
  type Gender,
  type RoomSummary,
  type RoundSettlement,
  type Seat,
  type ServerMessage,
  type Tile,
  type VoiceId,
} from '@fengjing/protocol';
import { RuleError } from './engine.js';
import {
  RoomAdmissionError,
  type PeerSocketLike,
  type RoomHistorySink,
  type RoomTimingOptions,
} from './room.js';
import { RoomManager } from './roomManager.js';

export interface LocalRoundRecordedEvent {
  roomId: string;
  settlement: RoundSettlement;
  names: [string, string, string, string];
  isBots: [boolean, boolean, boolean, boolean];
}

export interface LocalHostOptions extends RoomTimingOptions {
  onRoomsChanged?: (rooms: RoomSummary[]) => void;
  onRoundRecorded?: (event: LocalRoundRecordedEvent) => void;
}

interface PeerContext {
  socket: PeerSocketLike;
  roomId: string | null;
  playerId: string | null;
}

class HostMessageError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isSeat(v: unknown): v is Seat {
  return v === 0 || v === 1 || v === 2 || v === 3;
}

function isGender(v: unknown): v is Gender {
  return v === 'male' || v === 'female';
}

function isBotLevel(v: unknown): v is BotLevel {
  return v === 'casual' || v === 'standard' || v === 'master';
}

function sanitizeName(v: unknown): string {
  if (typeof v !== 'string') return '枫泾牌友';
  const cleaned = Array.from(v.trim()).slice(0, 14).join('');
  return cleaned || '枫泾牌友';
}

function parseGameAction(raw: unknown): GameAction {
  if (!isObj(raw) || typeof raw.type !== 'string') {
    throw new HostMessageError('INVALID_ACTION', '无效的游戏操作指令');
  }
  switch (raw.type) {
    case 'DISCARD':
    case 'AN_KONG':
    case 'BU_KONG': {
      if (typeof raw.tile !== 'number' || !Number.isInteger(raw.tile) || raw.tile < 0 || raw.tile > 33) {
        throw new HostMessageError('INVALID_TILE', '无效的牌面参数');
      }
      return { type: raw.type, tile: raw.tile as Tile };
    }
    case 'PONG':
    case 'MING_KONG':
    case 'WIN':
    case 'PASS':
      return { type: raw.type };
    default:
      throw new HostMessageError('INVALID_ACTION', `未知动作类型: ${raw.type}`);
  }
}

function sendMsg(socket: PeerSocketLike, msg: ServerMessage): void {
  if (socket.readyState === 1) {
    socket.send(JSON.stringify(msg));
  }
}

/**
 * 纯同构本地房主控制器：
 * 1. 纯离线单机模式（1 个本地 Peer + 3 规则机器人）
 * 2. 局域网房主模式（1 个本地 Peer + 最多 3 个经安卓/桌面局域网桥接入的远端 Peer）
 * 3. Node.js 独立服务端同样直接复用！
 */
export class LocalHostController {
  readonly roomManager: RoomManager;
  private readonly peers = new Map<string, PeerContext>();

  constructor(options: LocalHostOptions = {}) {
    const historySink: RoomHistorySink | undefined = options.onRoundRecorded
      ? {
          recordRound: (roomId, settlement, names, isBots) => {
            options.onRoundRecorded?.({ roomId, settlement, names, isBots });
          },
        }
      : undefined;

    this.roomManager = new RoomManager({
      historySink,
      botDelayMs: options.botDelayMs ?? 750,
      botDelayJitterMs: options.botDelayJitterMs,
      discardTimeoutMs: options.discardTimeoutMs ?? 10_000,
      askingTimeoutMs: options.askingTimeoutMs ?? 5_000,
      disconnectGraceMs: options.disconnectGraceMs ?? 20_000,
      voteTimeoutMs: options.voteTimeoutMs ?? 20_000,
      onRoomsChanged: options.onRoomsChanged,
    });
  }

  listRooms(): RoomSummary[] {
    return this.roomManager.listRooms();
  }

  connectPeer(peerId: string, socket: PeerSocketLike): void {
    const prev = this.peers.get(peerId);
    if (prev) this.disconnectPeer(peerId);
    this.peers.set(peerId, { socket, roomId: null, playerId: null });
    sendMsg(socket, { type: 'ROOMS_LIST', rooms: this.listRooms() });
  }

  disconnectPeer(peerId: string): void {
    const ctx = this.peers.get(peerId);
    if (!ctx) return;
    this.peers.delete(peerId);
    if (ctx.roomId && ctx.playerId) {
      const room = this.roomManager.getRoom(ctx.roomId);
      if (room) {
        room.handleDisconnect(ctx.playerId, ctx.socket);
        this.roomManager.pruneIfEmpty(ctx.roomId);
      }
    }
  }

  handleMessage(peerId: string, rawOrMsg: string | ClientMessage): void {
    const ctx = this.peers.get(peerId);
    if (!ctx || ctx.socket.readyState !== 1) return;

    let payload: unknown;
    if (typeof rawOrMsg === 'string') {
      try {
        payload = JSON.parse(rawOrMsg);
      } catch {
        sendMsg(ctx.socket, {
          type: 'ACTION_ERROR',
          code: 'INVALID_JSON',
          message: '消息格式错误',
        });
        return;
      }
    } else {
      payload = rawOrMsg;
    }

    try {
      if (!isObj(payload) || typeof payload.type !== 'string') {
        throw new HostMessageError('INVALID_MESSAGE', '消息结构无效');
      }
      const msg = payload as unknown as ClientMessage;

      if (msg.type === 'PING') {
        sendMsg(ctx.socket, {
          type: 'PONG',
          ts: typeof msg.ts === 'number' ? msg.ts : Date.now(),
          serverTs: Date.now(),
        });
        return;
      }

      const prevRoom = ctx.roomId ? this.roomManager.getRoom(ctx.roomId) : undefined;
      const curSeat = ctx.playerId
        ? prevRoom?.getSeatByPlayerId(ctx.playerId, ctx.socket) ?? null
        : null;

      if (msg.type === 'LEAVE_ROOM') {
        if (ctx.playerId && curSeat !== null && prevRoom) {
          prevRoom.leave(ctx.playerId, ctx.socket);
          this.roomManager.pruneIfEmpty(prevRoom.roomId);
        }
        ctx.roomId = null;
        ctx.playerId = null;
        sendMsg(ctx.socket, { type: 'ROOM_LEFT' });
        sendMsg(ctx.socket, { type: 'ROOMS_LIST', rooms: this.listRooms() });
        return;
      }

      if (
        msg.type === 'CREATE_ROOM' ||
        msg.type === 'JOIN_ROOM' ||
        msg.type === 'RECONNECT'
      ) {
        if (curSeat !== null) {
          throw new HostMessageError('ALREADY_IN_ROOM', '请先退出当前房间');
        }

        if (msg.type === 'CREATE_ROOM') {
          const name = sanitizeName(msg.playerName);
          const gender: Gender = isGender(msg.gender) ? msg.gender : 'male';
          const voiceId: VoiceId | undefined = isVoiceId(msg.voiceId) ? msg.voiceId : undefined;
          const botLevel: BotLevel = isBotLevel(msg.botLevel) ? msg.botLevel : 'master';
          const debugMode = Boolean(msg.debugMode);
          const fillBots = Boolean(msg.fillBots);
          const autoStart = Boolean(msg.autoStart);

          if (msg.roundLimit !== undefined && !isValidRoundLimit(msg.roundLimit)) {
            throw new HostMessageError('INVALID_ROUND_LIMIT', '局数仅支持 10 局、20 局、40 局或无限');
          }
          if (msg.scoreCap !== undefined && !isValidScoreCap(msg.scoreCap)) {
            throw new HostMessageError('INVALID_SCORE_CAP', '番数封顶仅支持 16 倍、32 倍或不限');
          }
          const room = this.roomManager.createRoom({
            botLevel,
            debugMode,
            roundLimit: msg.roundLimit,
            scoreCap: msg.scoreCap,
          });
          const joined = room.addHuman(name, gender, ctx.socket, 0, voiceId);
          if (fillBots) {
            room.fillEmptySeatsWithBots();
          }
          ctx.roomId = room.roomId;
          ctx.playerId = joined.playerId;
          if (autoStart && fillBots) {
            room.startGame(joined.seat);
          }
          return;
        }

        if (typeof msg.roomId !== 'string' || !/^\d{6}$/.test(msg.roomId)) {
          throw new HostMessageError('INVALID_ROOM_ID', '请输入 6 位数字房间号');
        }
        const room = this.roomManager.getRoom(msg.roomId);
        if (!room) {
          throw new HostMessageError('ROOM_NOT_FOUND', '房间不存在或已解散');
        }

        if (msg.type === 'RECONNECT' || (msg.type === 'JOIN_ROOM' && typeof msg.playerId === 'string' && msg.playerId.length > 0)) {
          const pid = msg.playerId!;
          if (!room.hasPlayerId(pid)) {
            throw new HostMessageError('RECONNECT_EXPIRED', '原座位已失效，请重新加入');
          }
          room.reconnect(pid, ctx.socket);
          ctx.roomId = room.roomId;
          ctx.playerId = pid;
          return;
        }

        const name = sanitizeName(msg.playerName);
        const gender: Gender = isGender(msg.gender) ? msg.gender : 'male';
        const voiceId: VoiceId | undefined = isVoiceId(msg.voiceId) ? msg.voiceId : undefined;
        const preferredSeat = isSeat(msg.preferredSeat) ? msg.preferredSeat : undefined;
        const joined = room.addHuman(name, gender, ctx.socket, preferredSeat, voiceId);
        ctx.roomId = room.roomId;
        ctx.playerId = joined.playerId;
        return;
      }

      if (!prevRoom || curSeat === null) {
        throw new HostMessageError('NOT_IN_ROOM', '请先创建或加入房间');
      }

      switch (msg.type) {
        case 'SET_SEAT_BOT':
          if (!isSeat(msg.seat) || typeof msg.isBot !== 'boolean') {
            throw new HostMessageError('INVALID_MESSAGE', '座位参数无效');
          }
          prevRoom.setSeatBot(curSeat, msg.seat, msg.isBot);
          break;
        case 'SWAP_SEAT':
          if (!isSeat(msg.targetSeat)) {
            throw new HostMessageError('INVALID_MESSAGE', '目标座位无效');
          }
          prevRoom.swapSeat(curSeat, msg.targetSeat);
          break;
        case 'SET_READY':
          prevRoom.setReady(curSeat, Boolean(msg.ready));
          break;
        case 'SET_BOT_LEVEL':
          if (!isBotLevel(msg.level)) {
            throw new HostMessageError('INVALID_MESSAGE', '机器人难度参数无效');
          }
          prevRoom.setBotLevel(curSeat, msg.level);
          break;
        case 'SET_TURN_TIMERS':
          prevRoom.setTurnTimers(curSeat, {
            discardTimeoutSec: isValidDiscardTimeoutSec(msg.discardTimeoutSec)
              ? msg.discardTimeoutSec
              : undefined,
            askingTimeoutSec: isValidAskingTimeoutSec(msg.askingTimeoutSec)
              ? msg.askingTimeoutSec
              : undefined,
          });
          break;
        case 'SET_ROUND_LIMIT':
          prevRoom.setRoundLimit(curSeat, msg.roundLimit);
          break;
        case 'SET_SCORE_CAP':
          prevRoom.setScoreCap(curSeat, msg.scoreCap);
          break;
        case 'START_GAME':
          prevRoom.startGame(curSeat);
          break;
        case 'NEXT_ROUND':
          prevRoom.nextRound(curSeat);
          break;
        case 'GAME_ACTION':
          prevRoom.handleGameAction(curSeat, parseGameAction(msg.action));
          break;
        case 'SET_AUTO_BOT':
          prevRoom.setAutoBot(curSeat, Boolean(msg.enabled));
          break;
        case 'SET_PAUSED':
          prevRoom.setPaused(curSeat, Boolean(msg.paused));
          break;
        case 'VOICE_FRAME':
          if (
            typeof msg.seq === 'number' &&
            typeof msg.sampleRate === 'number' &&
            typeof msg.data === 'string'
          ) {
            prevRoom.relayVoiceFrame(curSeat, msg.seq, msg.sampleRate, msg.data);
          }
          break;
        case 'VOICE_STATE':
          prevRoom.relayVoiceState(curSeat, Boolean(msg.talking));
          break;
        case 'TOGGLE_DEBUG_OPEN_HANDS':
          prevRoom.toggleDebugOpenHands(curSeat, Boolean(msg.enabled));
          break;
        case 'PROPOSE_DISSOLVE':
          prevRoom.proposeDissolve(curSeat);
          break;
        case 'VOTE_DISSOLVE':
          prevRoom.voteForDissolve(curSeat, Boolean(msg.agree));
          break;
        default:
          throw new HostMessageError('UNKNOWN_MESSAGE', '不支持的消息类型');
      }
    } catch (err) {
      if (
        err instanceof HostMessageError ||
        err instanceof RoomAdmissionError ||
        err instanceof RuleError
      ) {
        sendMsg(ctx.socket, {
          type: 'ACTION_ERROR',
          code: err.code,
          message: err.message,
        });
      } else {
        sendMsg(ctx.socket, {
          type: 'ACTION_ERROR',
          code: 'HOST_ERROR',
          message: '操作处理失败',
        });
      }
    }
  }

  dispose(): void {
    this.roomManager.disposeAll();
    this.peers.clear();
  }
}
