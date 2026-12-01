import type { Meld, Tile } from '@fengjing/protocol';

export const MELD_COLUMNS = 3;

interface MeldTilePlacement {
  column: number;
  stacked: boolean;
  tile: Tile | null;
  faceDown: boolean;
}

export function getMeldTilePlacements(meld: Meld): MeldTilePlacement[] {
  const tileCount = meld.type === 'pong' ? MELD_COLUMNS : MELD_COLUMNS + 1;
  return Array.from({ length: tileCount }, (_, index) => {
    const stacked = index === MELD_COLUMNS;
    const faceDown = meld.type === 'an_kong' && (meld.tile === null || !stacked);
    return {
      column: stacked ? 1 : index,
      stacked,
      tile: faceDown ? null : meld.tile,
      faceDown,
    };
  });
}
