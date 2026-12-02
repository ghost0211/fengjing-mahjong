import {
  DEFAULT_BOT_PERSONALITY,
  DEFAULT_SCORE_CAP,
  TILE_TYPE_COUNT,
  getNumericSuitIndex,
  getTileRank,
  isHonorTile,
  tileToZhName,
  type BotLevel,
  type BotPersonalityProfile,
  type GameAction,
  type Meld,
  type PlayerView,
  type ScoreCap,
  type Seat,
  type SeatView,
  type Tile,
} from '@fengjing/protocol';
import {
  computeEffectiveShanten,
  computeQingYiSeShanten,
  computeStandardShanten,
  computeZiYiSeShanten,
} from './handMath.js';
import { ROBBING_KONG_MULTIPLIER, calculateScore, canWin, countTile, getWaitingTiles } from './judge.js';

export interface BotHintResult {
  action: GameAction;
  reason: string;
  waitTiles?: Tile[];
}

/**
 * 统计场上所有已公开牌及本家手牌，推算每种牌 0..33 理论剩余未见张数（0..4）。
 */
export function computeRemainingCounts(view: PlayerView): Int8Array {
  const remaining = new Int8Array(TILE_TYPE_COUNT).fill(4);

  // 翻出的百搭指示牌已占用 1 张物理牌
  if (view.displayTile >= 0 && view.displayTile < TILE_TYPE_COUNT) {
    remaining[view.displayTile] = Math.max(0, remaining[view.displayTile] - 1);
  }

  for (const s of view.seats) {
    for (const d of s.discards) {
      if (d >= 0 && d < TILE_TYPE_COUNT) {
        remaining[d] = Math.max(0, remaining[d] - 1);
      }
    }
    for (const m of s.melds) {
      if (m.tile !== null && m.tile >= 0 && m.tile < TILE_TYPE_COUNT) {
        const used = m.type === 'pong' ? 3 : 4;
        remaining[m.tile] = Math.max(0, remaining[m.tile] - used);
      }
    }
  }

  const me = view.seats[view.mySeat];
  if (me.hand) {
    for (const t of me.hand) {
      if (t >= 0 && t < TILE_TYPE_COUNT) {
        remaining[t] = Math.max(0, remaining[t] - 1);
      }
    }
  }

  return remaining;
}

/**
 * 统计场上已公开可见的张数（不含自己手牌，用于判断某张牌打出后是否可能被对手碰/杠）。
 */
function computePublicSeenCounts(view: PlayerView): Int8Array {
  const seen = new Int8Array(TILE_TYPE_COUNT);
  if (view.displayTile >= 0 && view.displayTile < TILE_TYPE_COUNT) {
    seen[view.displayTile]++;
  }
  for (const s of view.seats) {
    for (const d of s.discards) {
      if (d >= 0 && d < TILE_TYPE_COUNT) seen[d]++;
    }
    for (const m of s.melds) {
      if (m.tile !== null && m.tile >= 0 && m.tile < TILE_TYPE_COUNT) {
        seen[m.tile] += m.type === 'pong' ? 3 : 4;
      }
    }
  }
  return seen;
}

/**
 * 分析对手的副露威胁（清一色 / 字一色 / 大吊车），返回每个牌种打出被碰杠的危险惩罚分。
 */
function computeOpponentFeedRisk(view: PlayerView, publicSeen: Int8Array): Float32Array {
  const risk = new Float32Array(TILE_TYPE_COUNT);

  for (const s of view.seats) {
    if (s.seat === view.mySeat) continue;
    const visibleMelds = s.melds.filter((m) => m.tile !== null);
    if (visibleMelds.length === 0) continue;

    // 3 组副露：大吊车高危，尽量不喂生张
    const daDiaoThreat = s.melds.length >= 3;

    // 检查是否单一门数牌或全字牌副露
    let allHonors = true;
    let flushSuit = -1;
    let isFlush = true;
    for (const m of visibleMelds) {
      const t = m.tile!;
      if (!isHonorTile(t)) allHonors = false;
      const suit = getNumericSuitIndex(t);
      if (suit === -1) {
        isFlush = false;
      } else if (flushSuit === -1) {
        flushSuit = suit;
      } else if (flushSuit !== suit) {
        isFlush = false;
      }
    }

    for (let t = 0; t < TILE_TYPE_COUNT; t++) {
      // 场上已公开 >= 2 张 + 我手里打 1 张 -> 对手不可能持有 2 张来碰/杠
      if (publicSeen[t] >= 2) continue;

      if (allHonors && visibleMelds.length >= 2 && isHonorTile(t)) {
        risk[t] += visibleMelds.length >= 3 ? 24 : 12;
      }
      if (isFlush && flushSuit !== -1 && visibleMelds.length >= 2 && getNumericSuitIndex(t) === flushSuit) {
        risk[t] += visibleMelds.length >= 3 ? 20 : 9;
      }
      if (daDiaoThreat && publicSeen[t] === 0) {
        risk[t] += 5;
      }
    }
  }

  return risk;
}

function resolvePersonality(
  view: PlayerView,
  override?: BotPersonalityProfile,
): BotPersonalityProfile {
  if (override) return override;
  const me = view.seats[view.mySeat];
  return me?.botPersonality ?? DEFAULT_BOT_PERSONALITY;
}

/**
 * 计算待摸手牌（13-3m 张）在给定剩余牌池下的有效进张数（Ukeire）。
 */
