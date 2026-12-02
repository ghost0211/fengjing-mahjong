import {
  TILE_NONE,
  TILE_TYPE_COUNT,
  isHonorTile,
  type Meld,
  type Tile,
} from '@fengjing/protocol';

/**
 * 统计非百搭手牌的 34 槽频次数组及百搭数量。
 */
export function splitHandCounts(
  hand: readonly Tile[],
  baida: Tile,
): { counts: Int8Array; baidaCount: number } {
  const counts = new Int8Array(TILE_TYPE_COUNT);
  let baidaCount = 0;
  for (let i = 0; i < hand.length; i++) {
    const t = hand[i];
    if (t === baida) {
      baidaCount++;
    } else if (t >= 0 && t < TILE_TYPE_COUNT) {
      counts[t]++;
    }
  }
  return { counts, baidaCount };
}

/**
 * 精确判定 counts（非百搭）+ baidaCount 张百搭能否全部拆成若干组合法面子（AAA 或同花色 ABC）。
 * 若 excludeTile !== TILE_NONE，则百搭不可替代 excludeTile（用于抢杠胡判定）。
 *
 * 使用 34 槽频次数组原位回溯：天然正确处理 4 张同牌（c===4）、向左补百搭顺子等全部边界。
 */
export function canFormAllMelds(
  counts: Int8Array,
  baidaCount: number,
  excludeTile: Tile = TILE_NONE,
): boolean {
  let first = -1;
  for (let i = 0; i < TILE_TYPE_COUNT; i++) {
    if (counts[i] > 0) {
      first = i;
      break;
    }
  }
  if (first === -1) {
    return baidaCount % 3 === 0;
  }

  const c = counts[first];

  // 1. 尝试刻子（AAA）
  // 1a. 3 张实体牌（无论 c===3 还是 c===4 都允许取走 3 张）
  if (c >= 3) {
    counts[first] -= 3;
    if (canFormAllMelds(counts, baidaCount, excludeTile)) {
      counts[first] += 3;
      return true;
    }
    counts[first] += 3;
  }
  // 1b. 2 张实体牌 + 1 张百搭
  if (c >= 2 && baidaCount >= 1 && first !== excludeTile) {
    counts[first] -= 2;
    if (canFormAllMelds(counts, baidaCount - 1, excludeTile)) {
      counts[first] += 2;
      return true;
    }
    counts[first] += 2;
  }
  // 1c. 1 张实体牌 + 2 张百搭
  if (baidaCount >= 2 && first !== excludeTile) {
    counts[first] -= 1;
    if (canFormAllMelds(counts, baidaCount - 2, excludeTile)) {
      counts[first] += 1;
      return true;
    }
    counts[first] += 1;
  }

  // 2. 尝试顺子（仅数牌 0..26）
  // 抢杠约束：被抢的牌（excludeTile）组顺子时必须至少搭配 1 张实体相邻牌，
  // 百搭可以顶替其中一张相邻牌（如 5筒+百搭 抢 7筒），但不能用 2 张百搭同时顶替两张相邻牌。
  if (first < 27) {
    const rank = first % 9;
    const isRobbed = first === excludeTile;

    // 2a. (first, first+1, first+2)
    if (rank <= 6) {
      const t2 = first + 1;
      const t3 = first + 2;
      const has2 = counts[t2] > 0;
      const has3 = counts[t3] > 0;
      const need2 = has2 ? 0 : 1;
      const need3 = has3 ? 0 : 1;
      const validSub =
        (need2 === 0 || t2 !== excludeTile) &&
        (need3 === 0 || t3 !== excludeTile) &&
        (!isRobbed || has2 || has3);
      if (validSub && baidaCount >= need2 + need3) {
        counts[first]--;
        if (has2) counts[t2]--;
        if (has3) counts[t3]--;
        const ok = canFormAllMelds(counts, baidaCount - need2 - need3, excludeTile);
        counts[first]++;
        if (has2) counts[t2]++;
        if (has3) counts[t3]++;
        if (ok) return true;
      }
    }

    // 2b. (first-1, first, first+1)：因 first 为最小非零槽，first-1 必为 0，需 1 张百搭
    if (rank >= 1 && rank <= 7 && baidaCount >= 1) {
      const t1 = first - 1;
      const t3 = first + 1;
      const has3 = counts[t3] > 0;
      const need3 = has3 ? 0 : 1;
      const validSub =
        t1 !== excludeTile && (need3 === 0 || t3 !== excludeTile) && (!isRobbed || has3);
      if (validSub && baidaCount >= 1 + need3) {
        counts[first]--;
        if (has3) counts[t3]--;
        const ok = canFormAllMelds(counts, baidaCount - 1 - need3, excludeTile);
        counts[first]++;
        if (has3) counts[t3]++;
        if (ok) return true;
      }
    }

    // 2c. (first-2, first-1, first)：first-2 与 first-1 均为 0，需 2 张百搭（被抢的牌不允许此组合）
    if (rank >= 2 && baidaCount >= 2 && !isRobbed) {
      const t1 = first - 2;
      const t2 = first - 1;
      if (t1 !== excludeTile && t2 !== excludeTile) {
        counts[first]--;
        const ok = canFormAllMelds(counts, baidaCount - 2, excludeTile);
        counts[first]++;
        if (ok) return true;
      }
    }
  }

  return false;
}

