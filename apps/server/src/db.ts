import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { LocalRecordEntry, RoundSettlement } from '@fengjing/protocol';

export class MahjongDatabase {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS round_records (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        round_number INTEGER NOT NULL,
        timestamp INTEGER NOT NULL,
        is_draw INTEGER NOT NULL,
        winner_seat INTEGER,
        winner_name TEXT,
        total_multiplier INTEGER NOT NULL,
        is_lezi INTEGER NOT NULL,
        fan_labels_json TEXT NOT NULL,
        players_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_round_records_ts ON round_records(timestamp DESC);
    `);
  }

  recordRound(
    roomId: string,
    settlement: RoundSettlement,
    names: [string, string, string, string],
    isBots: [boolean, boolean, boolean, boolean],
  ): void {
    const id = `${roomId}-${settlement.roundNumber}-${settlement.timestamp}`;
    const winnerName =
      settlement.winnerSeat !== null ? names[settlement.winnerSeat] : null;
    const fanLabels = settlement.fanItems.map((f) => f.label);
    const players = ([0, 1, 2, 3] as const).map((seat) => ({
      seat,
      name: names[seat],
      isBot: isBots[seat],
      delta: settlement.scoreDeltas[seat],
      score: settlement.totalScores[seat],
    }));

    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO round_records
      (id, room_id, round_number, timestamp, is_draw, winner_seat, winner_name, total_multiplier, is_lezi, fan_labels_json, players_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      id,
      roomId,
      settlement.roundNumber,
      settlement.timestamp,
      settlement.isDraw ? 1 : 0,
      settlement.winnerSeat,
      winnerName,
      settlement.totalMultiplier,
      settlement.isLezi ? 1 : 0,
      JSON.stringify(fanLabels),
      JSON.stringify(players),
    );
  }

  getRecentRecords(limit = 30): LocalRecordEntry[] {
    const stmt = this.db.prepare(`
      SELECT id, room_id, round_number, timestamp, is_draw, winner_seat, winner_name,
             total_multiplier, is_lezi, fan_labels_json, players_json
      FROM round_records
      ORDER BY timestamp DESC
      LIMIT ?
    `);
    const rows = stmt.all(limit) as Array<{
      id: string;
      room_id: string;
      round_number: number;
      timestamp: number;
      is_draw: number;
      winner_seat: number | null;
      winner_name: string | null;
      total_multiplier: number;
      is_lezi: number;
      fan_labels_json: string;
      players_json: string;
    }>;

    return rows.map((r) => {
      const players = JSON.parse(r.players_json) as LocalRecordEntry['players'];
      return {
        id: r.id,
        roomId: r.room_id,
        roundNumber: r.round_number,
        timestamp: r.timestamp,
        mode: 'online',
        isDraw: r.is_draw === 1,
        winnerName: r.winner_name,
        winnerSeat: r.winner_seat as LocalRecordEntry['winnerSeat'],
        mySeat: 0,
        myDelta: players[0]?.delta ?? 0,
        myScore: players[0]?.score ?? 1000,
        totalMultiplier: r.total_multiplier,
        isLezi: r.is_lezi === 1,
        fanLabels: JSON.parse(r.fan_labels_json) as string[],
        players,
      };
    });
  }

  close(): void {
    this.db.close();
  }
}