function computeUkeire(
  hand13: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
  shanten: number,
  remaining: Int8Array,
  ambition = 55,
  scoreCap?: ScoreCap,
): { liveDraws: number; weightedValue: number; waitTiles: Tile[]; maxWaitMultiplier: number } {
  if (shanten === 0) {
    const waits = getWaitingTiles(hand13, melds, baida, scoreCap);
    let liveDraws = 0;
    let weightedValue = 0;
    let maxWaitMultiplier = 0;
    const waitTiles: Tile[] = [];
    const fanExp = 0.65 + (ambition / 100) * 0.55;
    for (const w of waits) {
      waitTiles.push(w.tile);
      const rem = remaining[w.tile];
      liveDraws += rem;
      if (rem > 0 && w.totalMultiplier > maxWaitMultiplier) {
        maxWaitMultiplier = w.totalMultiplier;
      }
      // 兼顾和率（残张数）与当前房间的番数期望。
      const fanWeight = Math.pow(Math.max(1, w.totalMultiplier), fanExp);
      weightedValue += rem * fanWeight;
    }
    return { liveDraws, weightedValue, waitTiles, maxWaitMultiplier };
  }

  let liveDraws = 0;
  const testHand = [...hand13, 0];
  for (let t = 0; t < TILE_TYPE_COUNT; t++) {
    const rem = remaining[t];
    if (rem <= 0) continue;
    testHand[testHand.length - 1] = t;
    const nextShanten = computeEffectiveShanten(testHand, melds, baida);
    if (nextShanten < shanten) {
      liveDraws += rem;
    }
  }
  return { liveDraws, weightedValue: liveDraws, waitTiles: [], maxWaitMultiplier: 0 };
}

/**
 * 单张孤立牌基础保留价值（越大越值得保留，越小越先打出）。
 */
function tileKeepPriority(tile: Tile, hand: readonly Tile[], remaining: Int8Array): number {
  const copiesInHand = countTile(hand, tile);
  let score = 0;

  if (isHonorTile(tile)) {
    // 绝张孤立字牌最优先打出
    if (copiesInHand === 1 && remaining[tile] === 0) return -30;
    if (copiesInHand === 1) return -14 + remaining[tile] * 1.2;
    return copiesInHand * 4 + remaining[tile] * 1.5;
  }

  const rank = getTileRank(tile);
  // 中张 3-7 靠张能力最强，1/9 最弱
  const centerBonus = rank === 5 ? 6 : rank === 4 || rank === 6 ? 5 : rank === 3 || rank === 7 ? 3.5 : rank === 2 || rank === 8 ? 1.5 : 0;
  score += centerBonus;

  // 邻张紧密度（+1/-1 两面靠张、+2/-2 嵌张靠张）
  const suitBase = Math.floor(tile / 9) * 9;
  const idx = tile - suitBase;
  if (idx >= 1 && countTile(hand, tile - 1) > 0) score += 4.5;
  if (idx <= 7 && countTile(hand, tile + 1) > 0) score += 4.5;
  if (idx >= 2 && countTile(hand, tile - 2) > 0) score += 2.0;
  if (idx <= 6 && countTile(hand, tile + 2) > 0) score += 2.0;
  if (copiesInHand >= 2) score += 3.5;

  score += remaining[tile] * 0.6;
  return score;
}

interface DiscardCandidate {
  tile: Tile;
  shanten: number;
  qingShanten: number;
  ziShanten: number;
  pongShanten: number;
  liveDraws: number;
  maxWaitMultiplier: number;
  score: number;
  waitTiles: Tile[];
  reason: string;
}

