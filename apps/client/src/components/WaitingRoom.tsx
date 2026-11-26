import React from 'react';
import {
  WIND_LABELS,
  type BotArchetype,
  type BotLevel,
  type ClientMessage,
  type RoomStateView,
  type Seat,
} from '@fengjing/protocol';
import type { ActiveLanHostInfo } from '../hooks/useGameClient.js';
import { QrCodeSvg } from './QrCodeSvg.js';

const ARCHETYPE_ICON: Record<BotArchetype, string> = {
  gambler: '🔥',
  berserker: '⚡',
  steady: '🛡️',
  speedster: '💨',
  artisan: '🎯',
  tricky: '🎭',
};

interface WaitingRoomProps {
  room: RoomStateView;
  lanHostInfo: ActiveLanHostInfo | null;
  shareUrl: string | null;
  onSend: (msg: ClientMessage) => void;
  onLeave: () => void;
  onCopy: (text: string) => void;
}

const LEVELS: Array<{ id: BotLevel; label: string }> = [
  { id: 'casual', label: '休闲AI' },
  { id: 'standard', label: '进阶AI' },
  { id: 'master', label: '大师AI' },
];

export const WaitingRoom: React.FC<WaitingRoomProps> = ({
  room,
  lanHostInfo,
  shareUrl,
  onSend,
  onLeave,
  onCopy,
}) => {
  const isHost = room.mySeat === room.hostSeat;
  const mySeatInfo = room.seats[room.mySeat];
  const occupiedCount = room.seats.filter((s) => s.occupied).length;
  const allReady =
    occupiedCount === 4 &&
    room.seats.every((s) => s.isBot || s.isHost || s.isReady);

  const handleFillBots = () => {
    for (const s of room.seats) {
      if (!s.occupied) {
        onSend({ type: 'SET_SEAT_BOT', seat: s.seat, isBot: true });
      }
    }
  };

  return (
    <div className="waiting-shell">
      <header className="waiting-topbar">
        <button className="btn btn-ghost" onClick={onLeave}>
          ← 返回大厅
        </button>
        <div className="waiting-title">
          <span className="room-code-pill" onClick={() => onCopy(room.roomId)}>
            房间号 <strong>{room.roomId}</strong> 📋
          </span>
          {lanHostInfo && (
            <span className="lan-status-pill">
              📡 本机房主 · {lanHostInfo.primaryIp || '等待Wi-Fi'}:{lanHostInfo.port} · 已连{' '}
              {lanHostInfo.peerCount} 位亲友
            </span>
          )}
        </div>
        <div className="waiting-tools">
          {isHost && (
            <div className="level-seg">
              {LEVELS.map((l) => (
                <button
                  key={l.id}
                  className={`seg-btn ${room.botLevel === l.id ? 'active' : ''}`}
                  onClick={() => onSend({ type: 'SET_BOT_LEVEL', level: l.id })}
                >
                  {l.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>

      <main className="waiting-body">
        {/* 四方座位网格 */}
        <section className="seat-grid">
          {room.seats.map((s) => {
            const isMe = s.seat === room.mySeat;
            return (
              <div
                key={s.seat}
                className={`waiting-seat-card ${s.occupied ? 'occupied' : 'empty'} ${isMe ? 'is-me' : ''}`}
              >
                <div className="seat-wind-tag">{WIND_LABELS[(0 - s.seat + 4) % 4]}家</div>
                {s.occupied ? (
                  <>
                    <div className="seat-avatar-lg">
                      {s.isBot ? '🤖' : s.gender === 'female' ? '👩' : '👨'}
                    </div>
                    <div className="seat-name-row">
                      <strong>{s.name}</strong>
                      {s.isHost && <span className="tag-host">房主</span>}
                      {isMe && <span className="tag-me">我</span>}
                    </div>
                    <div className="seat-status-row">
                      {s.isBot ? (
                        s.botPersonality ? (
                          <span className={`personality-pill arch-${s.botPersonality.archetype}`}>
                            {ARCHETYPE_ICON[s.botPersonality.archetype]} {s.botPersonality.label}
                          </span>
                        ) : (
                          <span className="status-ok">规则机器人 · 已就绪</span>
                        )
                      ) : s.isHost ? (
                        <span className="status-ok">房主已就绪</span>
                      ) : s.isReady ? (
                        <span className="status-ok">✓ 已准备</span>
                      ) : (
                        <span className="status-wait">等待准备…</span>
                      )}
                    </div>
                    {s.isBot && s.botPersonality && (
                      <div className="waiting-bot-stats" title={s.botPersonality.description}>
                        <span>野心 {s.botPersonality.stats.ambition}</span>
                        <span>碰杠 {s.botPersonality.stats.aggression}</span>
                        <span>防守 {s.botPersonality.stats.caution}</span>
                        <span>清门 {s.botPersonality.stats.suitFocus}</span>
                        <span>快攻 {s.botPersonality.stats.tempo}</span>
                      </div>
                    )}
                    {isHost && s.isBot && (
                      <button
                        className="btn btn-xs btn-ghost"
                        onClick={() => onSend({ type: 'SET_SEAT_BOT', seat: s.seat, isBot: false })}
                      >
                        移出机器人
                      </button>
                    )}
                  </>
                ) : (
                  <div className="seat-empty-actions">
                    <span className="seat-empty-label">空位</span>
                    <div className="seat-btn-group">
                      <button
                        className="btn btn-xs btn-outline"
                        onClick={() => onSend({ type: 'SWAP_SEAT', targetSeat: s.seat as Seat })}
                      >
                        换到此座
                      </button>
                      {isHost && (
                        <button
                          className="btn btn-xs btn-jade"
                          onClick={() => onSend({ type: 'SET_SEAT_BOT', seat: s.seat, isBot: true })}
                        >
                          + 规则机器人
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </section>

        {/* 右侧：扫码邀请 + 开局控制 */}
        <aside className="waiting-side">
          {shareUrl ? (
            <div className="share-card">
              <h4 className="serif">局域网扫码直连</h4>
              <div className="qr-frame">
                <QrCodeSvg value={shareUrl} size={138} />
              </div>
              <p className="share-url">{shareUrl}</p>
              <button className="btn btn-xs btn-outline" onClick={() => onCopy(shareUrl)}>
                📋 复制加入链接
              </button>
              <span className="share-tip">
                安卓 / Windows / iPhone 浏览器同 Wi-Fi 下扫码即可加入牌桌
              </span>
            </div>
          ) : (
            <div className="share-card">
              <h4 className="serif">邀请亲友同桌</h4>
              <div className="big-room-code">{room.roomId}</div>
              <button className="btn btn-xs btn-outline" onClick={() => onCopy(room.roomId)}>
                📋 复制 6 位房号
              </button>
              <span className="share-tip">告诉同局域网亲友输入该 6 位房号即可加入</span>
            </div>
          )}

          <div className="waiting-cta">
            {isHost ? (
              <>
                {occupiedCount < 4 && (
                  <button className="btn btn-outline" onClick={handleFillBots}>
                    🤖 一键补齐 {4 - occupiedCount} 个机器人
                  </button>
                )}
                <button
                  className="btn btn-gold btn-lg"
                  disabled={!allReady}
                  onClick={() => onSend({ type: 'START_GAME' })}
                >
                  {allReady ? '🀄 开始牌局' : `等待满员就绪 (${occupiedCount}/4)`}
                </button>
              </>
            ) : (
              <button
                className={`btn btn-lg ${mySeatInfo.isReady ? 'btn-outline' : 'btn-gold'}`}
                onClick={() => onSend({ type: 'SET_READY', ready: !mySeatInfo.isReady })}
              >
                {mySeatInfo.isReady ? '取消准备' : '✓ 准备开局'}
              </button>
            )}
          </div>
        </aside>
      </main>
    </div>
  );
};
