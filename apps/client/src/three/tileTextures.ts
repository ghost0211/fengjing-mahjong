import * as THREE from 'three';
import type { Tile } from '@fengjing/protocol';
import type { TableSkin, TileStyle } from '../utils/storage.js';

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const WINDS = ['東', '南', '西', '北'];

export interface TileArtPalette {
  faceTop: string;
  faceBottom: string;
  baidaTop: string;
  baidaBottom: string;
  border: string;
  baidaBorder: string;
  ink: string;
  red: string;
  green: string;
  navy: string;
  ringCut: string;
  birdBelly: string;
  whiteFrame: string;
  bodyHex: number;
  bodyRoughness: number;
  bodyClearcoat: number;
  backHexOverride: number | null;
  backEmissiveOverride: number | null;
  backMetalness: number;
  backRoughness: number;
}

export function getTileArtPalette(style: TileStyle): TileArtPalette {
  if (style === 'obsidian-gold') {
    return {
      faceTop: '#242933',
      faceBottom: '#11141a',
      baidaTop: '#3a2c12',
      baidaBottom: '#1b1307',
      border: 'rgba(232, 196, 114, 0.56)',
      baidaBorder: 'rgba(255, 224, 138, 0.92)',
      ink: '#f6dc93',
      red: '#ff5242',
      green: '#38e394',
      navy: '#63b8ff',
      ringCut: '#151922',
      birdBelly: '#363d4a',
      whiteFrame: '#f2cf78',
      bodyHex: 0x1b1f27,
      bodyRoughness: 0.14,
      bodyClearcoat: 0.9,
      backHexOverride: 0xc2933c,
      backEmissiveOverride: 0x261a05,
      backMetalness: 0.45,
      backRoughness: 0.24,
    };
  }
  if (style === 'celadon-porcelain') {
    return {
      faceTop: '#eefaf5',
      faceBottom: '#cde6dc',
      baidaTop: '#f3fbf7',
      baidaBottom: '#d6ebe2',
      border: 'rgba(62, 128, 112, 0.48)',
      baidaBorder: 'rgba(206, 158, 52, 0.82)',
      ink: '#13323d',
      red: '#b92d24',
      green: '#146b4c',
      navy: '#174878',
      ringCut: '#edf9f4',
      birdBelly: '#e6f5ee',
      whiteFrame: '#1d5685',
      bodyHex: 0xd9eee6,
      bodyRoughness: 0.16,
      bodyClearcoat: 0.82,
      backHexOverride: 0x7b3e24,
      backEmissiveOverride: 0x1b0b05,
      backMetalness: 0.08,
      backRoughness: 0.22,
    };
  }
  return {
    faceTop: '#fffefb',
    faceBottom: '#efe4cc',
    baidaTop: '#fffefa',
    baidaBottom: '#f3e8cf',
    border: 'rgba(186, 168, 134, 0.42)',
    baidaBorder: 'rgba(212, 162, 56, 0.72)',
    ink: '#18202b',
    red: '#c52922',
    green: '#1b7a47',
    navy: '#1b3f74',
    ringCut: '#fff9eb',
    birdBelly: '#f6e9c8',
    whiteFrame: '#224b8f',
    bodyHex: 0xfbf5e7,
    bodyRoughness: 0.22,
    bodyClearcoat: 0.55,
    backHexOverride: null,
    backEmissiveOverride: null,
    backMetalness: 0.05,
    backRoughness: 0.2,
  };
}

function drawCircleDot(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
  ringCut: string,
) {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.62, 0, Math.PI * 2);
  ctx.strokeStyle = ringCut;
  ctx.lineWidth = Math.max(2.2, r * 0.16);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.24, 0, Math.PI * 2);
  ctx.fillStyle = ringCut;
  ctx.fill();
}

function drawBambooStalk(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  h: number,
  color: string,
  ringCut: string,
  rotateDeg = 0,
) {
  ctx.save();
  ctx.translate(x, y + h / 2);
  if (rotateDeg !== 0) ctx.rotate((rotateDeg * Math.PI) / 180);

  const w = 22;
  const rx = w / 2;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(-rx, -h / 2, w, h, rx);
  ctx.fill();

  // 中央高光线
  ctx.strokeStyle = ringCut;
  ctx.globalAlpha = 0.65;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, -h / 2 + 10);
  ctx.lineTo(0, h / 2 - 10);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // 竹节凸起
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(-rx - 3, -5, w + 6, 10, 4);
  ctx.fill();

  ctx.strokeStyle = ringCut;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(-rx + 3, 0);
  ctx.lineTo(rx - 3, 0);
  ctx.stroke();

  ctx.restore();
}

