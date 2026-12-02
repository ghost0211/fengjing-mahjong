import type { BotLevel, RoomSummary, RoundLimit, ScoreCap } from '@fengjing/protocol';
import {
  MahjongRoom,
  type RoomHistorySink,
  type RoomTimingOptions,
} from './room.js';

export interface RoomManagerOptions extends RoomTimingOptions {
  historySink?: RoomHistorySink;
  onRoomsChanged?: (rooms: RoomSummary[]) => void;
}

export class RoomManager {
  private readonly rooms = new Map<string, MahjongRoom>();
  private readonly options: RoomManagerOptions;

  constructor(options: RoomManagerOptions = {}) {
    this.options = options;
  }

  private generateRoomId(): string {
    for (let i = 0; i < 1000; i++) {
      const id = String(Math.floor(100000 + Math.random() * 900000));
      if (!this.rooms.has(id)) return id;
    }
    return String(Date.now()).slice(-6);
  }

  createRoom(opts: {
    botLevel?: BotLevel;
    debugMode?: boolean;
    roundLimit?: RoundLimit;
    scoreCap?: ScoreCap;
  } = {}): MahjongRoom {
    const id = this.generateRoomId();
    const room = new MahjongRoom(id, {
      botLevel: opts.botLevel,
      debugMode: opts.debugMode,
      roundLimit: opts.roundLimit,
      scoreCap: opts.scoreCap,
      botDelayMs: this.options.botDelayMs,
      botDelayJitterMs: this.options.botDelayJitterMs,
      discardTimeoutMs: this.options.discardTimeoutMs,
      askingTimeoutMs: this.options.askingTimeoutMs,
      disconnectGraceMs: this.options.disconnectGraceMs,
      voteTimeoutMs: this.options.voteTimeoutMs,
      historySink: this.options.historySink,
      onChanged: () => this.notifyChanged(),
    });
    this.rooms.set(id, room);
    this.notifyChanged();
    return room;
  }

  getRoom(roomId: string): MahjongRoom | undefined {
    return this.rooms.get(roomId);
  }

  listRooms(): RoomSummary[] {
    const list: RoomSummary[] = [];
    for (const room of this.rooms.values()) {
      list.push(room.getSummary());
    }
    return list;
  }

  pruneIfEmpty(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    if (!room.hasHumans()) {
      room.dispose();
      this.rooms.delete(roomId);
      this.notifyChanged();
    }
  }

  disposeAll(): void {
    for (const room of this.rooms.values()) {
      room.dispose();
    }
    this.rooms.clear();
    this.notifyChanged();
  }

  private notifyChanged(): void {
    this.options.onRoomsChanged?.(this.listRooms());
  }
}