function evaluateBestDiscard(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
  view: PlayerView,
  level: BotLevel,
  personality: BotPersonalityProfile,
): DiscardCandidate {
  const stats = personality.stats;
  const remaining = computeRemainingCounts(view);
  const publicSeen = computePublicSeenCounts(view);
  const feedRisk = computeOpponentFeedRisk(view, publicSeen);

  // 五维性格权重因子（基于 250 点属性池的真实分化）
  const ambitionDrive = 0.35 + (stats.ambition / 100) * 1.2; // 0.53 .. 1.49
  const suitDrive = 0.3 + (stats.suitFocus / 100) * 1.3; // 0.50 .. 1.54
  const aggDrive = 0.3 + (stats.aggression / 100) * 1.25; // 0.49 .. 1.49
  const cautionDrive = 0.25 + (stats.caution / 100) * 1.75; // 0.51 .. 1.91
  const tempoNorm = stats.tempo / 100; // 0.15 .. 0.95

  // 严禁打百搭，除非满手全是百搭（如大吊车双百搭）
  const uniqueTiles = Array.from(new Set(hand));
  const nonBaidaTiles = uniqueTiles.filter((t) => t !== baida);
  const candidates = nonBaidaTiles.length > 0 ? nonBaidaTiles : uniqueTiles;

  // 第一轮快速筛选所有候选弃牌的向听数
  const prelim = candidates.map((tile) => {
    const nextHand = hand.slice();
    const idx = nextHand.indexOf(tile);
    nextHand.splice(idx, 1);
    const shanten = computeEffectiveShanten(nextHand, melds, baida);
    const ziShanten = computeZiYiSeShanten(nextHand, melds, baida);
    const qing = computeQingYiSeShanten(nextHand, melds, baida);
    const pongShanten = computeStandardShanten(nextHand, melds.length, baida, false);
    return { tile, nextHand, shanten, ziShanten, qing, pongShanten };
  });

  let minShanten = 99;
  for (const item of prelim) {
    if (item.shanten < minShanten) minShanten = item.shanten;
  }

  // 评估当前整体手牌+副露的清一色 / 字一色 / 碰碰胡底子
  const baidaInHand = countTile(hand, baida);
  const suitCounts = [0, 0, 0];
  let honorTotal = 0;
  const countsMap = new Int8Array(TILE_TYPE_COUNT);
  for (const t of hand) {
    if (t === baida) continue;
    countsMap[t]++;
    const s = getNumericSuitIndex(t);
    if (s >= 0) suitCounts[s]++;
    else honorTotal++;
  }
  let pairOrTripletGroups = melds.length;
  for (let t = 0; t < TILE_TYPE_COUNT; t++) {
    if (countsMap[t] >= 2) pairOrTripletGroups++;
  }
  let meldSuitLock: number | null = null; // -1=全字, 0/1/2=单门, -2=已混门
  for (const m of melds) {
    if (m.tile === null) continue;
    const s = getNumericSuitIndex(m.tile);
    if (s >= 0) suitCounts[s] += 3;
    else honorTotal += 3;
    if (meldSuitLock === null) meldSuitLock = s;
    else if (meldSuitLock !== s) meldSuitLock = -2;
  }
  let dominantSuit = 0;
  if (suitCounts[1] > suitCounts[dominantSuit]) dominantSuit = 1;
  if (suitCounts[2] > suitCounts[dominantSuit]) dominantSuit = 2;
  const maxSuitCount = suitCounts[dominantSuit] + baidaInHand;
  const totalHonorPotential = honorTotal + baidaInHand;

  const canCommitQing = meldSuitLock === null || meldSuitLock === dominantSuit;
  const canCommitZi = meldSuitLock === null || meldSuitLock === -1;

  // 起手/前中盘性格路线锁定：狂赌/清一色执念早早清门；暴躁碰杠从 3 对起直奔碰碰胡/大吊车；字牌底子好直冲乱字一色
  const earlyOrMidGame = view.wallCount >= 16;
  const veryEarlyGame = view.wallCount >= 32;
  const commitZi =
    canCommitZi &&
    earlyOrMidGame &&
    ((stats.ambition >= 72 && totalHonorPotential >= (veryEarlyGame ? 6 : 8)) ||
      (stats.ambition >= 55 && totalHonorPotential >= 8) ||
      totalHonorPotential >= 9);
  // 清一色锁定门槛（自博弈标定）：原先 7 张同门即锁定，狂赌/巧手型和率跌至 15~17%，净分为负；
  // 现统一要求早盘 8~9 张、中盘 10 张同门（含百搭）才锁定，性格只影响加分力度。
  const commitQing =
    !commitZi &&
    canCommitQing &&
    earlyOrMidGame &&
    maxSuitCount >= (veryEarlyGame ? (stats.suitFocus >= 66 ? 8 : 9) : 10);
  const commitPong =
    !commitZi &&
    earlyOrMidGame &&
    ((stats.aggression >= 68 && (pairOrTripletGroups >= 3 || melds.length >= 1)) ||
      (stats.aggression >= 52 && (pairOrTripletGroups >= 4 || melds.length >= 2)) ||
      melds.length >= 2);

  const evaluated: DiscardCandidate[] = [];
  // 即使是休闲难度也保留鲜明性格（缩放 0.6），大师 1.0
  const bigScale = level === 'master' ? 1.0 : level === 'standard' ? 0.88 : 0.62;
  // 快攻型/沉稳型更看重向听推进，狂赌/高野心大牌型愿意在锁定大牌路线时忍耐 +1/+2 向听
  const shantenUnit =
    (commitQing || commitZi ? 560 : 720) + stats.tempo * 5.0 + (stats.caution >= 68 ? 110 : 0);

  for (const item of prelim) {
    const bigLineNear =
      commitQing ||
      commitZi ||
      commitPong ||
      item.ziShanten <= 4 ||
      item.qing.shanten <= 3 ||
      item.pongShanten <= 2;
    const needFullEval =
      level === 'casual'
        ? item.shanten === 0
        : item.shanten <= minShanten ||
          (earlyOrMidGame &&
            item.shanten <= minShanten + (stats.ambition >= 65 || commitQing || commitZi ? 2 : 1) &&
            bigLineNear);

    const uke = needFullEval
      ? computeUkeire(item.nextHand, melds, baida, item.shanten, remaining, stats.ambition, view.scoreCap)
      : { liveDraws: 0, weightedValue: 0, waitTiles: [], maxWaitMultiplier: 0 };

    // 1. 向听数主权重（受快攻效率 tempo 与大牌锁定状态动态调节）
    let score = -item.shanten * shantenUnit;

    // 2. 有效进张数 / 听牌期望价值（沉稳防守型也偏爱高活张宽听以提升稳健胜率）
    const steadyWideBoost = stats.caution >= 65 ? 1.28 : 1.0;
    if (item.shanten === 0) {
      if (uke.liveDraws === 0) {
        score -= 540;
      } else {
        const waitBase = 210 + tempoNorm * 120 + (stats.caution >= 65 ? 90 : 0);
        const valMult = (level === 'master' ? 38 : 30) * (0.72 + tempoNorm * 0.45) * steadyWideBoost;
        score += waitBase + uke.weightedValue * valMult;
        // 狂赌/大牌路线中极不甘心早中盘停在 1 分小屁胡听牌
        if (
          earlyOrMidGame &&
          uke.maxWaitMultiplier === 1 &&
          (stats.ambition >= 68 || commitQing || commitZi || commitPong)
        ) {
          score -= 480 * ambitionDrive;
        }
      }
    } else if (needFullEval) {
      score += uke.liveDraws * (level === 'master' ? 24 : 17) * (0.68 + tempoNorm * 0.55) * steadyWideBoost;
    }

    // 3. 五维性格驱动的大牌路线追逐：清一色×8/16、字一色×16、碰碰胡×4、大吊车×8/16
    const baidaDrive = baidaInHand >= 1 ? 1.18 : 0.96;

    // 3a. 字一色（乱字一色 ×16 勒子，无需面子结构，只需集齐 14 张字牌+百搭！）
    if (canCommitZi && (commitZi || item.ziShanten <= 4) && (earlyOrMidGame || item.ziShanten <= 1)) {
      let ziBonus = 0;
      if (item.ziShanten === 0) ziBonus = 2600;
      else if (item.ziShanten === 1) ziBonus = 1950;
      else if (item.ziShanten === 2) ziBonus = 1480;
      else if (item.ziShanten === 3) ziBonus = 1080;
      else if (item.ziShanten === 4) ziBonus = 760;
      else if (commitZi) ziBonus = 520;
      const ziScale = bigScale * ambitionDrive * (0.55 + suitDrive * 0.5);
      score += ziBonus * ziScale;
      // 锁定字一色后：坚决先切所有数牌，严禁乱切任何单张字牌！
      if (commitZi || ziBonus >= 760) {
        if (!isHonorTile(item.tile)) {
          score += 560 * ziScale;
        } else {
          score -= 480 * ziScale;
        }
      }
    }

    // 3b. 清一色（×8，无百搭 ×16 勒子）——仅当清一色路线不比普通路线慢超过 2 向听时才加分
    if (
      canCommitQing &&
      (commitQing || item.qing.shanten <= 3) &&
      (earlyOrMidGame || item.qing.shanten <= 0) &&
      item.qing.shanten <= item.shanten + 2
    ) {
      let qingBonus = 0;
      if (item.qing.shanten === 0) {
        qingBonus = 2250;
      } else if (item.qing.shanten === 1) {
        qingBonus = 1650;
      } else if (item.qing.shanten === 2) {
        qingBonus = 1180;
      } else if (item.qing.shanten === 3 && (commitQing || (veryEarlyGame && maxSuitCount >= 8))) {
        qingBonus = 780;
      } else if (commitQing) {
        qingBonus = 520;
      }
      const qingScale = bigScale * (0.45 * ambitionDrive + 0.68 * suitDrive) * baidaDrive;
      score += qingBonus * qingScale;
      const targetSuit = item.qing.suitIndex >= 0 ? item.qing.suitIndex : dominantSuit;
      if (commitQing || qingBonus >= 780) {
        if (getNumericSuitIndex(item.tile) !== targetSuit) {
          // 优先甩掉杂门数牌与字牌，全力清门！
          score += (isHonorTile(item.tile) ? 540 : 480) * qingScale;
        } else {
          score -= 240 * qingScale;
        }
      }
    }

    // 3c. 碰碰胡（×4）与大吊车（×8/×16）路线（受碰杠激进度 aggression 强驱动）
    if (commitPong || item.pongShanten <= item.shanten + 1) {
      let pongBonus = 0;
      if (item.pongShanten === 0) {
        pongBonus = 1350;
      } else if (item.pongShanten === 1) {
        pongBonus = melds.length >= 1 ? 980 : 720;
      } else if (item.pongShanten === 2 && (commitPong || melds.length >= 1)) {
        pongBonus = 580;
      } else if (commitPong && item.pongShanten === 3) {
        pongBonus = 340;
      }
      const pongScale = bigScale * (0.38 * ambitionDrive + 0.78 * aggDrive) * baidaDrive;
      score += pongBonus * pongScale;
      // 追碰碰胡时坚决保对子、保刻子，优先切孤张顺子边张！
      if (commitPong || pongBonus >= 580) {
        if (countsMap[item.tile] === 1) {
          score += 220 * pongScale;
        } else if (countsMap[item.tile] === 2) {
          score -= 320 * pongScale;
        } else if (countsMap[item.tile] >= 3) {
          score -= 420 * pongScale;
        }
      }
    }

    // 3d. 已有 3 组副露：死保对子冲第 4 碰进入大吊车（×8/×16）
    if (melds.length === 3 && countsMap[item.tile] === 2) {
      score -= 480 * bigScale * (0.6 + aggDrive * 0.65);
    }

    // 4. 弃牌本身保留价值（若正在追字一色，不对孤张字牌施加负分惩罚）
    const baseKeep =
      commitZi && isHonorTile(item.tile)
        ? 8
        : tileKeepPriority(item.tile, hand, remaining);
    score -= baseKeep * (level === 'casual' ? 1.1 : 2.5);

    // 5. 场况防碰杠风险（受沉稳防守 caution 强烈调节）
    const levelRiskBase = level === 'master' ? 2.4 : level === 'standard' ? 1.5 : 0.8;
    const riskWeight = (item.shanten === 0 ? 0.55 : 1.35) * levelRiskBase * cautionDrive;
    score -= feedRisk[item.tile] * riskWeight;

    // 6. 休闲模式在同分附近增加少量波动
    if (level === 'casual') {
      score += (Math.sin(item.tile * 13.7 + view.wallCount * 7.3) * 0.5 + 0.5) * 65;
    }

    let reason = `打出${tileToZhName(item.tile)}`;
    if (item.tile === baida) {
      reason = `满手百搭，打出 1 张${tileToZhName(item.tile)}保持单百搭听牌`;
    } else if (item.shanten === 0 && uke.waitTiles.length > 0) {
      const waitPreview = uke.waitTiles.slice(0, 4).map(tileToZhName).join('、');
      const suffix = uke.waitTiles.length > 4 ? `等 ${uke.waitTiles.length} 种` : '';
      reason = `打出${tileToZhName(item.tile)}即可听牌（听 ${waitPreview}${suffix}，剩 ${uke.liveDraws} 张）`;
    } else if (commitZi || item.ziShanten <= 2) {
      reason = `朝字一色（×16 勒子）推进，舍去${tileToZhName(item.tile)}`;
    } else if (commitQing || item.qing.shanten <= 1) {
      reason = `锁定清一色大牌，打出${tileToZhName(item.tile)}`;
    } else if (commitPong || (melds.length >= 1 && item.pongShanten <= 1)) {
      reason = `朝碰碰胡 / 大吊车推进，打出${tileToZhName(item.tile)}`;
    } else {
      reason = `打出${tileToZhName(item.tile)}（${item.shanten} 向听，进张 ${uke.liveDraws} 张）`;
    }

    evaluated.push({
      tile: item.tile,
      shanten: item.shanten,
      qingShanten: item.qing.shanten,
      ziShanten: item.ziShanten,
      pongShanten: item.pongShanten,
      liveDraws: uke.liveDraws,
      maxWaitMultiplier: uke.maxWaitMultiplier,
      score,
      waitTiles: uke.waitTiles,
      reason,
    });
  }

  evaluated.sort((a, b) => b.score - a.score);
  return evaluated[0];
}

