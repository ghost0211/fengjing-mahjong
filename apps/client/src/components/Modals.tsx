import React from 'react';
import {
  DEFAULT_SCORE_CAP,
  TileId,
  VOICE_PACK_META,
  WIND_LABELS,
  tileToZhName,
  voiceIdToGender,
  type BotLevel,
  type LocalRecordEntry,
  type PlayerView,
  type ScoreCap,
  type Seat,
} from '@fengjing/protocol';
import type { AppUpdaterState } from '../hooks/useAppUpdater.js';
import { formatBytes, pickPlatformDownloadUrl } from '../net/updater.js';
import { is3DOnlyClient, type TableSkin, type TileStyle, type UserSettings } from '../utils/storage.js';
import { audioEngine } from '../utils/audio.js';
import { shareSettlement } from '../utils/settlementShare.js';
import { MahjongTile } from './MahjongTile.js';

/* ===================== 1. 本局结算弹窗 ===================== */

interface SettlementModalProps {
  view: PlayerView;
  roundLimit?: number;
  onNextRound: () => void;
  onLeave: () => void;
  onToast: (text: string) => void;
}

export const SettlementModal: React.FC<SettlementModalProps> = ({
  view,
  roundLimit,
  onNextRound,
  onLeave,
  onToast,
}) => {
  const [sharing, setSharing] = React.useState(false);
  const s = view.settlement;
  if (!s) return null;

  const matchFinished = roundLimit !== undefined && s.roundNumber >= roundLimit;
  const myReady = view.seats[view.mySeat].isReady;
  const winner = s.winnerSeat !== null ? view.seats[s.winnerSeat] : null;
  const loser = s.loserSeat !== null ? view.seats[s.loserSeat] : null;
  const handleShare = async () => {
    setSharing(true);
    try {
      const result = await shareSettlement(view, s, roundLimit);
      if (result === 'downloaded') onToast('可在微信中发送导出的结算图');
    } catch {
      onToast('结算图分享失败，请重试');
    } finally {
      setSharing(false);
    }
  };

  return (
    <div className="modal-backdrop settlement-backdrop">
      <div className="modal-card modal-lg settlement-card">
        <div className="settlement-hero">
          <div className="settlement-badge">
            {matchFinished ? `${s.roundNumber} 局打完 · 本场结束` : `第 ${s.roundNumber} 局结算`}
          </div>
          <h2 className="serif">
            {s.isDraw ? (
              matchFinished ? '本局流局' : '本局流局 · 庄家连庄'
            ) : s.isRobbingKong ? (
              <>⚡ <span className="settlement-result-name" title={winner?.name}>{winner?.name}</span> 抢杠胡！
                （<span className="settlement-result-name" title={loser?.name}>{loser?.name}</span> 包三家）</>
            ) : (
              <>🎉 <span className="settlement-result-name" title={winner?.name}>{winner?.name}</span> 自摸胡牌！</>
            )}
          </h2>

          {!s.isDraw && (
            <div className="fan-chip-row">
              {s.fanItems.map((f) => (
                <span className="fan-chip" key={f.key}>
                  {f.label} <strong>×{f.multiplier}</strong>
                </span>
              ))}
              <span className={`fan-total-chip ${s.isLezi ? 'lezi' : ''}`}>
                {s.isLezi ? `勒子封顶 ${s.totalMultiplier} 倍` : `合计 ${s.totalMultiplier} 倍`}
              </span>
            </div>
          )}

          <div className="settlement-sub-meta">
            <span>本局百搭：{tileToZhName(s.baida)}</span>
            {!matchFinished && (
              <span>
                下局庄家：{view.seats[s.nextBankerSeat].name}（
                {s.nextBankerSeat === s.bankerSeat ? '连庄' : '换庄'}）
              </span>
            )}
          </div>
        </div>

        <div className="settlement-players">
          {([0, 1, 2, 3] as Seat[]).map((seat) => {
            const p = view.seats[seat];
            const delta = s.scoreDeltas[seat];
            const isWin = s.winnerSeat === seat;
            return (
              <div className={`settle-row ${isWin ? 'winner' : ''}`} key={seat}>
                <div className="settle-player-meta">
                  <div className="settle-player-name">
                    <span className="settle-wind">{WIND_LABELS[(s.bankerSeat - seat + 4) % 4]}</span>
                    <strong title={p.name}>{p.name}</strong>
                    {seat === s.bankerSeat && <span className="banker-seal">庄</span>}
                    {isWin && <span className="win-pill">胡</span>}
                  </div>
                  <div className="settle-player-score">
                    <span className={`settle-delta ${delta > 0 ? 'pos' : delta < 0 ? 'neg' : ''}`}>
                      {delta > 0 ? `+${delta}` : delta}
                    </span>
                    <span className="settle-total">总分 {s.totalScores[seat]}</span>
                  </div>
                </div>
                <div className="settle-tiles-row">
                  {s.allMelds[seat].map((m, mi) => (
                    <div className="settle-meld" key={`m-${mi}`}>
                      {Array.from({ length: m.type === 'pong' ? 3 : 4 }).map((_, k) => (
                        <MahjongTile key={k} tile={m.tile} size="mini" />
                      ))}
                    </div>
                  ))}
                  <div className="settle-hand">
                    {s.allHands[seat].map((t, ti) => (
                      <MahjongTile
                        key={`h-${ti}`}
                        tile={t}
                        size="mini"
                        isBaida={t === s.baida}
                        isLastDiscard={isWin && s.winningTile === t && ti === s.allHands[seat].lastIndexOf(t)}
                      />
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="modal-foot">
          <button className="btn btn-ghost" onClick={onLeave}>
            返回大厅
          </button>
          <button className="btn btn-outline" disabled={sharing} onClick={handleShare}>
            分享结算
          </button>
          {!matchFinished && (
            <button
              className="btn btn-gold btn-lg"
              disabled={myReady}
              onClick={onNextRound}
            >
              {myReady ? '已准备，等待其他牌友…' : '🀄 继续下一局'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

/* ===================== 2. 枫泾麻将规则弹窗 ===================== */

export const RulesModal: React.FC<{ scoreCap?: ScoreCap; onClose: () => void }> = ({
  scoreCap = DEFAULT_SCORE_CAP,
  onClose,
}) => (
  <div className="modal-backdrop" onClick={onClose}>
    <div className="modal-card modal-md" onClick={(e) => e.stopPropagation()}>
      <div className="modal-head">
        <h3 className="serif">枫泾麻将 · 权威规则</h3>
        <button className="modal-close" onClick={onClose}>✕</button>
      </div>
      <div className="modal-body rules-content">
        <section>
          <h4>一、牌组与百搭</h4>
          <ul>
            <li>标准 136 张无花牌（万、筒、条、东南西北中发白）。</li>
            <li>开局翻出 1 张展示牌，<strong>翻出的牌本身即为百搭</strong>，牌局中共有 <strong>3 张百搭</strong>可被摸到。</li>
            <li>百搭不可用于碰、明杠、暗杠、补杠，但<strong>允许玩家主动打出</strong>（例如大吊车握双百搭时）。</li>
          </ul>
        </section>
        <section>
          <h4>二、行牌与连庄</h4>
          <ul>
            <li><strong>不能吃牌</strong>，<strong>不能点炮</strong>，只能<strong>自摸</strong>或<strong>抢杠胡</strong>。</li>
            <li>杠牌（明/暗/补杠）不另算即时杠分，补摸 1 张牌并可触发杠上开花 ×2。</li>
            <li>抢杠胡：仅限抢他人<strong>补杠</strong>，且百搭不能充当被抢的那张牌；被抢杠者<strong>包三家</strong>（独付 3 份）。</li>
            <li>坐庄：自摸 / 天胡 / 地胡由<strong>胡牌者坐庄</strong>；<strong>抢杠胡与流局</strong>由上局庄家继续连庄。</li>
          </ul>
        </section>
        <section>
          <h4>三、番型倍率（连乘 · {scoreCap === 'unlimited' ? '不限' : `${scoreCap} 倍封顶`}）</h4>
          <div className="fan-table">
            <div><span>全风向 / 字一色（全字牌或百搭，可叠加其他番型）</span><strong>×16</strong></div>
            <div><span>天胡 / 地胡</span><strong>×64</strong></div>
            <div><span>抢杠胡</span><strong>×16</strong></div>
            <div><span>清一色（单门数牌 + 可含百搭）</span><strong>×8</strong></div>
            <div><span>三百搭（手牌集齐 3 张百搭）</span><strong>×8</strong></div>
            <div><span>碰碰胡（全刻子 / 杠 + 将）</span><strong>×4</strong></div>
            <div><span>大吊车 / 单吊（4 副露单张胡，必叠碰碰胡 ×4 合 ×8）</span><strong>×2</strong></div>
            <div><span>无百搭（硬胡） / 杠上开花</span><strong>×2</strong></div>
            <div><span>普通有百搭自摸</span><strong>×1</strong></div>
          </div>
        </section>
      </div>
      <div className="modal-foot">
        <button className="btn btn-gold" onClick={onClose}>知道了</button>
      </div>
    </div>
  </div>
);

/* ===================== 3. 历史战绩弹窗 ===================== */

interface RecordsModalProps {
  records: LocalRecordEntry[];
  onClear: () => void;
  onClose: () => void;
}

export const RecordsModal: React.FC<RecordsModalProps> = ({ records, onClear, onClose }) => {
  const totalGames = records.length;
  const wins = records.filter((r) => !r.isDraw && r.winnerSeat === r.mySeat).length;
  const netScore = records.reduce((acc, r) => acc + r.myDelta, 0);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-md" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3 className="serif">本地战绩簿</h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body">
          <div className="stats-strip">
            <div><span>总对局</span><strong>{totalGames}</strong></div>
            <div><span>我的和牌</span><strong>{wins}</strong></div>
            <div>
              <span>累计净分</span>
              <strong className={netScore >= 0 ? 'pos' : 'neg'}>
                {netScore >= 0 ? `+${netScore}` : netScore}
              </strong>
            </div>
          </div>

          {records.length === 0 ? (
            <div className="nearby-empty">
              <p>暂无对局记录</p>
              <span>打完一局后将自动保存在本机</span>
            </div>
          ) : (
            <div className="records-list">
              {records.map((r) => (
                <div className="record-item" key={r.id}>
                  <div className="record-top">
                    <span>
                      房间 {r.roomId} · 第 {r.roundNumber} 局 ·{' '}
                      {r.mode === 'offline' ? '单机' : r.mode === 'lan' ? '局域网' : '联机'}
                    </span>
                    <span className="record-time">
                      {new Date(r.timestamp).toLocaleString('zh-CN', {
                        month: '2-digit',
                        day: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <div className="record-mid">
                    <strong>
                      {r.isDraw
                        ? '流局'
                        : `${r.winnerName} 胡（${r.totalMultiplier}倍${r.isLezi ? '封顶' : ''}）`}
                    </strong>
                    <span className={r.myDelta > 0 ? 'pos' : r.myDelta < 0 ? 'neg' : ''}>
                      我方 {r.myDelta > 0 ? `+${r.myDelta}` : r.myDelta}
                    </span>
                  </div>
                  {r.fanLabels.length > 0 && (
                    <div className="record-fans">{r.fanLabels.join(' · ')}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="modal-foot">
          {records.length > 0 && (
            <button className="btn btn-ghost" onClick={onClear}>
              清空记录
            </button>
          )}
          <button className="btn btn-gold" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
};

/* ===================== 4. 外观与偏好设置弹窗 ===================== */

interface SettingsModalProps {
  settings: UserSettings;
  updater: AppUpdaterState;
  onUpdate: (patch: Partial<UserSettings>) => void;
  onClose: () => void;
}

const SKINS: Array<{ id: TableSkin; name: string; swatch: string }> = [
  { id: 'jade', name: '古镇翠玉', swatch: 'linear-gradient(135deg, #275849, #0c1f19)' },
  { id: 'cinnabar', name: '朱漆雅堂', swatch: 'linear-gradient(135deg, #742822, #240a09)' },
  { id: 'night-blue', name: '青花夜月', swatch: 'linear-gradient(135deg, #264886, #0a142d)' },
];

const TILE_STYLES: Array<{
  id: TileStyle;
  name: string;
  desc: string;
}> = [
  { id: 'jade-ivory', name: '象牙翠玉', desc: '经典白瓷 · 随桌玉背' },
  { id: 'obsidian-gold', name: '玄墨鎏金', desc: '黑曜钢琴漆 · 锻金背' },
  { id: 'celadon-porcelain', name: '龙泉青瓷', desc: '宋韵天青釉 · 紫檀背' },
];

const BOT_LEVELS: Array<{ id: BotLevel; name: string }> = [
  { id: 'casual', name: '休闲' },
  { id: 'standard', name: '进阶' },
  { id: 'master', name: '大师' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  updater,
  onUpdate,
  onClose,
}) => (
  <div className="modal-backdrop" onClick={onClose}>
    <div className="modal-card modal-md" onClick={(e) => e.stopPropagation()}>
      <div className="modal-head">
        <h3 className="serif">牌桌外观与偏好</h3>
        <button className="modal-close" onClick={onClose}>✕</button>
      </div>
      <div className="modal-body settings-grid">
        <label className="field-label">
          <span>玩家昵称</span>
          <input
            className="input-box"
            maxLength={14}
            value={settings.playerName}
            onChange={(e) => onUpdate({ playerName: e.target.value })}
          />
        </label>

        <div className="field-label">
          <div className="field-label-row">
            <span>我的报牌语音（{VOICE_PACK_META.length} 套声线 · 点击即试听，同桌自动随机分配不同语音）</span>
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => {
                audioEngine.unlock();
                audioEngine.playRoundStartSequence();
              }}
            >
              试听洗牌音
            </button>
          </div>
          <div className="voice-picker-grid">
            {VOICE_PACK_META.map((v) => (
              <button
                key={v.id}
                type="button"
                className={`voice-chip ${settings.voiceId === v.id ? 'active' : ''}`}
                onClick={() => {
                  onUpdate({ voiceId: v.id, gender: voiceIdToGender(v.id) });
                  audioEngine.unlock();
                  audioEngine.playActionVoice(v.id, 'zimo');
                }}
              >
                <strong>{v.name}</strong>
                <span>{v.tag}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="field-label">
          <span>{is3DOnlyClient() ? '麻将牌材质风格（实时切换）' : '3D / 2.5D 麻将牌材质风格（实时切换）'}</span>
          <div className="tile-style-picker">
            {TILE_STYLES.map((ts) => (
              <button
                key={ts.id}
                type="button"
                className={`tile-style-card ${settings.tileStyle === ts.id ? 'active' : ''}`}
                onClick={() => onUpdate({ tileStyle: ts.id })}
              >
                <div className="tile-style-preview" data-tile-style={ts.id}>
                  <MahjongTile tile={TileId.Red} size="mini" />
                  <MahjongTile tile={TileId.Green} size="mini" isBaida />
                </div>
                <div className="tile-style-meta">
                  <strong>{ts.name}</strong>
                  <span>{ts.desc}</span>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="field-label">
          <span>牌桌主题皮肤</span>
          <div className="skin-picker">
            {SKINS.map((sk) => (
              <button
                key={sk.id}
                type="button"
                className={`skin-chip ${settings.skin === sk.id ? 'active' : ''}`}
                onClick={() => onUpdate({ skin: sk.id })}
              >
                <span className="skin-swatch" style={{ background: sk.swatch }} />
                <span>{sk.name}</span>
              </button>
            ))}
          </div>
        </div>

        {!is3DOnlyClient() && (
          <div className="field-label">
            <span>牌桌渲染视角</span>
            <div className="toggle-row">
              <button
                type="button"
                className={`btn btn-sm ${settings.viewMode === '3d' ? 'btn-gold' : 'btn-outline'}`}
                onClick={() => onUpdate({ viewMode: '3d' })}
              >
                3D 立体实景（推荐平板/电脑）
              </button>
              <button
                type="button"
                className={`btn btn-sm ${settings.viewMode === '2d' ? 'btn-gold' : 'btn-outline'}`}
                onClick={() => onUpdate({ viewMode: '2d' })}
              >
                2.5D 清晰平面
              </button>
            </div>
          </div>
        )}

        <div className="field-label">
          <span>默认机器人强度</span>
          <div className="toggle-row">
            {BOT_LEVELS.map((l) => (
              <button
                key={l.id}
                className={`btn btn-sm ${settings.botLevel === l.id ? 'btn-gold' : 'btn-outline'}`}
                onClick={() => onUpdate({ botLevel: l.id })}
              >
                {l.name}
              </button>
            ))}
          </div>
        </div>

        <div className="switch-list">
          <label className="switch-row">
            <span>报牌语音（真人普通话）</span>
            <input
              type="checkbox"
              checked={settings.voiceEnabled}
              onChange={(e) => onUpdate({ voiceEnabled: e.target.checked })}
            />
          </label>
          <label className="switch-row">
            <span>拟真落牌与胡牌音效</span>
            <input
              type="checkbox"
              checked={settings.sfxEnabled}
              onChange={(e) => onUpdate({ sfxEnabled: e.target.checked })}
            />
          </label>
          <label className="switch-row">
            <span>牌桌显示“规则提示”按钮</span>
            <input
              type="checkbox"
              checked={settings.showHintHelper}
              onChange={(e) => onUpdate({ showHintHelper: e.target.checked })}
            />
          </label>
        </div>

        <label className="field-label">
          <span>
            {updater.versionInfo.platform === 'ios'
              ? '默认局域网 / 服务器地址（使用房服建房时填写）'
              : '默认局域网 / 服务器地址（可选，留空自动检测）'}
          </span>
          <input
            className="input-box"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            placeholder="例如 http://192.168.1.8:3002"
            value={settings.serverUrl}
            onChange={(e) => onUpdate({ serverUrl: e.target.value })}
          />
        </label>

        <details className="p2p-advanced-details">
          <summary>🌐 互联网 P2P 节点高级配置（选填，留空自动使用内置国内节点）</summary>
          <div className="p2p-advanced-body">
            <label className="field-label">
              <span>自定义 WSS MQTT 信令地址</span>
              <input
                className="input-box"
                placeholder="例如 wss://broker.emqx.io:8084/mqtt"
                value={settings.p2pSignalingUrl}
                onChange={(e) => onUpdate({ p2pSignalingUrl: e.target.value })}
              />
            </label>
            <label className="field-label">
              <span>自定义 STUN / TURN 中继（解决双 4G/5G 对称 NAT，格式 turn:host:3478|账号|密码）</span>
              <textarea
                className="input-box p2p-code-textarea"
                rows={2}
                placeholder="可选，多条换行分隔，留空默认使用小米/腾讯/B站国内 STUN"
                value={settings.p2pIceServers}
                onChange={(e) => onUpdate({ p2pIceServers: e.target.value })}
              />
            </label>
          </div>
        </details>

        <div className="field-label update-settings-box">
          <div className="field-label-row">
            <span>{updater.versionInfo.platform === 'ios' ? '客户端版本' : '客户端版本与热更新'}</span>
            <span className="update-ver-tag">
              v{updater.versionInfo.bundleVersion}
              {updater.versionInfo.hotActive ? ' · 热更生效' : ''}
            </span>
          </div>
          {updater.versionInfo.platform !== 'ios' && (
            <>
              <div className="update-settings-actions">
                <button
                  type="button"
                  className={`btn btn-sm ${updater.hasAvailableUpdate ? 'btn-gold' : 'btn-outline'}`}
                  disabled={updater.checking}
                  onClick={() => {
                    if (updater.hasAvailableUpdate) {
                      onClose();
                      updater.openModal();
                    } else {
                      void updater.checkNow({ silent: false });
                    }
                  }}
                >
                  {updater.checking
                    ? '检查中…'
                    : updater.hasAvailableUpdate
                      ? `发现新版 v${updater.result?.manifest?.version} · 点击更新`
                      : '检查更新'}
                </button>
                {updater.versionInfo.hotActive && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={updater.rollbackHotUpdate}
                  >
                    恢复内置版 (v{updater.versionInfo.nativeVersion})
                  </button>
                )}
              </div>
              <input
                className="input-box"
                placeholder="自定义更新清单 URL（选填，留空默认 GitHub Releases）"
                value={settings.updateManifestUrl}
                onChange={(e) => onUpdate({ updateManifestUrl: e.target.value })}
              />
            </>
          )}
        </div>
      </div>
      <div className="modal-foot">
        <button className="btn btn-gold" onClick={onClose}>完成</button>
      </div>
    </div>
  </div>
);

/* ===================== 5. 客户端热更新 / 版本升级弹窗 ===================== */

interface UpdateModalProps {
  updater: AppUpdaterState;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({ updater }) => {
  const { versionInfo, result, progress, checking } = updater;
  const manifest = result?.manifest;
  const isHot = result?.status === 'hot-available';
  const isNative = result?.status === 'native-available';
  const isBusy =
    progress.state === 'downloading' ||
    progress.state === 'verifying' ||
    progress.state === 'extracting';
  const isReady = progress.state === 'ready';

  const platformDl = manifest ? pickPlatformDownloadUrl(versionInfo.platform, manifest) : null;

  const progressText = (() => {
    if (progress.state === 'downloading') {
      const sizeStr =
        progress.totalBytes > 0
          ? ` (${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)})`
          : progress.downloadedBytes > 0
            ? ` (${formatBytes(progress.downloadedBytes)})`
            : '';
      return `正在下载热更新包 ${progress.progress}%${sizeStr}`;
    }
    if (progress.state === 'verifying') return '正在校验 SHA-256 完整性…';
    if (progress.state === 'extracting') return '正在安全解压并切换新版本…';
    if (progress.state === 'ready') return `v${progress.version} 热更新已就绪，点击刷新立即生效！`;
    if (progress.state === 'error') return `热更新失败：${progress.error}`;
    return '';
  })();

  return (
    <div className="modal-backdrop" onClick={isBusy ? undefined : updater.closeModal}>
      <div className="modal-card modal-sm update-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="update-head-title">
            <h3 className="serif">
              {isReady
                ? '热更新已就绪'
                : isHot
                  ? '发现新版本（支持热更新）'
                  : isNative
                    ? '发现新版安装包'
                    : '版本检查'}
            </h3>
          </div>
          {!isBusy && (
            <button className="modal-close" onClick={updater.closeModal}>✕</button>
          )}
        </div>

        <div className="modal-body update-modal-body">
          <div className="update-ver-compare">
            <div className="update-ver-box">
              <span>当前版本</span>
              <strong>v{versionInfo.bundleVersion}</strong>
            </div>
            <span className="update-arrow">→</span>
            <div className="update-ver-box highlight">
              <span>最新版本</span>
              <strong>v{manifest?.version ?? versionInfo.bundleVersion}</strong>
            </div>
          </div>

          {isHot && manifest && (
            <div className="update-mode-pill hot">
              ⚡ 轻量热更新{manifest.bundleSize ? `（约 ${formatBytes(manifest.bundleSize)}）` : ''} · 无需重装，秒级生效
            </div>
          )}
          {isNative && (
            <div className="update-mode-pill native">
              📦 包含原生客户端升级，需下载新版安装包覆盖安装
            </div>
          )}

          {manifest?.notes && (
            <div className="update-notes-box">
              <strong>更新内容</strong>
              <p>{manifest.notes}</p>
            </div>
          )}

          {result?.status === 'up-to-date' && (
            <div className="update-status-ok">
              ✓ 当前已是最新版本（原生壳 v{versionInfo.nativeVersion}
              {versionInfo.hotActive ? ` · 热更 v${versionInfo.bundleVersion}` : ''}）
            </div>
          )}

          {result?.status === 'error' && (
            <div className="update-status-err">
              检查更新失败：{result.error}
            </div>
          )}

          {progress.state !== 'idle' && (
            <div className="update-progress-wrap">
              <div className="update-progress-bar">
                <div
                  className={`update-progress-fill ${progress.state === 'error' ? 'err' : ''}`}
                  style={{ width: `${Math.max(4, progress.progress)}%` }}
                />
              </div>
              <span className={`update-progress-text ${progress.state === 'error' ? 'err' : ''}`}>
                {progressText}
              </span>
            </div>
          )}
        </div>

        <div className="modal-foot update-modal-foot">
          {isReady ? (
            <button className="btn btn-gold" onClick={updater.applyReload}>
              立即刷新生效
            </button>
          ) : isHot ? (
            <>
              <button
                className="btn btn-ghost"
                disabled={isBusy}
                onClick={updater.skipCurrentUpdate}
              >
                暂不更新
              </button>
              <button
                className="btn btn-gold"
                disabled={isBusy}
                onClick={() => void updater.startHotUpdate()}
              >
                {isBusy ? '更新中…' : '立即热更新'}
              </button>
            </>
          ) : isNative && platformDl ? (
            <>
              <button className="btn btn-ghost" onClick={updater.skipCurrentUpdate}>
                稍后再说
              </button>
              <button
                className="btn btn-gold"
                onClick={() => updater.openDownloadUrl(platformDl.url)}
              >
                {platformDl.label}
              </button>
            </>
          ) : (
            <>
              <button
                className="btn btn-outline"
                disabled={checking}
                onClick={() => void updater.checkNow({ silent: false })}
              >
                {checking ? '检查中…' : '重新检查'}
              </button>
              <button className="btn btn-gold" onClick={updater.closeModal}>
                确定
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