function paintTileArtwork(
  ctx: CanvasRenderingContext2D,
  tile: Tile,
  w: number,
  h: number,
  pal: TileArtPalette,
) {
  const sx = w / 60;
  const sy = h / 80;
  const { ink: INK, red: RED, green: GREEN, navy: NAVY, ringCut } = pal;

  // 1. 万子 0..8
  if (tile >= 0 && tile <= 8) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = INK;
    ctx.font = `900 ${Math.round(25 * sx)}px "Noto Serif SC","Songti SC","STSong",serif`;
    ctx.fillText(CN_NUM[tile], w / 2, 26 * sy);

    ctx.fillStyle = RED;
    ctx.font = `900 ${Math.round(29 * sx)}px "Noto Serif SC","Songti SC","STSong",serif`;
    ctx.fillText('萬', w / 2, 57 * sy);
    return;
  }

  // 2. 筒子 9..17
  if (tile >= 9 && tile <= 17) {
    const rank = tile - 8;
    if (rank === 1) {
      const cx = w / 2;
      const cy = h / 2;
      ctx.beginPath();
      ctx.arc(cx, cy, 20.5 * sx, 0, Math.PI * 2);
      ctx.fillStyle = GREEN;
      ctx.fill();

      ctx.save();
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.arc(cx, cy, 17 * sx, 0, Math.PI * 2);
      ctx.strokeStyle = ringCut;
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(cx, cy, 12.6 * sx, 0, Math.PI * 2);
      ctx.fillStyle = RED;
      ctx.fill();

      for (let deg = 0; deg < 360; deg += 45) {
        const rad = (deg * Math.PI) / 180;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(rad) * 8 * sx, cy + Math.sin(rad) * 8 * sy, 2.2 * sx, 0, Math.PI * 2);
        ctx.fillStyle = ringCut;
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(cx, cy, 4.3 * sx, 0, Math.PI * 2);
      ctx.fillStyle = '#f2d282';
      ctx.fill();
      ctx.strokeStyle = ringCut;
      ctx.lineWidth = 3;
      ctx.stroke();
      return;
    }

    const layouts: Record<number, Array<[number, number, number, string]>> = {
      2: [[30, 23, 12, GREEN], [30, 57, 12, NAVY]],
      3: [[17, 19, 9.2, GREEN], [30, 40, 9.2, RED], [43, 61, 9.2, NAVY]],
      4: [[18, 22, 9.8, NAVY], [42, 22, 9.8, GREEN], [18, 58, 9.8, GREEN], [42, 58, 9.8, NAVY]],
      5: [[17, 19, 8.4, NAVY], [43, 19, 8.4, GREEN], [30, 40, 8.4, RED], [17, 61, 8.4, GREEN], [43, 61, 8.4, NAVY]],
      6: [[19, 17, 7.9, GREEN], [41, 17, 7.9, GREEN], [19, 44, 7.9, RED], [41, 44, 7.9, RED], [19, 64, 7.9, RED], [41, 64, 7.9, RED]],
      7: [[15, 14, 6.6, GREEN], [30, 21, 6.6, GREEN], [45, 28, 6.6, GREEN], [19, 47, 7.4, RED], [41, 47, 7.4, RED], [19, 65, 7.4, RED], [41, 65, 7.4, RED]],
      8: [[19, 15, 7.0, NAVY], [41, 15, 7.0, NAVY], [19, 32, 7.0, NAVY], [41, 32, 7.0, NAVY], [19, 49, 7.0, NAVY], [41, 49, 7.0, NAVY], [19, 65, 7.0, NAVY], [41, 65, 7.0, NAVY]],
      9: [
        [14, 17, 7.0, GREEN], [30, 17, 7.0, GREEN], [46, 17, 7.0, GREEN],
        [14, 40, 7.0, RED], [30, 40, 7.0, RED], [46, 40, 7.0, RED],
        [14, 63, 7.0, NAVY], [30, 63, 7.0, NAVY], [46, 63, 7.0, NAVY],
      ],
    };

    for (const [x, y, r, col] of layouts[rank] ?? []) {
      drawCircleDot(ctx, x * sx, y * sy, r * sx, col, ringCut);
    }
    return;
  }

  // 3. 条/索子 18..26
  if (tile >= 18 && tile <= 26) {
    const rank = tile - 17;
    if (rank === 1) {
      // 幺鸡（青羽孔雀）
      ctx.save();
      ctx.scale(sx, sy);
      ctx.fillStyle = 'rgba(27,122,71,0.08)';
      ctx.beginPath();
      ctx.arc(30, 40, 22, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = GREEN;
      ctx.beginPath();
      ctx.moveTo(24, 44);
      ctx.bezierCurveTo(14, 54, 14, 66, 24, 69);
      ctx.bezierCurveTo(28, 62, 30, 56, 32, 48);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = NAVY;
      ctx.beginPath();
      ctx.moveTo(36, 44);
      ctx.bezierCurveTo(46, 54, 46, 66, 36, 69);
      ctx.bezierCurveTo(32, 62, 30, 56, 28, 48);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = RED;
      ctx.beginPath();
      ctx.arc(20, 61, 2.5, 0, Math.PI * 2);
      ctx.arc(40, 61, 2.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = GREEN;
      ctx.beginPath();
      ctx.ellipse(30, 42, 10.5, 12.5, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = pal.birdBelly;
      ctx.beginPath();
      ctx.ellipse(30, 44, 6.2, 7.8, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = RED;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(25, 43);
      ctx.quadraticCurveTo(30, 48, 35, 43);
      ctx.stroke();

      ctx.fillStyle = GREEN;
      ctx.beginPath();
      ctx.arc(30, 24, 7.4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#fffdf6';
      ctx.beginPath();
      ctx.arc(32.5, 23, 1.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#111';
      ctx.beginPath();
      ctx.arc(33, 23, 0.9, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = RED;
      ctx.beginPath();
      ctx.moveTo(37, 23);
      ctx.lineTo(44, 25);
      ctx.lineTo(37, 27);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = RED;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(28, 17); ctx.lineTo(24, 10);
      ctx.moveTo(30, 16); ctx.lineTo(30, 9);
      ctx.moveTo(32, 17); ctx.lineTo(36, 11);
      ctx.stroke();
      ctx.restore();
      return;
    }

    const stalks: Record<number, Array<[number, number, number, string, number?]>> = {
      2: [[30, 12, 24, NAVY], [30, 44, 24, GREEN]],
      3: [[30, 12, 24, NAVY], [18, 44, 24, GREEN], [42, 44, 24, GREEN]],
      4: [[19, 12, 24, NAVY], [41, 12, 24, GREEN], [19, 44, 24, GREEN], [41, 44, 24, NAVY]],
      5: [[15, 12, 24, GREEN], [45, 12, 24, NAVY], [30, 28, 24, RED], [15, 44, 24, NAVY], [45, 44, 24, GREEN]],
      6: [[15, 12, 24, GREEN], [30, 12, 24, GREEN], [45, 12, 24, GREEN], [15, 44, 24, NAVY], [30, 44, 24, NAVY], [45, 44, 24, NAVY]],
      7: [
        [30, 8, 18, RED],
        [15, 31, 18, GREEN], [30, 31, 18, NAVY], [45, 31, 18, GREEN],
        [15, 54, 18, GREEN], [30, 54, 18, NAVY], [45, 54, 18, GREEN],
      ],
      8: [
        [14, 11, 22, GREEN], [46, 11, 22, GREEN],
        [24, 15, 19, NAVY, -28], [36, 15, 19, NAVY, 28],
        [14, 46, 22, GREEN], [46, 46, 22, GREEN],
        [24, 45, 19, NAVY, 28], [36, 45, 19, NAVY, -28],
      ],
      9: [
        [14, 9, 18, GREEN], [30, 9, 18, RED], [46, 9, 18, NAVY],
        [14, 31, 18, GREEN], [30, 31, 18, RED], [46, 31, 18, NAVY],
        [14, 53, 18, GREEN], [30, 53, 18, RED], [46, 53, 18, NAVY],
      ],
    };

    for (const [x, y, sh, col, rot] of stalks[rank] ?? []) {
      drawBambooStalk(ctx, x * sx, y * sy, sh * sy, col, ringCut, rot ?? 0);
    }
    return;
  }

  // 4. 风牌 27..30
  if (tile >= 27 && tile <= 30) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = INK;
    ctx.font = `900 ${Math.round(42 * sx)}px "Noto Serif SC","Songti SC","STSong",serif`;
    ctx.fillText(WINDS[tile - 27], w / 2, h / 2 + 2 * sy);
    return;
  }

  // 5. 箭牌 31..33
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (tile === 31) {
    ctx.fillStyle = RED;
    ctx.font = `900 ${Math.round(44 * sx)}px "Noto Serif SC","Songti SC","STSong",serif`;
    ctx.fillText('中', w / 2, h / 2 + 2 * sy);
  } else if (tile === 32) {
    ctx.fillStyle = GREEN;
    ctx.font = `900 ${Math.round(42 * sx)}px "Noto Serif SC","Songti SC","STSong",serif`;
    ctx.fillText('發', w / 2, h / 2 + 2 * sy);
  } else {
    // 白板（经典青花/鎏金双框）
    ctx.strokeStyle = pal.whiteFrame;
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.roundRect(11 * sx, 12 * sy, 38 * sx, 56 * sy, 14);
    ctx.stroke();

    ctx.save();
    ctx.setLineDash([10, 7]);
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(16 * sx, 17 * sy, 28 * sx, 46 * sy, 8);
    ctx.stroke();
    ctx.restore();
  }
}

export class TileTextureAtlas {
  private readonly cache = new Map<string, THREE.CanvasTexture>();
  private readonly maxAnisotropy: number;

  constructor(maxAnisotropy: number) {
    this.maxAnisotropy = Math.min(8, Math.max(1, maxAnisotropy));
  }

  getFaceTexture(
    tile: Tile,
    isBaida: boolean,
    style: TileStyle = 'jade-ivory',
  ): THREE.CanvasTexture {
    const key = `${style}-${tile}-${isBaida ? 1 : 0}`;
    const cached = this.cache.get(key);
    if (cached) return cached;

    const pal = getTileArtPalette(style);
    const w = 256;
    const h = 340;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    // 牌面釉底（支持 象牙翠玉 / 玄墨鎏金 / 龙泉青瓷 三套独立工艺）
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    if (isBaida) {
      grad.addColorStop(0, pal.baidaTop);
      grad.addColorStop(1, pal.baidaBottom);
    } else {
      grad.addColorStop(0, pal.faceTop);
      grad.addColorStop(1, pal.faceBottom);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 龙泉青瓷微冰裂角饰 / 玄墨鎏金内框细纹
    ctx.strokeStyle = isBaida ? pal.baidaBorder : pal.border;
    ctx.lineWidth = style === 'obsidian-gold' ? 7 : 6;
    ctx.beginPath();
    ctx.roundRect(10, 10, w - 20, h - 20, 18);
    ctx.stroke();

    if (style === 'obsidian-gold') {
      ctx.strokeStyle = 'rgba(246, 218, 146, 0.22)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(19, 19, w - 38, h - 38, 12);
      ctx.stroke();
    } else if (style === 'celadon-porcelain') {
      ctx.strokeStyle = 'rgba(62, 138, 122, 0.2)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(18, 18, w - 36, h - 36, 13);
      ctx.stroke();
    }

    // 牌面矢量图案
    paintTileArtwork(ctx, tile, w, h, pal);

    // 百搭鎏金角标「搭」
    if (isBaida) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(w - 76, 0);
      ctx.lineTo(w, 0);
      ctx.lineTo(w, 76);
      ctx.closePath();
      const g2 = ctx.createLinearGradient(w - 76, 0, w, 76);
      g2.addColorStop(0, '#fae4a2');
      g2.addColorStop(1, '#c9922c');
      ctx.fillStyle = g2;
      ctx.fill();

      ctx.fillStyle = '#382204';
      ctx.font = '900 28px "Noto Sans SC","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('搭', w - 24, 26);
      ctx.restore();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.maxAnisotropy;
    tex.needsUpdate = true;
    this.cache.set(key, tex);
    return tex;
  }

  dispose(): void {
    for (const tex of this.cache.values()) {
      tex.dispose();
    }
    this.cache.clear();
  }
}

export interface SkinPalette3D {
  feltCenter: string;
  feltEdge: string;
  feltWeave: string;
  woodFrame: number;
  woodTrim: number;
  tileBack: number;
  tileBackEmissive: number;
  ambientHex: number;
}

export function getSkinPalette3D(skin: TableSkin): SkinPalette3D {
  if (skin === 'cinnabar') {
    return {
      feltCenter: '#67241f',
      feltEdge: '#270a09',
      feltWeave: 'rgba(255, 224, 170, 0.05)',
      woodFrame: 0x26120e,
      woodTrim: 0xd6b066,
      tileBack: 0x8e2c22,
      tileBackEmissive: 0x1c0604,
      ambientHex: 0xffeedd,
    };
  }
  if (skin === 'night-blue') {
    return {
      feltCenter: '#203f79',
      feltEdge: '#0b1633',
      feltWeave: 'rgba(200, 224, 255, 0.055)',
      woodFrame: 0x121b30,
      woodTrim: 0xd8c088,
      tileBack: 0x27519c,
      tileBackEmissive: 0x071329,
      ambientHex: 0xe6f0ff,
    };
  }
  return {
    feltCenter: '#225847',
    feltEdge: '#0c231b',
    feltWeave: 'rgba(242, 220, 165, 0.045)',
    woodFrame: 0x2b1b12,
    woodTrim: 0xd9b66c,
    tileBack: 0x1f7455,
    tileBackEmissive: 0x061f16,
    ambientHex: 0xfff8eb,
  };
}

/** 生成带有细腻呢绒纹理与海派暗纹的 3D 桌面贴图 */
export function createFeltTexture(skin: TableSkin): THREE.CanvasTexture {
  const palette = getSkinPalette3D(skin);
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const rad = ctx.createRadialGradient(size / 2, size / 2, 60, size / 2, size / 2, size * 0.68);
  rad.addColorStop(0, palette.feltCenter);
  rad.addColorStop(1, palette.feltEdge);
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, size, size);

  // 细微呢绒织纹
  ctx.strokeStyle = palette.feltWeave;
  ctx.lineWidth = 1;
  for (let i = 0; i < size; i += 8) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  // 新中式双金线桌面框与角落回纹
  ctx.strokeStyle = 'rgba(216, 181, 108, 0.28)';
  ctx.lineWidth = 4;
  ctx.strokeRect(46, 46, size - 92, size - 92);
  ctx.strokeStyle = 'rgba(216, 181, 108, 0.14)';
  ctx.lineWidth = 2;
  ctx.strokeRect(62, 62, size - 124, size - 124);

  // 牌河内框细线（贴合 3 行 18 张弃牌与左上角百搭台外围）
  ctx.strokeStyle = 'rgba(216, 181, 108, 0.18)';
  ctx.lineWidth = 2;
  ctx.strokeRect(262, 262, size - 524, size - 524);

  // 中央淡雅水印「枫泾麻将」
  ctx.fillStyle = 'rgba(245, 221, 160, 0.07)';
  ctx.font = '900 48px "Noto Serif SC","Songti SC",serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('枫泾麻将', size / 2, size / 2 - 210);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** 渲染中央自动麻将机电子罗盘面板 */
export function paintCompassCanvas(
  canvas: HTMLCanvasElement,
  wallCount: number,
  countdownSec: number | null,
  activeRelDir: number, // 0=下(本家), 1=右, 2=上, 3=左
  windsRel: [string, string, string, string],
) {
  const ctx = canvas.getContext('2d')!;
  const s = canvas.width;
  ctx.clearRect(0, 0, s, s);

  // 黑曜石底盘 + 鎏金细框
  const g = ctx.createRadialGradient(s / 2, s / 2, 14, s / 2, s / 2, s * 0.55);
  g.addColorStop(0, '#172b24');
  g.addColorStop(1, '#08120e');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);

  ctx.strokeStyle = '#d8b56c';
  ctx.lineWidth = 8;
  ctx.strokeRect(10, 10, s - 20, s - 20);

  // 四个方向风位（高亮当前回合方）
  const dirMeta: Array<{ x: number; y: number; bar: [number, number, number, number] }> = [
    { x: s / 2, y: s - 38, bar: [52, s - 14, s - 104, 10] }, // 0 下
    { x: s - 38, y: s / 2, bar: [s - 14, 52, 10, s - 104] }, // 1 右
    { x: s / 2, y: 40, bar: [52, 4, s - 104, 10] },          // 2 上
    { x: 38, y: s / 2, bar: [4, 52, 10, s - 104] },          // 3 左
  ];

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  dirMeta.forEach((d, idx) => {
    const lit = idx === activeRelDir;
    if (lit) {
      ctx.fillStyle = '#f8df9b';
      ctx.shadowColor = '#f5ca64';
      ctx.shadowBlur = 16;
      ctx.fillRect(d.bar[0], d.bar[1], d.bar[2], d.bar[3]);
      ctx.shadowBlur = 0;
    }
    ctx.fillStyle = lit ? '#ffe6a3' : 'rgba(201, 190, 166, 0.45)';
    ctx.font = `900 ${lit ? 38 : 30}px "Noto Serif SC","Songti SC",serif`;
    ctx.fillText(windsRel[idx], d.x, d.y);
  });

  // 中心余牌与倒计时数字
  ctx.fillStyle = '#f5dda0';
  ctx.font = '900 72px "Noto Sans SC",sans-serif';
  ctx.fillText(String(wallCount), s / 2, s / 2 - 8);

  ctx.fillStyle = countdownSec !== null && countdownSec <= 5 ? '#ff7c66' : '#a8c9bc';
  ctx.font = '700 24px "Noto Sans SC",sans-serif';
  ctx.fillText(countdownSec !== null ? `倒计时 ${countdownSec}s` : '剩余牌墙', s / 2, s / 2 + 44);
}
