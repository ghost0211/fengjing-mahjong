import {
  DEFAULT_SCORE_CAP,
  FAN_LABELS,
  TILE_NONE,
  TILE_TYPE_COUNT,
  getNumericSuitIndex,
  isHonorTile,
  type FanItem,
  type KongOption,
  type Meld,
  type ScoreCap,
  type Tile,
} from '@fengjing/protocol';
import { canFormAllPongsHand, canFormStandardWin } from './handMath.js';

/** 旧调用方使用的默认封顶值 */
export const LEZI_CAP = DEFAULT_SCORE_CAP;
export const ROBBING_KONG_MULTIPLIER = 16;

export interface WinContext {
  isZimo: boolean;
  isKongBloom: boolean;
  isRobbingKong: boolean;
  isTianHu: boolean;
  isDiHu: boolean;
  winningTile: Tile;
}

export interface ScoreEvaluation {
  fanItems: FanItem[];
  rawMultiplier: number;
  totalMultiplier: number;
  isLezi: boolean;
}

export interface WaitingTileInfo {
  tile: Tile;
  totalMultiplier: number;
  isLezi: boolean;
  fanLabels: string[];
}

export function countTile(hand: readonly Tile[], target: Tile): number {
  let c = 0;
  for (let i = 0; i < hand.length; i++) {
    if (hand[i] === target) c++;
  }
  return c;
}

/** 百搭不可被碰 */
export function canPong(hand: readonly Tile[], target: Tile, baida: Tile): boolean {
  if (target === baida || target === TILE_NONE) return false;
  return countTile(hand, target) >= 2;
}

/** 百搭不可被明杠 */
export function canMingKong(hand: readonly Tile[], target: Tile, baida: Tile): boolean {
  if (target === baida || target === TILE_NONE) return false;
  return countTile(hand, target) >= 3;
}

/** 找出手牌中所有可暗杠的牌（百搭不可暗杠） */
export function getAnKongTiles(hand: readonly Tile[], baida: Tile): Tile[] {
  const counts = new Int8Array(TILE_TYPE_COUNT);
  for (let i = 0; i < hand.length; i++) {
    const t = hand[i];
    if (t >= 0 && t < TILE_TYPE_COUNT) counts[t]++;
  }
  const result: Tile[] = [];
  for (let t = 0; t < TILE_TYPE_COUNT; t++) {
    if (t !== baida && counts[t] === 4) {
      result.push(t);
    }
  }
  return result;
}

/** 找出手牌中所有可补杠的牌（百搭不可补杠；可选排除刚碰的牌） */
export function getBuKongTiles(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
  excludeTile: Tile = TILE_NONE,
): Tile[] {
  const result: Tile[] = [];
  for (const meld of melds) {
    if (meld.type !== 'pong' || meld.tile === null) continue;
    if (meld.tile === baida || meld.tile === excludeTile) continue;
    if (countTile(hand, meld.tile) >= 1 && !result.includes(meld.tile)) {
      result.push(meld.tile);
    }
  }
  return result;
}

export function getSelfKongOptions(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
  excludeBuKongTile: Tile = TILE_NONE,
): KongOption[] {
  const options: KongOption[] = [];
  for (const t of getAnKongTiles(hand, baida)) {
    options.push({ tile: t, kind: 'an_kong' });
  }
  for (const t of getBuKongTiles(hand, melds, baida, excludeBuKongTile)) {
    options.push({ tile: t, kind: 'bu_kong' });
  }
  return options;
}

/**
 * 字一色（乱字一色）：手牌 + 副露全为字牌或百搭，不要求面子结构。
 */
export function isAllHonors(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
): boolean {
  if (hand.length + melds.length * 3 !== 14) return false;
  for (let i = 0; i < hand.length; i++) {
    const t = hand[i];
    if (t !== baida && !isHonorTile(t)) return false;
  }
  for (const m of melds) {
    if (m.tile !== null && m.tile !== baida && !isHonorTile(m.tile)) {
      return false;
    }
  }
  return true;
}

/**
 * 清一色：手牌 + 副露全为同一门数牌（万/筒/条）或百搭，不含字牌。
 */
export function isFullFlush(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
): boolean {
  let suit = -1;
  const check = (t: Tile): boolean => {
    if (t === baida) return true;
    const s = getNumericSuitIndex(t);
    if (s === -1) return false;
    if (suit === -1) {
      suit = s;
      return true;
    }
    return s === suit;
  };
  for (let i = 0; i < hand.length; i++) {
    if (!check(hand[i])) return false;
  }
  for (const m of melds) {
    if (m.tile !== null && !check(m.tile)) return false;
  }
  return true;
}

/**
 * 大吊车（单吊）：4 组副露 + 手牌仅剩 1 张单吊胡牌（胡牌时手牌 2 张，可含百搭）。
 */
export function isDaDiaoChe(hand: readonly Tile[], melds: readonly Meld[]): boolean {
  return melds.length === 4 && hand.length === 2;
}

/**
 * 碰碰胡：全刻子/杠 + 1 对将（本规则无吃牌，所有副露均为碰/杠）。
 */
export function isAllPongs(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
): boolean {
  if (hand.length + melds.length * 3 !== 14) return false;
  return canFormAllPongsHand(hand, baida);
}

/**
 * 自摸胡牌判定（校验总张数 = 14 - 3*melds + 3*melds = 14）。
 */
