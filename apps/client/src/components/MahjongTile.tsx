import React from 'react';
import { tileToZhName, type Tile } from '@fengjing/protocol';

interface MahjongTileProps {
  tile: Tile | null;
  size?: 'hand' | 'meld' | 'river' | 'mini';
  faceDown?: boolean;
  isBaida?: boolean;
  selected?: boolean;
  highlighted?: boolean;
  recommended?: boolean;
  isJustDrawn?: boolean;
  isLastDiscard?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  onDoubleClick?: () => void;
}

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 精准渲染万/筒/条/风/箭 34 种高清矢量麻将牌面 */
function renderTileFaceSvg(tile: Tile): React.ReactNode {
  // 1. 万子 0..8
  if (tile >= 0 && tile <= 8) {
    const ch = CN_NUM[tile];
    return (
      <svg viewBox="0 0 60 80" className="mj-svg" aria-hidden="true">
        <text
          x="30"
          y="33"
          textAnchor="middle"
          fontSize="26"
          fontWeight="900"
          fill="var(--tile-ink, #1b2430)"
          fontFamily="var(--font-serif)"
        >
          {ch}
        </text>
        <text
          x="30"
          y="67"
          textAnchor="middle"
          fontSize="30"
          fontWeight="900"
          fill="var(--tile-red, #c42b23)"
          fontFamily="var(--font-serif)"
        >
          萬
        </text>
      </svg>
    );
  }

  // 2. 筒子 9..17
  if (tile >= 9 && tile <= 17) {
    const rank = tile - 8; // 1..9
    const RED = 'var(--tile-red, #c72c25)';
    const GREEN = 'var(--tile-green, #1e7b49)';
    const NAVY = 'var(--tile-navy, #1e3e72)';
    const CUT = 'var(--tile-ring-cut, #fff9ec)';

    const Dot = (cx: number, cy: number, r: number, color: string, key: string) => (
      <g key={key}>
        <circle cx={cx} cy={cy} r={r} fill={color} />
        <circle cx={cx} cy={cy} r={r * 0.62} fill="none" stroke={CUT} strokeWidth={Math.max(1.3, r * 0.16)} />
        <circle cx={cx} cy={cy} r={r * 0.24} fill={CUT} />
      </g>
    );

    if (rank === 1) {
      // 大筒（梅花轮盘）
      const petals = [0, 45, 90, 135, 180, 225, 270, 315];
      return (
        <svg viewBox="0 0 60 80" className="mj-svg" aria-hidden="true">
          <circle cx="30" cy="40" r="21" fill={GREEN} />
          <circle cx="30" cy="40" r="17.5" fill="none" stroke={CUT} strokeWidth="1.6" strokeDasharray="3.2 2.4" />
          <circle cx="30" cy="40" r="13" fill={RED} />
          {petals.map((deg) => {
            const rad = (deg * Math.PI) / 180;
            return (
              <circle
                key={deg}
                cx={30 + Math.cos(rad) * 8}
                cy={40 + Math.sin(rad) * 8}
                r="2.2"
                fill={CUT}
              />
            );
          })}
          <circle cx="30" cy="40" r="4.2" fill="#f2d282" stroke={CUT} strokeWidth="1.2" />
        </svg>
      );
    }

    const layouts: Record<number, Array<[number, number, number, string]>> = {
      2: [
        [30, 23, 12.5, GREEN],
        [30, 57, 12.5, NAVY],
      ],
      3: [
        [17, 18, 9.5, GREEN],
        [30, 40, 9.5, RED],
        [43, 62, 9.5, NAVY],
      ],
      4: [
        [18, 22, 10, NAVY],
        [42, 22, 10, GREEN],
        [18, 58, 10, GREEN],
        [42, 58, 10, NAVY],
      ],
      5: [
        [17, 18, 8.6, NAVY],
        [43, 18, 8.6, GREEN],
        [30, 40, 8.6, RED],
        [17, 62, 8.6, GREEN],
        [43, 62, 8.6, NAVY],
      ],
      6: [
        [19, 17, 8.2, GREEN],
        [41, 17, 8.2, GREEN],
        [19, 44, 8.2, RED],
        [41, 44, 8.2, RED],
        [19, 64, 8.2, RED],
        [41, 64, 8.2, RED],
      ],
      7: [
        [15, 14, 6.8, GREEN],
        [30, 21, 6.8, GREEN],
        [45, 28, 6.8, GREEN],
        [19, 47, 7.6, RED],
        [41, 47, 7.6, RED],
        [19, 65, 7.6, RED],
        [41, 65, 7.6, RED],
      ],
      8: [
        [19, 14, 7.2, NAVY],
        [41, 14, 7.2, NAVY],
        [19, 31, 7.2, NAVY],
        [41, 31, 7.2, NAVY],
        [19, 49, 7.2, NAVY],
        [41, 49, 7.2, NAVY],
        [19, 66, 7.2, NAVY],
        [41, 66, 7.2, NAVY],
      ],
      9: [
        [14, 17, 7.2, GREEN], [30, 17, 7.2, GREEN], [46, 17, 7.2, GREEN],
        [14, 40, 7.2, RED], [30, 40, 7.2, RED], [46, 40, 7.2, RED],
        [14, 63, 7.2, NAVY], [30, 63, 7.2, NAVY], [46, 63, 7.2, NAVY],
      ],
    };

    const pts = layouts[rank] ?? [];
    return (
      <svg viewBox="0 0 60 80" className="mj-svg" aria-hidden="true">
        {pts.map(([cx, cy, r, col], idx) => Dot(cx, cy, r, col, `${rank}-${idx}`))}
      </svg>
    );
  }

  // 3. 条/索子 18..26
  if (tile >= 18 && tile <= 26) {
    const rank = tile - 17; // 1..9
    const RED = 'var(--tile-red, #c72c25)';
    const GREEN = 'var(--tile-green, #1c7c48)';
    const NAVY = 'var(--tile-navy, #1b3f73)';
    const CUT = 'var(--tile-ring-cut, #fff8e8)';

    if (rank === 1) {
      // 幺鸡（典雅青羽孔雀剪影）
      return (
        <svg viewBox="0 0 60 80" className="mj-svg" aria-hidden="true">
          <circle cx="30" cy="40" r="23" fill="rgba(28,124,72,0.08)" />
          {/* 尾羽 */}
          <path d="M24 44 C14 54 14 66 24 70 C28 62 30 56 32 48 Z" fill={GREEN} />
          <path d="M36 44 C46 54 46 66 36 70 C32 62 30 56 28 48 Z" fill={NAVY} />
          <circle cx="20" cy="61" r="2.6" fill={RED} />
          <circle cx="40" cy="61" r="2.6" fill={RED} />
          {/* 鸟身 */}
          <ellipse cx="30" cy="42" rx="11" ry="13" fill={GREEN} />
          <ellipse cx="30" cy="44" rx="6.5" ry="8" fill="var(--tile-bird-belly, #f6e9c8)" />
          {/* 胸羽纹 */}
          <path d="M25 43 Q30 48 35 43" fill="none" stroke={RED} strokeWidth="2.2" strokeLinecap="round" />
          {/* 头部与羽冠 */}
          <circle cx="30" cy="24" r="7.5" fill={GREEN} />
          <circle cx="32.5" cy="23" r="1.8" fill="#fffdf6" />
          <circle cx="33" cy="23" r="0.9" fill="#111" />
          <path d="M37 23 L44 25 L37 27 Z" fill={RED} />
          <path d="M28 17 L24 10 M30 16 L30 9 M32 17 L36 11" stroke={RED} strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    }

    const Stalk = (x: number, y: number, h: number, color: string, key: string, rotate = 0) => (
      <g key={key} transform={rotate ? `rotate(${rotate} ${x} ${y + h / 2})` : undefined}>
        <rect x={x - 3.6} y={y} width="7.2" height={h} rx="3.4" fill={color} />
        <line x1={x} y1={y + 3} x2={x} y2={y + h - 3} stroke={CUT} strokeWidth="1.2" opacity="0.65" />
        <rect x={x - 4.4} y={y + h / 2 - 1.5} width="8.8" height="3" rx="1.2" fill={color} />
        <line x1={x - 2.6} y1={y + h / 2} x2={x + 2.6} y2={y + h / 2} stroke={CUT} strokeWidth="1.2" />
      </g>
    );

    const stalks: Record<number, Array<[number, number, number, string, number?]>> = {
      2: [
        [30, 12, 24, NAVY],
        [30, 44, 24, GREEN],
      ],
      3: [
        [30, 12, 24, NAVY],
        [18, 44, 24, GREEN],
        [42, 44, 24, GREEN],
      ],
      4: [
        [19, 12, 24, NAVY], [41, 12, 24, GREEN],
        [19, 44, 24, GREEN], [41, 44, 24, NAVY],
      ],
      5: [
        [15, 12, 24, GREEN], [45, 12, 24, NAVY],
        [30, 28, 24, RED],
        [15, 44, 24, NAVY], [45, 44, 24, GREEN],
      ],
      6: [
        [15, 12, 24, GREEN], [30, 12, 24, GREEN], [45, 12, 24, GREEN],
        [15, 44, 24, NAVY], [30, 44, 24, NAVY], [45, 44, 24, NAVY],
      ],
      7: [
        [30, 7, 19, RED],
        [15, 31, 18, GREEN], [30, 31, 18, NAVY], [45, 31, 18, GREEN],
        [15, 54, 18, GREEN], [30, 54, 18, NAVY], [45, 54, 18, GREEN],
      ],
      8: [
        [14, 11, 22, GREEN], [46, 11, 22, GREEN],
        [24, 15, 20, NAVY, -28], [36, 15, 20, NAVY, 28],
        [14, 46, 22, GREEN], [46, 46, 22, GREEN],
        [24, 44, 20, NAVY, 28], [36, 44, 20, NAVY, -28],
      ],
      9: [
        [14, 9, 18, GREEN], [30, 9, 18, RED], [46, 9, 18, NAVY],
        [14, 31, 18, GREEN], [30, 31, 18, RED], [46, 31, 18, NAVY],
        [14, 53, 18, GREEN], [30, 53, 18, RED], [46, 53, 18, NAVY],
      ],
    };

    return (
      <svg viewBox="0 0 60 80" className="mj-svg" aria-hidden="true">
        {(stalks[rank] ?? []).map(([x, y, h, col, rot], idx) =>
          Stalk(x, y, h, col, `s-${rank}-${idx}`, rot ?? 0),
        )}
      </svg>
    );
  }

  // 4. 风牌 27..30
  if (tile >= 27 && tile <= 30) {
    const winds = ['東', '南', '西', '北'];
    return (
      <svg viewBox="0 0 60 80" className="mj-svg" aria-hidden="true">
        <text
          x="30"
          y="56"
          textAnchor="middle"
          fontSize="44"
          fontWeight="900"
          fill="var(--tile-ink, #1b2330)"
          fontFamily="var(--font-serif)"
        >
          {winds[tile - 27]}
        </text>
      </svg>
    );
  }

  // 5. 箭牌 31..33（中 / 发 / 白）
  if (tile === 31) {
    return (
      <svg viewBox="0 0 60 80" className="mj-svg" aria-hidden="true">
        <text
          x="30"
          y="58"
          textAnchor="middle"
          fontSize="46"
          fontWeight="900"
          fill="var(--tile-red, #c72822)"
          fontFamily="var(--font-serif)"
        >
          中
        </text>
      </svg>
    );
  }
  if (tile === 32) {
    return (
      <svg viewBox="0 0 60 80" className="mj-svg" aria-hidden="true">
        <text
          x="30"
          y="57"
          textAnchor="middle"
          fontSize="44"
          fontWeight="900"
          fill="var(--tile-green, #1a7846)"
          fontFamily="var(--font-serif)"
        >
          發
        </text>
      </svg>
    );
  }
  // 白板（经典青花 / 鎏金双框）
  const wf = 'var(--tile-white-frame, #224b8f)';
  return (
    <svg viewBox="0 0 60 80" className="mj-svg" aria-hidden="true">
      <rect x="11" y="12" width="38" height="56" rx="5" fill="none" stroke={wf} strokeWidth="3.2" />
      <rect x="16" y="17" width="28" height="46" rx="2.5" fill="none" stroke={wf} strokeWidth="1.4" strokeDasharray="3 2" />
      <circle cx="16" cy="17" r="2.2" fill={wf} />
      <circle cx="44" cy="17" r="2.2" fill={wf} />
      <circle cx="16" cy="63" r="2.2" fill={wf} />
      <circle cx="44" cy="63" r="2.2" fill={wf} />
    </svg>
  );
}

export const MahjongTile: React.FC<MahjongTileProps> = React.memo(
  ({
    tile,
    size = 'hand',
    faceDown = false,
    isBaida = false,
    selected = false,
    highlighted = false,
    recommended = false,
    isJustDrawn = false,
    isLastDiscard = false,
    disabled = false,
    onClick,
    onDoubleClick,
  }) => {
    const isHidden = faceDown || tile === null;
    const classes = [
      'mj-tile',
      `mj-size-${size}`,
      isHidden ? 'mj-back' : 'mj-face',
      isBaida && !isHidden ? 'mj-baida' : '',
      selected ? 'mj-selected' : '',
      highlighted ? 'mj-highlighted' : '',
      recommended ? 'mj-recommended' : '',
      isJustDrawn ? 'mj-drawn' : '',
      isLastDiscard ? 'mj-last-discard' : '',
      disabled ? 'mj-disabled' : '',
      onClick ? 'mj-clickable' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const label = isHidden ? '暗牌' : `${tileToZhName(tile!)}${isBaida ? '（百搭）' : ''}`;

    return (
      <div
        className={classes}
        role={onClick ? 'button' : undefined}
        tabIndex={onClick && !disabled ? 0 : undefined}
        aria-label={label}
        title={label}
        onClick={disabled ? undefined : onClick}
        onDoubleClick={disabled ? undefined : onDoubleClick}
      >
        <div className="mj-depth" />
        <div className="mj-body">
          {isHidden ? (
            <div className="mj-back-pattern" />
          ) : (
            <>
              {renderTileFaceSvg(tile!)}
              {isBaida && <span className="mj-baida-tag">搭</span>}
              {recommended && <span className="mj-rec-tag">荐</span>}
              {isLastDiscard && <span className="mj-last-dot" />}
            </>
          )}
        </div>
      </div>
    );
  },
);

MahjongTile.displayName = 'MahjongTile';