/**
 * 评估是否应该执行碰牌（Pong），受五维性格动态驱动。
 */
function shouldPong(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
  targetTile: Tile,
  view: PlayerView,
  level: BotLevel,
  personality: BotPersonalityProfile,
): boolean {
  const stats = personality.stats;
  const beforeShanten = computeEffectiveShanten(hand, melds, baida);

  // 模拟碰后手牌与副露
  const nextHand = hand.slice();
  let removed = 0;
  for (let i = nextHand.length - 1; i >= 0 && removed < 2; i--) {
    if (nextHand[i] === targetTile) {
      nextHand.splice(i, 1);
      removed++;
    }
  }
  if (removed < 2) return false;

  const nextMelds: Meld[] = [...melds, { type: 'pong', tile: targetTile, fromSeat: null }];
  const bestAfter = evaluateBestDiscard(nextHand, nextMelds, baida, view, level, personality);

  // 1. 已有 3 组副露：碰完立即进入大吊车（×8 / 无百搭 ×16 勒子）听牌！
  if (melds.length === 3 && bestAfter.shanten === 0 && bestAfter.liveDraws > 0) {
    return true;
  }

  const ziBefore = computeZiYiSeShanten(hand, melds, baida);
  const ziAfter = computeZiYiSeShanten(nextHand, nextMelds, baida);
  const qingBefore = computeQingYiSeShanten(hand, melds, baida);
  const qingAfter = computeQingYiSeShanten(nextHand, nextMelds, baida);
  const pongBefore = computeStandardShanten(hand, melds.length, baida, false);
  const pongAfter = computeStandardShanten(nextHand, nextMelds.length, baida, false);

  // 统计当前主花色与字牌总数，判断是否处于早盘清门锁定态
  const baidaInHand = countTile(hand, baida);
  const suitCounts = [0, 0, 0];
  let honorTotal = 0;
  for (const t of hand) {
    if (t === baida) continue;
    const s = getNumericSuitIndex(t);
    if (s >= 0) suitCounts[s]++;
    else honorTotal++;
  }
  for (const m of melds) {
    if (m.tile === null) continue;
    const s = getNumericSuitIndex(m.tile);
    if (s >= 0) suitCounts[s] += 3;
    else honorTotal += 3;
  }
  const bestSuit = suitCounts[1] > suitCounts[0]
    ? (suitCounts[2] > suitCounts[1] ? 2 : 1)
    : (suitCounts[2] > suitCounts[0] ? 2 : 0);
  const maxSuitCount = suitCounts[bestSuit] + baidaInHand;
  const totalHonorPotential = honorTotal + baidaInHand;

  // 2. 大牌路线保护：清一色/字一色执念高时，绝不碰杂牌毁掉大牌底子！
  const protectWall = stats.ambition >= 66 || stats.suitFocus >= 62 ? 12 : 18;
  const qingProtectLimit = stats.suitFocus >= 60 || stats.ambition >= 68 ? 4 : 2;
  const ziProtectLimit = stats.ambition >= 62 ? 5 : 3;
  if (view.wallCount >= protectWall) {
    if ((ziBefore <= ziProtectLimit || totalHonorPotential >= 7) && ziAfter >= 99) {
      return false;
    }
    if (
      (qingBefore.shanten <= qingProtectLimit || (stats.suitFocus >= 64 && maxSuitCount >= 8)) &&
      qingAfter.shanten >= 99 &&
      !(bestAfter.shanten === 0 && bestAfter.liveDraws >= 6 && view.wallCount <= 20 && stats.tempo >= 65)
    ) {
      return false;
    }
  }

  // 3. 主动碰牌推进字一色 / 清一色 / 碰碰胡 / 大吊车大牌
  if (isHonorTile(targetTile) && (ziBefore <= ziProtectLimit || totalHonorPotential >= 7) && ziAfter <= ziBefore) {
    return true;
  }
  if (
    getNumericSuitIndex(targetTile) === bestSuit &&
    (qingBefore.shanten <= 4 || maxSuitCount >= 8) &&
    qingAfter.shanten <= qingBefore.shanten &&
    (stats.suitFocus >= 58 || qingAfter.shanten < qingBefore.shanten)
  ) {
    return true;
  }
  // 暴躁碰杠/高激进度：见对就碰猛冲碰碰胡（×4）与大吊车（×8/×16）！
  if (
    pongAfter < pongBefore &&
    (stats.aggression >= 68 || melds.length >= 1 || pongAfter <= 1) &&
    bestAfter.shanten <= beforeShanten + (stats.aggression >= 68 && view.wallCount >= 18 ? 1 : 0)
  ) {
    return true;
  }

  // 4. 碰完直接听牌：狂赌大牌型早中盘拒绝为了 1 分小屁胡死听放弃清一色/字一色/碰碰胡
  if (bestAfter.shanten === 0 && beforeShanten >= 1) {
    const isBigAfter = qingAfter.shanten <= 0 || pongAfter <= 0 || ziAfter <= 0;
    if (isBigAfter) return true;
    if (
      stats.ambition >= 72 &&
      bestAfter.maxWaitMultiplier <= 1 &&
      view.wallCount >= 28 &&
      (qingBefore.shanten <= 3 || ziBefore <= 4 || maxSuitCount >= 8)
    ) {
      return false;
    }
    const minDraws = stats.caution >= 68 ? 3 : 2;
    if (bestAfter.liveDraws >= minDraws || (bestAfter.liveDraws >= 1 && view.wallCount <= 20)) {
      return true;
    }
    return false;
  }

  // 5. 沉稳低激进性格：前期不轻易为了慢速小屁胡过早露副露（但 1 向听或高进张时仍会果断碰）
  if (
    stats.caution >= 70 &&
    stats.aggression <= 38 &&
    melds.length === 0 &&
    bestAfter.shanten >= 2 &&
    bestAfter.liveDraws < 10 &&
    qingAfter.shanten > 1 &&
    pongAfter > 1
  ) {
    return false;
  }

  // 6. 严格减少向听数
  if (bestAfter.shanten < beforeShanten) {
    return true;
  }

  // 7. 向听持平时的激进提速（暴躁碰杠性格主动碰牌冲多副露大吊车）
  if (
    bestAfter.shanten === beforeShanten &&
    ((isHonorTile(targetTile) && beforeShanten <= 2 && bestAfter.liveDraws >= (stats.aggression >= 65 ? 4 : 6)) ||
      (stats.aggression >= 70 && pongAfter <= 3))
  ) {
    return true;
  }

  return false;
}