/**
 * 标准胡牌判定（4 面子 + 1 雀头，允许百搭；支持抢杠排除百搭替代 excludeTile）。
 * 调用方应保证 hand.length % 3 === 2 且 hand.length >= 2。
 */
export function canFormStandardWin(
  hand: readonly Tile[],
  baida: Tile,
  excludeTile: Tile = TILE_NONE,
): boolean {
  if (hand.length < 2 || hand.length % 3 !== 2) return false;
  const { counts, baidaCount } = splitHandCounts(hand, baida);

  // 1. 尝试 2 张百搭做将牌（百搭可变为任意非 excludeTile 的牌）
  if (baidaCount >= 2) {
    if (canFormAllMelds(counts, baidaCount - 2, excludeTile)) {
      return true;
    }
  }

  // 2. 枚举每一种实体牌作为将牌
  for (let p = 0; p < TILE_TYPE_COUNT; p++) {
    const c = counts[p];
    if (c === 0) continue;

    // 2a. 两张实体牌做将
    if (c >= 2) {
      counts[p] -= 2;
      const ok = canFormAllMelds(counts, baidaCount, excludeTile);
      counts[p] += 2;
      if (ok) return true;
    }

    // 2b. 1 张实体牌 + 1 张百搭做将（若 p === excludeTile，则百搭不可替代 p）
    if (baidaCount >= 1 && p !== excludeTile) {
      counts[p] -= 1;
      const ok = canFormAllMelds(counts, baidaCount - 1, excludeTile);
      counts[p] += 1;
      if (ok) return true;
    }
  }

  return false;
}

/**
 * 闭式 O(34) 碰碰胡（全刻子 + 1 对将，含 4 张同牌与百搭）判定。
 */
export function canFormAllPongsHand(hand: readonly Tile[], baida: Tile): boolean {
  if (hand.length < 2 || hand.length % 3 !== 2) return false;
  const { counts, baidaCount } = splitHandCounts(hand, baida);

  const checkAllTriplets = (remBaida: number): boolean => {
    let needed = 0;
    for (let i = 0; i < TILE_TYPE_COUNT; i++) {
      const c = counts[i];
      if (c === 1) needed += 2;
      else if (c === 2) needed += 1;
      else if (c === 4) needed += 2; // 3 张刻子 + 1 张需配 2 张百搭
    }
    return needed <= remBaida && (remBaida - needed) % 3 === 0;
  };

  if (baidaCount >= 2 && checkAllTriplets(baidaCount - 2)) {
    return true;
  }

  for (let p = 0; p < TILE_TYPE_COUNT; p++) {
    const c = counts[p];
    if (c === 0) continue;
    if (c >= 2) {
      counts[p] -= 2;
      const ok = checkAllTriplets(baidaCount);
      counts[p] += 2;
      if (ok) return true;
    }
    if (baidaCount >= 1) {
      counts[p] -= 1;
      const ok = checkAllTriplets(baidaCount - 1);
      counts[p] += 1;
      if (ok) return true;
    }
  }

  return false;
}

const SUIT_COMBINATION_CACHE_LIMIT = 8192;
const suitCombinationCache = new Map<number, ReadonlyArray<readonly [number, number]>>();

/**
 * 对单门数牌，返回每种可组成的完整面子数及其对应的最大搭子数。
 */
