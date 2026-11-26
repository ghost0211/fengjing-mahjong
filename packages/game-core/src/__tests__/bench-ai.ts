import {
  BOT_ARCHETYPES,
  generateRandomBotPersonality,
  type BotLevel,
  type BotPersonalityProfile,
  type Seat,
} from '@fengjing/protocol';
import {
  applyGameAction,
  createRoundState,
  createSeededRng,
  decideBotAction,
  getPlayerView,
  type SeatSeedInfo,
} from '../index.js';

/**
 * 规则机器人自博弈基准（duplicate 赛制）：
 * 同一副牌墙让 4 个参赛配置轮流坐遍 4 个座位，抵消“牌运”方差。
 * 用法：node bench-ai.js [牌墙数=200]（难度对比为 牌墙数×4 局，每组性格对比为 牌墙数/2×4 局）
 */
interface Entrant {
  name: string;
  level: BotLevel;
  personality?: BotPersonalityProfile;
}

interface EntrantStats {
  games: number;
  wins: number;
  points: number;
  pointsSq: number;
  multSum: number;
  lezi: number;
  robbed: number;
}

const emptyStats = (): EntrantStats => ({
  games: 0, wins: 0, points: 0, pointsSq: 0, multSum: 0, lezi: 0, robbed: 0,
});

function runDuplicate(entrants: [Entrant, Entrant, Entrant, Entrant], walls: number, seedBase: number): void {
  const stats = entrants.map(emptyStats);
  let draws = 0;
  let steps = 0;
  const t0 = Date.now();

  for (let w = 0; w < walls; w++) {
    const seed = ((seedBase + w) * 2654435761) >>> 0;
    for (let rot = 0; rot < 4; rot++) {
      const seatEntrant = [0, 1, 2, 3].map((s) => (s + rot) % 4);
      const seats = seatEntrant.map((ei, s): SeatSeedInfo => ({
        playerId: `b${s}`,
        name: entrants[ei].name,
        gender: 'male',
        isBot: true,
        isOnline: true,
        botPersonality: entrants[ei].personality,
      })) as [SeatSeedInfo, SeatSeedInfo, SeatSeedInfo, SeatSeedInfo];
      const st = createRoundState(seats, { banker: 0, seed });

      while (st.phase !== 'FINISHED') {
        let actor: Seat | null = null;
        if (st.phase === 'PLAYING') actor = st.turn;
        else if (st.phase === 'ASKING' && st.pendingAsking) {
          for (const e of st.pendingAsking.entries.values()) {
            if (e.decision === 'pending') {
              actor = e.seat;
              break;
            }
          }
        }
        if (actor === null) break;
        const ent = entrants[seatEntrant[actor]];
        const view = getPlayerView(st, actor, {
          roomId: 'bench', botLevel: ent.level, remainingMs: null, voteDissolve: null, debugOpenHands: false,
        });
        const action = decideBotAction(view, ent.level, ent.personality);
        if (!action) break;
        applyGameAction(st, actor, action);
        steps++;
      }

      const res = st.settlement!;
      if (res.isDraw) draws++;
      for (let s = 0; s < 4; s++) {
        const S = stats[seatEntrant[s]];
        const d = res.scoreDeltas[s];
        S.games++;
        S.points += d;
        S.pointsSq += d * d;
        if (res.isRobbingKong && res.loserSeat === s) S.robbed++;
      }
      if (!res.isDraw && res.winnerSeat !== null) {
        const S = stats[seatEntrant[res.winnerSeat]];
        S.wins++;
        S.multSum += res.totalMultiplier;
        if (res.isLezi) S.lezi++;
      }
    }
  }

  const ms = Date.now() - t0;
  console.log(`\n--- ${entrants.map((e) => e.name).join(' / ')} ---`);
  console.log(`${walls * 4} 局 | 流局 ${draws} | ${ms}ms (${(ms / Math.max(1, steps)).toFixed(2)}ms/步)`);
  // 同名参赛者合并统计
  const merged = new Map<string, EntrantStats>();
  entrants.forEach((e, i) => {
    const m = merged.get(e.name) ?? emptyStats();
    const s = stats[i];
    m.games += s.games;
    m.wins += s.wins;
    m.points += s.points;
    m.pointsSq += s.pointsSq;
    m.multSum += s.multSum;
    m.lezi += s.lezi;
    m.robbed += s.robbed;
    merged.set(e.name, m);
  });
  for (const [name, s] of merged) {
    const mean = s.points / s.games;
    const se = Math.sqrt(Math.max(0, s.pointsSq / s.games - mean * mean) / s.games);
    console.log(
      `${name.padEnd(10)} 场均分 ${mean >= 0 ? '+' : ''}${mean.toFixed(3)} ±${se.toFixed(3)} | 和率 ${((100 * s.wins) / s.games).toFixed(1)}% | 均倍 ${(s.multSum / Math.max(1, s.wins)).toFixed(2)} | 勒子 ${s.lezi} | 被抢杠 ${s.robbed}`,
    );
  }
}

const walls = Number(process.argv[2] ?? 200);
console.log(`=== 枫泾麻将规则机器人 duplicate 基准（${walls} 副牌墙 × 4 座位轮换） ===`);

// 1. 难度对比（同为默认性格）
runDuplicate(
  [
    { name: 'Master', level: 'master' },
    { name: 'Casual', level: 'casual' },
    { name: 'Master', level: 'master' },
    { name: 'Casual', level: 'casual' },
  ],
  walls,
  100000,
);

// 2. 六种性格原型分组对阵（固定种子生成属性，保证可复现）
const rng = createSeededRng(20261126);
const profiles = BOT_ARCHETYPES.map((a) => generateRandomBotPersonality({ preferredArchetype: a, rng }));
for (let i = 0; i < profiles.length; i += 2) {
  const group = [0, 1, 2, 3].map((k) => profiles[(i + k) % profiles.length]);
  runDuplicate(
    group.map((p) => ({ name: p.shortLabel, level: 'master' as BotLevel, personality: p })) as [
      Entrant, Entrant, Entrant, Entrant,
    ],
    Math.max(50, Math.floor(walls / 2)),
    200000 + i * 1000,
  );
}