/**
 * 评估是否应该明杠（MingKong）。
 */
function shouldMingKong(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
  targetTile: Tile,
  view: PlayerView,
  personality: BotPersonalityProfile,
): boolean {
  if (view.wallCount <= 0) return false;
  const stats = personality.stats;
  const beforeShanten = computeEffectiveShanten(hand, melds, baida);

  const nextHand = hand.slice();
  let removed = 0;
  for (let i = nextHand.length - 1; i >= 0 && removed < 3; i--) {
    if (nextHand[i] === targetTile) {
      nextHand.splice(i, 1);
      removed++;
    }
  }
  if (removed < 3) return false;
  const nextMelds: Meld[] = [...melds, { type: 'ming_kong', tile: targetTile, fromSeat: null }];

  // 保护大牌路线：不为了杂牌明杠毁掉清一色/字一色
  if (view.wallCount >= 16) {
    const ziBefore = computeZiYiSeShanten(hand, melds, baida);
    const ziAfter = computeZiYiSeShanten(nextHand, nextMelds, baida);
    if (ziBefore <= (stats.ambition >= 65 ? 4 : 3) && ziAfter >= 99) return false;

    const qingBefore = computeQingYiSeShanten(hand, melds, baida);
    const qingAfter = computeQingYiSeShanten(nextHand, nextMelds, baida);
    if (qingBefore.shanten <= (stats.suitFocus >= 62 ? 3 : 2) && qingAfter.shanten >= 99) return false;
  }

  const afterShanten = computeEffectiveShanten(nextHand, nextMelds, baida);
  // 已有 3 组副露时明杠直接进大吊车 + 杠上开花机会！
  if (melds.length === 3) return true;
  // 暴躁碰杠型在已有副露时更勇于明杠博杠上开花 ×2
  if (stats.aggression >= 72 && afterShanten <= beforeShanten + (melds.length >= 2 ? 1 : 0)) {
    return true;
  }
  return afterShanten <= beforeShanten;
}

