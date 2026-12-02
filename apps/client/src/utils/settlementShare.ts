import { WIND_LABELS, type PlayerView, type RoundSettlement } from '@fengjing/protocol';
import { getIosSettlementShareHandler } from '../net/iosApp.js';

function drawSettlement(view: PlayerView, settlement: RoundSettlement, roundLimit?: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 732;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法绘制结算图');

  const gold = '#f4db99';
  const cream = '#fff5df';
  const muted = '#bcb89e';
  const endOfMatch = roundLimit !== undefined && settlement.roundNumber >= roundLimit;
  const winner = settlement.winnerSeat === null ? null : view.seats[settlement.winnerSeat];
  const result = settlement.isDraw || !winner
    ? '本局流局'
    : `${winner.name} ${settlement.isRobbingKong ? '抢杠胡' : '自摸'} · ${settlement.totalMultiplier} 倍`;

  context.fillStyle = '#0e211b';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = '#b99953';
  context.lineWidth = 2;
  context.strokeRect(22, 22, canvas.width - 44, canvas.height - 44);
  context.textAlign = 'center';
  context.textBaseline = 'middle';

  context.font = '700 54px sans-serif';
  context.fillStyle = gold;
  context.fillText('枫泾麻将', 450, 84);
  context.font = '26px sans-serif';
  context.fillStyle = muted;
  const round = `第 ${settlement.roundNumber}${roundLimit ? ` / ${roundLimit}` : ''} 局`;
  context.fillText(`房间 ${view.roomId} · ${round}${endOfMatch ? ' · 本场结束' : ''}`, 450, 147);
  context.font = '700 38px sans-serif';
  context.fillStyle = cream;
  context.fillText(result, 450, 205, 760);

  context.font = '24px sans-serif';
  context.fillStyle = muted;
  context.textAlign = 'left';
  context.fillText('牌友', 74, 272);
  context.textAlign = 'right';
  context.fillText('本局', 658, 272);
  context.fillText('总分', 824, 272);

  for (const { seat, name } of view.seats) {
    const y = 304 + seat * 91;
    const won = settlement.winnerSeat === seat;
    const delta = settlement.scoreDeltas[seat];
    context.fillStyle = won ? '#3b3823' : '#192e25';
    context.fillRect(56, y, 788, 76);
    context.textAlign = 'center';
    context.font = '700 28px sans-serif';
    context.fillStyle = gold;
    context.fillText(WIND_LABELS[(settlement.bankerSeat - seat + 4) % 4], 93, y + 38);
    context.textAlign = 'left';
    context.fillStyle = cream;
    context.fillText(name, 135, y + 38, 416);
    context.textAlign = 'right';
    context.fillStyle = delta > 0 ? '#a3e7c4' : delta < 0 ? '#ffc0ad' : muted;
    context.fillText(delta > 0 ? `+${delta}` : String(delta), 658, y + 38);
    context.fillStyle = cream;
    context.fillText(String(settlement.totalScores[seat]), 824, y + 38);
  }

  return canvas;
}

export async function shareSettlement(
  view: PlayerView,
  settlement: RoundSettlement,
  roundLimit?: number,
): Promise<'shared' | 'downloaded'> {
  const imageUrl = drawSettlement(view, settlement, roundLimit).toDataURL('image/png');
  const base64 = imageUrl.slice('data:image/png;base64,'.length);
  const iosShare = getIosSettlementShareHandler();
  const androidShare = (window as Window & {
    FengjingAndroid?: { shareSettlementImage?: (image: string) => boolean };
  }).FengjingAndroid;
  if (iosShare && await iosShare.postMessage(base64).catch(() => false)) return 'shared';
  if (androidShare?.shareSettlementImage?.(base64)) return 'shared';

  const fileName = `枫泾麻将-${view.roomId}-第${settlement.roundNumber}局.png`;
  if (navigator.share && navigator.canShare) {
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const data = { files: [new File([bytes], fileName, { type: 'image/png' })] };
    if (navigator.canShare(data)) {
      try {
        await navigator.share(data);
        return 'shared';
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return 'shared';
      }
    }
  }

  const link = document.createElement('a');
  link.href = imageUrl;
  link.download = fileName;
  link.click();
  return 'downloaded';
}