export function canWin(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
): boolean {
  if (hand.length + melds.length * 3 !== 14) return false;
  return canFormStandardWin(hand, baida) || isAllHonors(hand, melds, baida);
}

/**
 * 抢杠胡判定：hand（13-3k 张）+ robbedTile。
 * 规则：百搭不能替代被抢杠的牌（robbedTile）；字一色同样支持抢杠。
 */
export function canWinRobKong(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
  robbedTile: Tile,
): boolean {
  if (robbedTile === baida || robbedTile === TILE_NONE) return false;
  if (hand.length + 1 + melds.length * 3 !== 14) return false;
  const fullHand = [...hand, robbedTile];
  if (isAllHonors(fullHand, melds, baida)) return true;
  return canFormStandardWin(fullHand, baida, robbedTile);
}

/**
 * 番型倍率连乘，再按房间设置计算结算倍率。
 */
export function calculateScore(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
  ctx: WinContext,
  scoreCap: ScoreCap = DEFAULT_SCORE_CAP,
): ScoreEvaluation {
  const fanItems: FanItem[] = [];

  if (isAllHonors(hand, melds, baida)) {
    fanItems.push({ key: 'ZiYiSe', label: FAN_LABELS.ZiYiSe, multiplier: 16 });
  }
  if (isAllPongs(hand, melds, baida)) {
    fanItems.push({ key: 'PengPengHu', label: FAN_LABELS.PengPengHu, multiplier: 4 });
  }
  if (isDaDiaoChe(hand, melds)) {
    // 禁吃的规则下，大吊车同时满足碰碰胡。
    fanItems.push({ key: 'DanDiao', label: FAN_LABELS.DanDiao, multiplier: 2 });
  }

  if (isFullFlush(hand, melds, baida)) {
    fanItems.push({ key: 'QingYiSe', label: FAN_LABELS.QingYiSe, multiplier: 8 });
  }

  const baidaCount = countTile(hand, baida);
  if (baidaCount === 0) {
    fanItems.push({ key: 'NoBaida', label: FAN_LABELS.NoBaida, multiplier: 2 });
  } else if (baidaCount >= 3) {
    fanItems.push({ key: 'ThreeBaidas', label: FAN_LABELS.ThreeBaidas, multiplier: 8 });
  }

  if (ctx.isKongBloom) {
    fanItems.push({ key: 'KongBloom', label: FAN_LABELS.KongBloom, multiplier: 2 });
  }
  if (ctx.isRobbingKong) {
    fanItems.push({ key: 'RobbingKong', label: FAN_LABELS.RobbingKong, multiplier: ROBBING_KONG_MULTIPLIER });
  }
  if (ctx.isTianHu) {
    fanItems.push({ key: 'TianHu', label: FAN_LABELS.TianHu, multiplier: 64 });
  }
  if (ctx.isDiHu) {
    fanItems.push({ key: 'DiHu', label: FAN_LABELS.DiHu, multiplier: 64 });
  }

  if (fanItems.length === 0) {
    fanItems.push({ key: 'BaseWin', label: FAN_LABELS.BaseWin, multiplier: 1 });
  }

  let rawMultiplier = 1;
  for (const item of fanItems) {
    rawMultiplier *= item.multiplier;
  }

  const isLezi = scoreCap !== 'unlimited' && rawMultiplier >= scoreCap;
  const totalMultiplier = scoreCap === 'unlimited' ? rawMultiplier : Math.min(scoreCap, rawMultiplier);

  return {
    fanItems,
    rawMultiplier,
    totalMultiplier,
    isLezi,
  };
}

/**
 * 计算待摸手牌（13-3k 张）的所有听牌列表及对应预估自摸番数。
 */
export function getWaitingTiles(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
  scoreCap?: ScoreCap,
): WaitingTileInfo[] {
  if (hand.length + melds.length * 3 !== 13) return [];
  const waits: WaitingTileInfo[] = [];
  const testHand = [...hand, 0];

  for (let t = 0; t < TILE_TYPE_COUNT; t++) {
    testHand[testHand.length - 1] = t;
    if (canWin(testHand, melds, baida)) {
      const evalRes = calculateScore(testHand, melds, baida, {
        isZimo: true,
        isKongBloom: false,
        isRobbingKong: false,
        isTianHu: false,
        isDiHu: false,
        winningTile: t,
      }, scoreCap);
      waits.push({
        tile: t,
        totalMultiplier: evalRes.totalMultiplier,
        isLezi: evalRes.isLezi,
        fanLabels: evalRes.fanItems.map((f) => f.label),
      });
    }
  }
  return waits;
}

/**
 * 当手牌为满张（14-3k）时，计算打出每张不同手牌后的听牌结果（供客户端“打出此牌可听...”提示）。
 */
export function getDiscardTingMap(
  hand: readonly Tile[],
  melds: readonly Meld[],
  baida: Tile,
  scoreCap?: ScoreCap,
): Map<Tile, WaitingTileInfo[]> {
  const result = new Map<Tile, WaitingTileInfo[]>();
  if (hand.length + melds.length * 3 !== 14) return result;

  const seen = new Set<Tile>();
  for (let i = 0; i < hand.length; i++) {
    const discard = hand[i];
    if (seen.has(discard)) continue;
    seen.add(discard);

    const nextHand = hand.slice();
    nextHand.splice(i, 1);
    const waits = getWaitingTiles(nextHand, melds, baida, scoreCap);
    if (waits.length > 0) {
      result.set(discard, waits);
    }
  }
  return result;
}