/**
 * 对手听牌概率（由 600 局自博弈实测拟合）：n = 已打出张数 + 副露数，3 副露时显著更高。
 */
export function estimateOpponentTenpaiProb(seat: SeatView): number {
  const n = seat.discards.length + seat.melds.length;
  const m = seat.melds.length;
  const meldBonus = m >= 3 ? 0.25 : m === 2 ? 0.03 : 0;
  return Math.min(0.92, Math.max(0.01, 0.055 * (n - 3) + meldBonus));
}

/**
 * 估算补杠 tile 被任一对手抢杠胡的概率（仅依据明牌信息）。
 *
 * 关键事实：该牌 4 张全在本家（3 张碰 + 1 张手牌），且抢杠时百搭不能替代被抢的牌，
 * 所以对手不可能拿它作将或刻子——数牌只能作为顺子的一张被抢，且顺子里至少要有 1 张实体相邻牌
 * （百搭可顶替其中一张相邻牌，但不能 2 张百搭同时顶替两张相邻牌）；字牌只可能被字一色抢。
 * 相邻牌若已大量现世，风险随之骤降。
 */
export function estimateRobKongRisk(view: PlayerView, tile: Tile, remaining: Int8Array): number {
  const unseenBaida = view.baida >= 0 && view.baida < TILE_TYPE_COUNT ? remaining[view.baida] : 0;
  // 对手手里持有至少 1 张百搭可用于顶替相邻牌的粗略程度
  const baidaFill = Math.min(1, unseenBaida / 4);

  // 数牌：按三种顺子形状（T-2,T-1）（T-1,T+1）（T+1,T+2）统计相邻牌的未见程度
  let shapeWeight = 0;
  if (!isHonorTile(tile)) {
    const suitBase = Math.floor(tile / 9) * 9;
    const rank = tile - suitBase;
    const real = (r: number): number => {
      if (r < 0 || r > 8) return -1;
      const t = suitBase + r;
      return t === view.baida ? 0 : Math.min(4, remaining[t]) / 4;
    };
    for (const [a, b] of [[rank - 2, rank - 1], [rank - 1, rank + 1], [rank + 1, rank + 2]]) {
      const pa = real(a);
      const pb = real(b);
      if (pa < 0 || pb < 0) continue;
      // 两张都是实体牌，或一张实体 + 一张百搭顶替；两张都靠百搭不合法
      shapeWeight += Math.min(1, pa * pb + baidaFill * 0.5 * (pa + pb));
    }
  }
  const suit = getNumericSuitIndex(tile);

  let pNoRob = 1;
  for (const s of view.seats) {
    if (s.seat === view.mySeat) continue;
    const pTenpai = estimateOpponentTenpaiProb(s);
    const visible = s.melds.filter((m) => m.tile !== null);
    const honorOnly = visible.length > 0 && visible.every((m) => isHonorTile(m.tile!));
    let pWait: number;
    if (isHonorTile(tile)) {
      if (visible.some((m) => !isHonorTile(m.tile!))) pWait = 0; // 已有数牌副露，不可能字一色
      else if (honorOnly) pWait = visible.length >= 2 ? 0.6 : 0.2;
      else pWait = 0.01;
    } else {
      pWait = Math.min(0.35, 0.045 * shapeWeight);
      // 对手副露全是字牌（≥2 组）多半在做字一色，或 ≥2 组副露锁定了其他花色清一色，都很难用这张牌
      if (honorOnly && visible.length >= 2) pWait *= 0.1;
      else if (
        visible.length >= 2 &&
        visible.every((m) => getNumericSuitIndex(m.tile!) === getNumericSuitIndex(visible[0].tile!)) &&
        getNumericSuitIndex(visible[0].tile!) >= 0 &&
        getNumericSuitIndex(visible[0].tile!) !== suit
      ) {
        pWait *= 0.3;
      }
    }
    pNoRob *= 1 - pTenpai * pWait;
  }
  return 1 - pNoRob;
}