function analyzeSuitCombinations(
  suitCounts: Int8Array,
  offset: number,
  allowSequences: boolean,
): ReadonlyArray<readonly [number, number]> {
  // 同一门的点数分布可在不同花色、弃牌和进张评估间复用。每个点数最多占四位。
  let key = Number(allowSequences);
  for (let rank = 0; rank < 9; rank++) {
    key = key * 16 + suitCounts[offset + rank];
  }
  const cached = suitCombinationCache.get(key);
  if (cached) return cached;

  const bestT2ForM3 = new Int8Array(5).fill(-1);

  const dfs = (idx: number, m3: number, t2: number) => {
    // 跳过 0 槽
    while (idx < 9 && suitCounts[offset + idx] === 0) idx++;
    if (idx >= 9) {
      if (m3 <= 4 && t2 > bestT2ForM3[m3]) {
        bestT2ForM3[m3] = t2;
      }
      return;
    }

    const pos = offset + idx;
    const c = suitCounts[pos];

    // 剪枝：即便后续全部凑面子/搭子也超不过已知上界时仍快速完成（单门最多 14 张，分支极小）
    // 1. 刻子 AAA
    if (c >= 3) {
      suitCounts[pos] -= 3;
      dfs(idx, m3 + 1, t2);
      suitCounts[pos] += 3;
    }
    // 2. 顺子 ABC
    if (allowSequences && idx <= 6 && suitCounts[pos + 1] > 0 && suitCounts[pos + 2] > 0) {
      suitCounts[pos]--;
      suitCounts[pos + 1]--;
      suitCounts[pos + 2]--;
      dfs(idx, m3 + 1, t2);
      suitCounts[pos]++;
      suitCounts[pos + 1]++;
      suitCounts[pos + 2]++;
    }
    // 3. 对子搭子 AA
    if (c >= 2) {
      suitCounts[pos] -= 2;
      dfs(idx, m3, t2 + 1);
      suitCounts[pos] += 2;
    }
    // 4. 两面/边张搭子 AB
    if (allowSequences && idx <= 7 && suitCounts[pos + 1] > 0) {
      suitCounts[pos]--;
      suitCounts[pos + 1]--;
      dfs(idx, m3, t2 + 1);
      suitCounts[pos]++;
      suitCounts[pos + 1]++;
    }
    // 5. 嵌张搭子 A_C
    if (allowSequences && idx <= 6 && suitCounts[pos + 2] > 0) {
      suitCounts[pos]--;
      suitCounts[pos + 2]--;
      dfs(idx, m3, t2 + 1);
      suitCounts[pos]++;
      suitCounts[pos + 2]++;
    }
    // 6. 不再使用当前槽位的剩余牌（全部留作孤张/单张填槽），直接跳到下一个点数
    dfs(idx + 1, m3, t2);
  };

  dfs(0, 0, 0);

  const pairs: Array<[number, number]> = [];
  for (let m3 = 0; m3 <= 4; m3++) {
    if (bestT2ForM3[m3] >= 0) {
      pairs.push([m3, bestT2ForM3[m3]]);
    }
  }
  if (suitCombinationCache.size >= SUIT_COMBINATION_CACHE_LIMIT) {
    suitCombinationCache.clear();
  }
  suitCombinationCache.set(key, pairs);
  return pairs;
}

/**
 * 计算在给定非百搭 counts、目标面子数 needMelds（0..4）下，
 * 最多可将多少张实体牌填入“needMelds 组面子 + 1 组雀头”的骨架中。
 */
function maxUsableNonBaidaTiles(
  counts: Int8Array,
  needMelds: number,
  allowSequences: boolean,
): number {
  let totalNonBaida = 0;
  for (let i = 0; i < TILE_TYPE_COUNT; i++) totalNonBaida += counts[i];
  if (totalNonBaida === 0) return 0;

  // 给定当前 counts（已扣除可选雀头），求最佳 (m3, t2) 对应的可填槽实体牌数
  const evalWithoutPair = (pairTilesUsed: number): number => {
    const manCombos = analyzeSuitCombinations(counts, 0, allowSequences);
    const pinCombos = analyzeSuitCombinations(counts, 9, allowSequences);
    const souCombos = analyzeSuitCombinations(counts, 18, allowSequences);

    // 字牌无顺子，直接贪心：3 张为刻子，2 张为对子搭子
    let honorM3 = 0;
    let honorT2 = 0;
    for (let i = 27; i < 34; i++) {
      const c = counts[i];
      if (c >= 3) honorM3++;
      else if (c === 2) honorT2++;
    }

    const remNonBaida = totalNonBaida - pairTilesUsed;
    const remPairSlot = pairTilesUsed === 2 ? 0 : 1;
    let bestUsable = pairTilesUsed;

    for (const [m0, t0] of manCombos) {
      for (const [m1, t1] of pinCombos) {
        if (m0 + m1 > needMelds) continue;
        for (const [m2, t2] of souCombos) {
          const m3 = Math.min(needMelds, m0 + m1 + m2 + honorM3);
          const rawT2 = t0 + t1 + t2 + honorT2;
          const t2Used = Math.min(rawT2, needMelds - m3);
          const usedInMelds = 3 * m3 + 2 * t2Used;
          const leftovers = remNonBaida - usedInMelds;
          const emptyMeldSlots = needMelds - m3 - t2Used;
          const singleBonus = Math.min(leftovers, emptyMeldSlots + remPairSlot);
          const usable = pairTilesUsed + usedInMelds + singleBonus;
          if (usable > bestUsable) bestUsable = usable;
        }
      }
    }
    return bestUsable;
  };

  // 情况 1：不用实体对子作将（将牌由 1 张孤张+1 百搭 或 2 张百搭填补）
  let best = evalWithoutPair(0);

  // 情况 2：枚举每张 count >= 2 的牌作为实体将牌
  for (let p = 0; p < TILE_TYPE_COUNT; p++) {
    if (counts[p] >= 2) {
      counts[p] -= 2;
      const u = evalWithoutPair(2);
      counts[p] += 2;
      if (u > best) best = u;
    }
  }

  return best;
}

