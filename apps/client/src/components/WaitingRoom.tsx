import React, { useState } from 'react';
import {
  ASKING_TIMEOUT_OPTIONS,
  DEFAULT_SCORE_CAP,
  DISCARD_TIMEOUT_OPTIONS,
  ROUND_LIMIT_OPTIONS,
  SCORE_CAP_OPTIONS,
  WIND_LABELS,
  type BotArchetype,
  type BotLevel,
  type ClientMessage,
  type RoomStateView,
  type Seat,
} from '@fengjing/protocol';
import type { ActiveLanHostInfo, VoiceChatController } from '../hooks/useGameClient.js';
import type { P2pHostStatus } from '../net/p2pTransport.js';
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
  p2pHostStatus: P2pHostStatus | null;
  shareUrl: string | null;
  voiceChat: VoiceChatController;
  onCreateManualP2pInvite: (
    onStage?: (stage: string) => void,
  ) => Promise<{ inviteId: string; offerCode: string }>;
  onAcceptManualP2pAnswer: (inviteId: string, answerCode: string) => Promise<void>;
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
  p2pHostStatus,
  shareUrl,
  voiceChat,
  onCreateManualP2pInvite,
  onAcceptManualP2pAnswer,
  onSend,
  onLeave,
  onCopy,
}) => {
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualInviteId, setManualInviteId] = useState('');
  const [manualOfferCode, setManualOfferCode] = useState('');
  const [manualAnswerInput, setManualAnswerInput] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualStage, setManualStage] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [showLanQr, setShowLanQr] = useState(false);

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

  const handleGenerateInvite = async () => {
    setManualError(null);
    setManualBusy(true);
    setManualStage('正在探测网络并生成口令…');
    try {
      const { inviteId, offerCode } = await onCreateManualP2pInvite((stage) => {
        setManualStage(stage);
      });
      setManualInviteId(inviteId);
      setManualOfferCode(offerCode);
      setManualAnswerInput('');
      onCopy(offerCode);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : '生成邀请口令失败');
    } finally {
      setManualBusy(false);
      setManualStage('');
    }
  };

  const handleAcceptAnswer = async () => {
    if (!manualInviteId || !manualAnswerInput.trim()) return;
    setManualError(null);
    setManualBusy(true);
    try {
      await onAcceptManualP2pAnswer(manualInviteId, manualAnswerInput);
      setManualInviteId('');
      setManualOfferCode('');
      setManualAnswerInput('');
      setManualModalOpen(false);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : '应答口令无效');
    } finally {
      setManualBusy(false);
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
          {p2pHostStatus && (
            <span className={`lan-status-pill p2p-status-${p2pHostStatus.signalingState}`}>
              🌐 互联网 P2P 房主 ·{' '}
              {p2pHostStatus.signalingState === 'ready'
                ? `信令就绪 (${p2pHostStatus.brokerLabel})`
                : p2pHostStatus.signalingState === 'connecting'
                  ? '连接信令中…'
                  : '信令离线（可用微信口令）'}
              {' · '}远端已连 {p2pHostStatus.peerCount} 位
            </span>
          )}
          {lanHostInfo && !p2pHostStatus && (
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
            const isSpeaking =
              (isMe && voiceChat.localTalking) || voiceChat.speakingSeats.includes(s.seat);
            const isMuted = !isMe && !s.isBot && voiceChat.mutedSeats.includes(s.seat);
            return (
              <div
                key={s.seat}
                className={`waiting-seat-card ${s.occupied ? 'occupied' : 'empty'} ${isMe ? 'is-me' : ''} ${isSpeaking ? 'voice-speaking' : ''}`}
              >
                <div className="seat-wind-tag">{WIND_LABELS[(0 - s.seat + 4) % 4]}家</div>
                {s.occupied && !isMe && !s.isBot && (
                  <button
                    type="button"
                    className={`seat-mute-btn ${isMuted ? 'is-muted' : ''}`}
                    title={isMuted ? '点击取消静音该玩家' : '点击静音该玩家语音'}
                    onClick={() => voiceChat.toggleMuteSeat(s.seat)}
                  >
                    {isMuted ? '🔇' : isSpeaking ? '🔊' : '🔈'}
                  </button>
                )}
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

        {/* 右侧：邀请方式（互联网 P2P / 微信离线口令 / 局域网扫码）+ 开局控制 */}
        <aside className="waiting-side">
          {p2pHostStatus ? (
            <div className="share-card">
              <h4 className="serif">🌐 互联网 P2P 跨网直连</h4>
              <div className="big-room-code">{room.roomId}</div>
              <div className="share-btn-row">
                <button className="btn btn-xs btn-gold" onClick={() => onCopy(room.roomId)}>
                  📋 复制 6 位房号
                </button>
                <button
                  className="btn btn-xs btn-outline"
                  onClick={() => {
                    setManualError(null);
                    setManualModalOpen(true);
                  }}
                >
                  🔑 微信离线口令
                </button>
              </div>
              <span className="share-tip">
                跨省亲友点「输房号加入 → 互联网房号」输入上方 6 位数字即可直连本机（免云服务器）
              </span>
              {shareUrl && (
                <div className="p2p-lan-toggle">
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={() => setShowLanQr((v) => !v)}
                  >
                    {showLanQr ? '收起同 Wi-Fi 扫码' : '📡 同 Wi-Fi 亲友也可扫码加入'}
                  </button>
                  {showLanQr && (
                    <div className="qr-frame" style={{ marginTop: 6 }}>
                      <QrCodeSvg value={shareUrl} size={116} />
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : shareUrl ? (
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
              <span className="share-tip">告诉亲友输入该 6 位房号即可加入本桌</span>
            </div>
          )}

          <div className="room-config-card">
            <div className="room-config-row">
              <span className="room-config-label">局数</span>
              <div className="timer-seg" role="group" aria-label="局数">
                {ROUND_LIMIT_OPTIONS.map((limit) => {
                  const selected = (room.roundLimit ?? 'unlimited') === limit;
                  return (
                    <button
                      key={limit}
                      type="button"
                      disabled={!isHost || room.roundLimit === undefined}
                      aria-pressed={selected}
                      className={`timer-pill ${selected ? 'active' : ''}`}
                      onClick={() => onSend({ type: 'SET_ROUND_LIMIT', roundLimit: limit })}
                    >
                      {limit === 'unlimited' ? '无限' : `${limit}局`}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="room-config-row">
              <span className="room-config-label">番数封顶</span>
              <div className="timer-seg" role="group" aria-label="番数封顶">
                {SCORE_CAP_OPTIONS.map((cap) => {
                  const selected = (room.scoreCap ?? DEFAULT_SCORE_CAP) === cap;
                  return (
                    <button
                      key={cap}
                      type="button"
                      disabled={!isHost || room.scoreCap === undefined}
                      aria-pressed={selected}
                      className={`timer-pill ${selected ? 'active' : ''}`}
                      onClick={() => onSend({ type: 'SET_SCORE_CAP', scoreCap: cap })}
                    >
                      {cap === 'unlimited' ? '不限' : `${cap}倍`}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="room-config-row">
              <span className="room-config-label">⏱ 出牌限时</span>
              <div className="timer-seg">
                {DISCARD_TIMEOUT_OPTIONS.map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    disabled={!isHost}
                    className={`timer-pill ${room.discardTimeoutSec === sec ? 'active' : ''}`}
                    onClick={() => onSend({ type: 'SET_TURN_TIMERS', discardTimeoutSec: sec })}
                  >
                    {sec}秒
                  </button>
                ))}
              </div>
            </div>
            <div className="room-config-row">
              <span className="room-config-label">⚡ 碰杠决策</span>
              <div className="timer-seg">
                {ASKING_TIMEOUT_OPTIONS.map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    disabled={!isHost}
                    className={`timer-pill ${room.askingTimeoutSec === sec ? 'active' : ''}`}
                    onClick={() => onSend({ type: 'SET_TURN_TIMERS', askingTimeoutSec: sec })}
                  >
                    {sec}秒
                  </button>
                ))}
              </div>
            </div>
            <span className="room-config-tip">超时自动过/随机出牌 · 真人局禁托管，支持随时暂停</span>
          </div>

          {/* 真人联机语音聊天控制 */}
          <div className="voice-dock voice-dock-waiting">
            <div className="voice-mode-pills">
              <button
                type="button"
                className={`voice-pill ${voiceChat.micMode === 'off' ? 'active' : ''}`}
                onClick={() => void voiceChat.setMicMode('off')}
              >
                🔇 闭麦
              </button>
              <button
                type="button"
                className={`voice-pill ${voiceChat.micMode === 'open' ? 'active open' : ''}`}
                onClick={() => void voiceChat.setMicMode('open')}
              >
                🎙 自由麦
              </button>
              <button
                type="button"
                className={`voice-pill ${voiceChat.micMode === 'ptt' ? 'active ptt' : ''}`}
                onClick={() => void voiceChat.setMicMode('ptt')}
              >
                👆 按住说话
              </button>
            </div>
            {voiceChat.micMode === 'ptt' && (
              <button
                type="button"
                className={`btn btn-sm ptt-hold-btn ${voiceChat.pttPressed ? 'talking' : ''}`}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  voiceChat.setPttPressed(true);
                }}
                onPointerUp={() => voiceChat.setPttPressed(false)}
                onPointerCancel={() => voiceChat.setPttPressed(false)}
              >
                {voiceChat.pttPressed ? '🟢 正在说话…松开发送完毕' : '🎤 按住说话'}
              </button>
            )}
          </div>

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
      {/* 房主侧「真·零云微信离线口令直连」弹窗 */}
      {manualModalOpen && (
        <div className="modal-backdrop" onClick={() => setManualModalOpen(false)}>
          <div className="modal-card modal-sm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3 className="serif">🔑 微信离线口令直连（零云兜底）</h3>
              <button className="modal-close" onClick={() => setManualModalOpen(false)}>
                ✕
              </button>
            </div>
            <div className="modal-body manual-p2p-box">
              <p className="p2p-hint-note">
                不依赖任何信令服务器！给每位远端牌友分别生成一条邀请口令发到微信，对方回传应答口令粘贴到下方即可建立纯 P2P 直连。
              </p>
              <button
                type="button"
                className="btn btn-gold btn-sm"
                disabled={manualBusy}
                onClick={() => void handleGenerateInvite()}
              >
                {manualBusy
                  ? manualStage || '正在探测网络并生成口令…'
                  : manualOfferCode
                    ? '🔄 重新生成房主邀请口令（发给下一位牌友）'
                    : '1. 生成并复制房主邀请口令'}
              </button>
              {manualOfferCode && (
                <div className="manual-answer-ready">
                  <span>房主邀请口令（已自动复制，发微信给牌友）：</span>
                  <textarea
                    className="input-box p2p-code-textarea"
                    rows={3}
                    readOnly
                    value={manualOfferCode}
                  />
                  <button
                    type="button"
                    className="btn btn-xs btn-outline"
                    onClick={() => onCopy(manualOfferCode)}
                  >
                    📋 再次复制邀请口令
                  </button>
                </div>
              )}
              {manualOfferCode && (
                <>
                  <label className="field-label">
                    <span>2. 粘贴牌友发回的应答口令（FJMJ-A1 开头）</span>
                    <textarea
                      className="input-box p2p-code-textarea"
                      rows={3}
                      placeholder="粘贴 FJMJ-A1... 开头的应答口令"
                      value={manualAnswerInput}
                      onChange={(e) => setManualAnswerInput(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btn-jade btn-sm"
                    disabled={manualBusy || !manualAnswerInput.trim()}
                    onClick={() => void handleAcceptAnswer()}
                  >
                    {manualBusy ? '正在建立 P2P 直连…' : '3. 确认接入该牌友'}
                  </button>
                </>
              )}
              {manualError && <p className="p2p-error-text">{manualError}</p>}
            </div>
            <div className="modal-foot">
              <button className="btn btn-ghost" onClick={() => setManualModalOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