/**
 * 补杠期望值评估：
 * - 收益：听牌时补摸即杠开（倍数 ×2，勒子封顶）的直接胡牌期望；未听牌时为多摸 1 张的提速价值；
 * - 代价：被抢杠的包三家分数及自身和牌机会损失。
 * - 性格：碰杠激进 / 大牌野心放大收益，沉稳防守放大风险。
 */
function evaluateBuKong(
  handAfter: readonly Tile[],
  meldsAfter: readonly Meld[],
  baida: Tile,
  tile: Tile,
  shantenAfter: number,
  view: PlayerView,
  stats: BotPersonalityProfile['stats'],
): { benefit: number; cost: number; greed: number; fear: number; robRisk: number } {
  const remaining = computeRemainingCounts(view);
  const scoreCap = view.scoreCap ?? DEFAULT_SCORE_CAP;
  let unseenTotal = 0;
  for (let t = 0; t < TILE_TYPE_COUNT; t++) unseenTotal += remaining[t];
  unseenTotal = Math.max(1, unseenTotal);

  let benefit: number;
  if (shantenAfter === 0) {
    let bloomEv = 0;
    for (const w of getWaitingTiles(handAfter, meldsAfter, baida, scoreCap)) {
      const bloomMultiplier = w.totalMultiplier * 2;
      const unit = scoreCap === 'unlimited' ? bloomMultiplier : Math.min(scoreCap, bloomMultiplier);
      bloomEv += (remaining[w.tile] / unseenTotal) * unit * 3;
    }
    benefit = bloomEv;
  } else {
    const uke = computeUkeire(handAfter, meldsAfter, baida, shantenAfter, remaining);
    benefit = (uke.liveDraws / unseenTotal) * (shantenAfter === 1 ? 1.5 : 0.6);
  }

  const robRisk = estimateRobKongRisk(view, tile, remaining);
  // 不限档的对手番型不可见，以抢杠基础倍率估算风险。
  const robMultiplier = scoreCap === 'unlimited' ? ROBBING_KONG_MULTIPLIER : scoreCap;
  const cost = robRisk * (robMultiplier * 3 + 2);
  const greed = 0.75 + (stats.aggression / 100) * 0.6 + (stats.ambition / 100) * 0.2;
  const fear = 0.7 + (stats.caution / 100) * 0.8;
  return { benefit, cost, greed, fear, robRisk };
}

/**
 * 评估自己回合是否应该暗杠或补杠。
 */
function pickSelfKong(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
  view: PlayerView,
  level: BotLevel,
  personality: BotPersonalityProfile,
): { tile: Tile; kind: 'an_kong' | 'bu_kong' } | null {
  if (!view.selfPrompt || view.selfPrompt.kongOptions.length === 0) return null;
  if (view.wallCount <= 0) return null;

  const stats = personality.stats;
  const beforeBest = evaluateBestDiscard(hand, melds, baida, view, level, personality);

  for (const opt of view.selfPrompt.kongOptions) {
    if (opt.tile === baida) continue;

    if (opt.kind === 'an_kong') {
      const nextHand = hand.slice();
      let removed = 0;
      for (let i = nextHand.length - 1; i >= 0 && removed < 4; i--) {
        if (nextHand[i] === opt.tile) {
          nextHand.splice(i, 1);
          removed++;
        }
      }
      if (removed < 4) continue;
      const nextMelds: Meld[] = [...melds, { type: 'an_kong', tile: opt.tile, fromSeat: null }];
      const afterShanten = computeEffectiveShanten(nextHand, nextMelds, baida);
      if (afterShanten <= beforeBest.shanten || (stats.aggression >= 75 && afterShanten <= beforeBest.shanten + 1)) {
        return opt;
      }
    } else {
      // 对比补摸和杠开的收益，以及抢杠包三家的风险。
      const nextHand = hand.slice();
      const idx = nextHand.indexOf(opt.tile);
      if (idx === -1) continue;
      nextHand.splice(idx, 1);
      const nextMelds = melds.map((m) =>
        m.type === 'pong' && m.tile === opt.tile ? { ...m, type: 'bu_kong' as const } : m,
      );
      const afterShanten = computeEffectiveShanten(nextHand, nextMelds, baida);
      if (afterShanten > beforeBest.shanten) continue;

      const ev = evaluateBuKong(nextHand, nextMelds, baida, opt.tile, afterShanten, view, stats);
      if (ev.benefit * ev.greed > ev.cost * ev.fear) {
        return opt;
      }
    }
  }
  return null;
}

/**
 * 规则型离线机器人统一决策入口（毫秒级、零网络、零大模型，全面融入五维性格参数）。
 */