/**
 * 含百搭精确标准向听数（支持 13-3m 张待摸手牌，也支持 14-3m 张手牌）。
 * - 返回 `-1` 表示已胡牌；
 * - 返回 `0` 表示听牌（差 1 张胡）；
 * - 返回 `k > 0` 表示 k 向听。
 */
export function computeStandardShanten(
  hand: readonly Tile[],
  meldCount: number,
  baida: Tile,
  allowSequences = true,
): number {
  const needMelds = Math.max(0, 4 - meldCount);
  const targetTiles = needMelds * 3 + 2;
  const { counts, baidaCount } = splitHandCounts(hand, baida);

  // 对满张手牌先用精确胡牌校验确保 -1 绝对准确
  if (hand.length === targetTiles) {
    if (allowSequences ? canFormStandardWin(hand, baida) : canFormAllPongsHand(hand, baida)) {
      return -1;
    }
  }

  const usable = maxUsableNonBaidaTiles(counts, needMelds, allowSequences);
  const filled = Math.min(targetTiles, usable + baidaCount);
  const missing = targetTiles - filled;
  return Math.max(hand.length === targetTiles ? 0 : 0, missing - 1);
}

/**
 * 字一色向听数（乱字一色，不要求面子结构，只需手牌+副露全为字牌或百搭）。
 */
export function computeZiYiSeShanten(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
): number {
  for (const m of melds) {
    if (m.tile !== null && m.tile !== baida && !isHonorTile(m.tile)) {
      return 99;
    }
  }
  let nonHonorCount = 0;
  for (let i = 0; i < hand.length; i++) {
    const t = hand[i];
    if (t !== baida && !isHonorTile(t)) {
      nonHonorCount++;
    }
  }
  const targetTiles = (4 - melds.length) * 3 + 2;
  if (hand.length === targetTiles) {
    return nonHonorCount === 0 ? -1 : nonHonorCount - 1;
  }
  return nonHonorCount;
}

/**
 * 清一色向听数（若已有非同花副露则返回 99）。
 */
export function computeQingYiSeShanten(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
): { shanten: number; suitIndex: number } {
  let fixedSuit = -1;
  for (const m of melds) {
    if (m.tile === null || m.tile === baida) continue;
    if (m.tile >= 27) return { shanten: 99, suitIndex: -1 };
    const s = Math.floor(m.tile / 9);
    if (fixedSuit === -1) fixedSuit = s;
    else if (fixedSuit !== s) return { shanten: 99, suitIndex: -1 };
  }

  const needMelds = Math.max(0, 4 - melds.length);
  const targetTiles = needMelds * 3 + 2;
  const suitsToCheck = fixedSuit !== -1 ? [fixedSuit] : [0, 1, 2];

  let bestShanten = 99;
  let bestSuit = -1;

  for (const suit of suitsToCheck) {
    const filteredCounts = new Int8Array(TILE_TYPE_COUNT);
    let baidaCount = 0;
    const minTile = suit * 9;
    const maxTile = minTile + 8;
    for (let i = 0; i < hand.length; i++) {
      const t = hand[i];
      if (t === baida) baidaCount++;
      else if (t >= minTile && t <= maxTile) filteredCounts[t]++;
    }
    const usable = maxUsableNonBaidaTiles(filteredCounts, needMelds, true);
    const filled = Math.min(targetTiles, usable + baidaCount);
    const shanten = targetTiles - filled - 1;
    if (shanten < bestShanten) {
      bestShanten = shanten;
      bestSuit = suit;
    }
  }

  return { shanten: bestShanten, suitIndex: bestSuit };
}

/**
 * 综合向听数：取标准胡与字一色的最小值。
 */
export function computeEffectiveShanten(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
): number {
  const std = computeStandardShanten(hand, melds.length, baida, true);
  const ziyise = computeZiYiSeShanten(hand, melds, baida);
  return Math.min(std, ziyise);
}