export function decideBotActionWithReason(
  view: PlayerView,
  level: BotLevel = view.botLevel ?? 'master',
  personalityOverride?: BotPersonalityProfile,
): BotHintResult | null {
  const me = view.seats[view.mySeat];
  if (!me || !me.hand) return null;
  const personality = resolvePersonality(view, personalityOverride);
  const stats = personality.stats;

  // 1. ASKING 阶段（碰 / 明杠 / 抢杠胡 / 过）
  if (view.phase === 'ASKING' && view.askingPrompt) {
    const prompt = view.askingPrompt;

    // 抢杠胡包三家，各种性格都直接胡牌。
    if (prompt.actions.includes('win')) {
      return {
        action: { type: 'WIN' },
        reason: `抢杠胡${tileToZhName(prompt.tile)}（包三家）！`,
      };
    }

    // 明杠评估
    if (
      prompt.actions.includes('ming_kong') &&
      shouldMingKong(me.hand, me.melds, view.baida, prompt.tile, view, personality)
    ) {
      return {
        action: { type: 'MING_KONG' },
        reason: `明杠${tileToZhName(prompt.tile)}，补摸一张并争取杠上开花`,
      };
    }

    // 碰牌评估
    if (
      prompt.actions.includes('pong') &&
      shouldPong(me.hand, me.melds, view.baida, prompt.tile, view, level, personality)
    ) {
      return {
        action: { type: 'PONG' },
        reason: `碰${tileToZhName(prompt.tile)}推进牌型`,
      };
    }

    return {
      action: { type: 'PASS' },
      reason: `跳过${tileToZhName(prompt.tile)}，保持当前手牌结构`,
    };
  }

  // 2. PLAYING 阶段（轮到自己：自摸（狂赌高野心早盘可过水 1 分屁胡拼大牌）> 暗杠/补杠 > 最优出牌）
  if (view.phase === 'PLAYING' && view.turn === view.mySeat) {
    // 严格遵守自摸资格：只有本回合摸牌后且权威引擎下发 selfPrompt.canWin === true 才可胡牌；
    // 碰牌后 lastDrawnTile 为 null 且 selfPrompt.canWin 为 false，严禁直接胡牌，必须打出一张牌！
    const canSelfWinNow = Boolean(view.selfPrompt?.canWin) && me.lastDrawnTile !== null;
    if (canSelfWinNow && canWin(me.hand, me.melds, view.baida)) {
      const winTile = me.lastDrawnTile!;
      const ownRecentKong = (view.recentEvents ?? []).some(
        (e) =>
          e.seat === view.mySeat &&
          (e.kind === 'an_kong' || e.kind === 'ming_kong' || e.kind === 'bu_kong'),
      );
      const isSpecialTurn = me.discards.length === 0 || ownRecentKong;
      const winEval = calculateScore(me.hand, me.melds, view.baida, {
        isZimo: true,
        isKongBloom: false,
        isRobbingKong: false,
        isTianHu: false,
        isDiHu: false,
        winningTile: winTile,
      }, view.scoreCap);

      // 高野心冒险型（如狂赌大牌 / 暴躁碰杠）：早中盘若是纯 1 分小屁胡且手牌已临近大牌，敢于放弃小胡直冲 4~16 倍大番！
      if (
        !isSpecialTurn &&
        winEval.totalMultiplier === 1 &&
        view.wallCount >= 24 &&
        stats.ambition >= 64 &&
        stats.caution <= 56
      ) {
        const pivot = evaluateBestDiscard(me.hand, me.melds, view.baida, view, level, personality);
        const canPivotBigTenpai =
          (pivot.qingShanten === 0 ||
            pivot.ziShanten === 0 ||
            pivot.pongShanten === 0 ||
            me.melds.length === 3) &&
          pivot.liveDraws >= 1;
        const canPivotMidBig =
          view.wallCount >= 32 &&
          stats.ambition >= 72 &&
          (pivot.qingShanten <= 1 ||
            pivot.ziShanten <= 1 ||
            (pivot.pongShanten <= 1 && (me.melds.length >= 2 || stats.aggression >= 70)));
        const canPivotEarlyMonster =
          view.wallCount >= 44 &&
          stats.ambition >= 78 &&
          (pivot.qingShanten <= 2 || pivot.ziShanten <= 2);
        if ((canPivotBigTenpai || canPivotMidBig || canPivotEarlyMonster) && pivot.tile !== view.baida) {
          return {
            action: { type: 'DISCARD', tile: pivot.tile },
            reason: `${personality.label}：放弃 1 分小胡，打出${tileToZhName(pivot.tile)}直冲大牌！`,
            waitTiles: pivot.waitTiles,
          };
        }
      }

      return {
        action: { type: 'WIN' },
        reason: '已满足胡牌条件，立即自摸胡牌！',
      };
    }

    const kongChoice = pickSelfKong(me.hand, me.melds, view.baida, view, level, personality);
    if (kongChoice) {
      return {
        action:
          kongChoice.kind === 'an_kong'
            ? { type: 'AN_KONG', tile: kongChoice.tile }
            : { type: 'BU_KONG', tile: kongChoice.tile },
        reason: `${kongChoice.kind === 'an_kong' ? '暗杠' : '补杠'}${tileToZhName(kongChoice.tile)}并补牌`,
      };
    }

    if (me.hand.length === 0) return null;
    const best = evaluateBestDiscard(me.hand, me.melds, view.baida, view, level, personality);
    return {
      action: { type: 'DISCARD', tile: best.tile },
      reason: best.reason,
      waitTiles: best.waitTiles,
    };
  }

  return null;
}

export function decideBotAction(
  view: PlayerView,
  level: BotLevel = view.botLevel ?? 'master',
  personalityOverride?: BotPersonalityProfile,
): GameAction | null {
  return decideBotActionWithReason(view, level, personalityOverride)?.action ?? null;
}

/**
 * 给客户端使用的纯本地规则出牌提示（无需联网，零 API 成本）。
 */
export function getLocalPlayHint(view: PlayerView): BotHintResult | null {
  return decideBotActionWithReason(view, 'master');
}

export function getNextPendingBotSeat(view: PlayerView): Seat | null {
  if (view.phase === 'PLAYING') {
    const s = view.seats[view.turn];
    return s.isBot || s.autoBot ? view.turn : null;
  }
  return null;
}
