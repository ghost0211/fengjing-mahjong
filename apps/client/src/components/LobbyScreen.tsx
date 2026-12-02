import React, { useMemo, useState } from 'react';
import {
  TileId,
  VOICE_PACK_META,
  type BotLevel,
  type LocalRecordEntry,
  type RoomSummary,
} from '@fengjing/protocol';
import {
  isNativeLanHostSupported,
  parseLanJoinUrl,
  type DiscoveredLanHost,
} from '../net/androidLan.js';
import type { AppUpdaterState } from '../hooks/useAppUpdater.js';
import type { ServerLanInfo, SessionMode } from '../hooks/useGameClient.js';
import type { ConnectionStatus } from '../net/wsClient.js';
import { is3DOnlyClient, type TableSkin, type UserSettings } from '../utils/storage.js';
import { MahjongTile } from './MahjongTile.js';

interface LobbyScreenProps {
  settings: UserSettings;
  records: LocalRecordEntry[];
  connStatus: ConnectionStatus;
  sessionMode: SessionMode;
  onUpdateSettings: (patch: Partial<UserSettings>) => void;
  discoveredHosts: DiscoveredLanHost[];
  serverLanInfo: ServerLanInfo | null;
  roomsList: RoomSummary[];
  onStartOffline: (level: BotLevel, debugMode?: boolean) => void;
  onStartLanHost: () => void;
  onStartP2pHost: () => void;
  onJoinP2pRoom: (roomId: string) => void;
  onBeginManualP2pJoin: (
    offerCode: string,
    onStage?: (stage: string) => void,
  ) => Promise<{ roomId: string; answerCode: string }>;
  onCancelConnect: () => void;
  onJoinRemote: (baseUrl: string, roomId: string) => void;
  onConnectServer: (baseUrl: string) => void;
  onCopy: (text: string) => void;
  onOpenRules: () => void;
  onOpenRecords: () => void;
  onOpenSettings: () => void;
  updater: AppUpdaterState;
}

const BOT_LEVEL_LABELS: Array<{ id: BotLevel; name: string; desc: string }> = [
  { id: 'casual', name: '休闲', desc: '轻松练手' },
  { id: 'standard', name: '进阶', desc: '攻守平衡' },
  { id: 'master', name: '大师', desc: '精算大牌' },
];

const QUICK_SKINS: Array<{ id: TableSkin; label: string; color: string }> = [
  { id: 'jade', label: '古镇翠玉', color: '#246c54' },
  { id: 'cinnabar', label: '朱漆雅堂', color: '#8f2c24' },
  { id: 'night-blue', label: '青花夜月', color: '#274d8e' },
];

const RULE_BADGES: Array<{ title: string; sub: string }> = [
  { title: '三张百搭', sub: '翻牌即百搭' },
  { title: '无吃不点炮', sub: '自摸 / 抢杠胡' },
  { title: '清一色 · 大吊车', sub: '8 倍起胡' },
  { title: '番数封顶', sub: '16 倍 / 32 倍 / 不限' },
];

export const LobbyScreen: React.FC<LobbyScreenProps> = ({
  settings,
  records,
  connStatus,
  sessionMode,
  onUpdateSettings,
  discoveredHosts,
  serverLanInfo,
  roomsList,
  onStartOffline,
  onStartLanHost,
  onStartP2pHost,
  onJoinP2pRoom,
  onBeginManualP2pJoin,
  onCancelConnect,
  onJoinRemote,
  onConnectServer,
  onCopy,
  onOpenRules,
  onOpenRecords,
  onOpenSettings,
  updater,
}) => {
  const [joinModalOpen, setJoinModalOpen] = useState(false);
  const [joinTab, setJoinTab] = useState<'p2p' | 'lan' | 'manual'>('p2p');
  const [roomCode, setRoomCode] = useState('');
  const [customServer, setCustomServer] = useState(settings.serverUrl);
  const [manualOfferInput, setManualOfferInput] = useState('');
  const [manualAnswerCode, setManualAnswerCode] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualStage, setManualStage] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);

  const isApk = isNativeLanHostSupported();
  const isIos = updater.versionInfo.platform === 'ios';
  const lanInvite = parseLanJoinUrl(customServer);
  const enteredServerUrl = lanInvite?.serverUrl ?? customServer.trim();
  const effectiveServerUrl =
    enteredServerUrl ||
    settings.serverUrl.trim() ||
    (typeof window !== 'undefined' &&
    window.location.protocol.startsWith('http') &&
    !window.location.hostname.endsWith('.local')
      ? window.location.origin
      : 'http://127.0.0.1:3002');
  const joinRoomCode = joinTab === 'lan' ? lanInvite?.roomId ?? roomCode : roomCode;
  const canSubmitJoin =
    joinRoomCode.length === 6 && !(isIos && joinTab === 'lan' && !enteredServerUrl);

  const stats = useMemo(() => {
    const total = records.length;
    const wins = records.filter((r) => !r.isDraw && r.winnerSeat === r.mySeat).length;
    const winRate = total > 0 ? Math.round((wins / total) * 100) : 0;
    return { total, wins, winRate };
  }, [records]);

  const avatarChar = Array.from(settings.playerName.trim())[0] || '枫';
  const activeVoiceName =
    VOICE_PACK_META.find((v) => v.id === settings.voiceId)?.name ??
    (settings.gender === 'female' ? '晓晓' : '云健');
  const visibleHosts = discoveredHosts.filter((h) => !h.isSelf);

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (joinTab === 'manual' || !canSubmitJoin) return;
    if (joinTab === 'p2p') {
      onJoinP2pRoom(joinRoomCode);
      setJoinModalOpen(false);
      return;
    }
    if (enteredServerUrl !== settings.serverUrl) {
      onUpdateSettings({ serverUrl: enteredServerUrl });
    }
    onJoinRemote(effectiveServerUrl, joinRoomCode);
    setJoinModalOpen(false);
  };

  const handleGenerateManualAnswer = async () => {
    setManualError(null);
    setManualBusy(true);
    setManualStage('正在探测网络并生成应答口令…');
    try {
      const { answerCode } = await onBeginManualP2pJoin(manualOfferInput, (stage) => {
        setManualStage(stage);
      });
      setManualAnswerCode(answerCode);
      onCopy(answerCode);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : '解析邀请口令失败');
    } finally {
      setManualBusy(false);
      setManualStage('');
    }
  };

  const openJoinModal = (initialTab: 'p2p' | 'lan' | 'manual' = 'p2p') => {
    if (isIos) setCustomServer(settings.serverUrl);
    setJoinTab(initialTab);
    setManualError(null);
    setJoinModalOpen(true);
  };

  return (
    <div className="lobby-shell">
      {/* 枫泾古镇水乡意境底图与角花金边框架 */}
      <div className="lobby-backdrop" aria-hidden="true" />
      <div className="lobby-frame-ornament" aria-hidden="true" />

      {/* 顶部通透导航栏 */}
      <header className="lobby-topbar">
        <button className="profile-medallion" onClick={onOpenSettings} title="点击修改昵称、配音与外观">
          <span className="medallion-avatar serif">{avatarChar}</span>
          <div className="profile-meta">
            <div className="profile-name-row">
              <span className="profile-name">{settings.playerName}</span>
              <span className="voice-mini-tag">{activeVoiceName}</span>
            </div>
            <span className="profile-sub">
              {stats.total > 0
                ? `已战 ${stats.total} 局 · 胡牌 ${stats.wins} 局 (${stats.winRate}%)`
                : '枫泾古镇茶社 · 点击个性化设置'}
            </span>
          </div>
        </button>

        <div className="lobby-nav-actions">
          {/* 快捷换肤玉珠 */}
          <div className="skin-dot-strip" role="group" aria-label="快捷切换主题">
            {QUICK_SKINS.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`skin-dot-btn ${settings.skin === s.id ? 'active' : ''}`}
                title={s.label}
                style={{ background: s.color }}
                onClick={() => onUpdateSettings({ skin: s.id })}
              />
            ))}
          </div>

          <button className="nav-glass-btn" onClick={onOpenRules}>
            <svg viewBox="0 0 24 24" className="ui-svg-icon" aria-hidden="true">
              <path
                fill="currentColor"
                d="M5 4.5A2.5 2.5 0 0 1 7.5 2H19a1 1 0 0 1 1 1v16.5a1 1 0 0 1-1 1H7.5A2.5 2.5 0 0 1 5 18V4.5Zm2.5-.5a.5.5 0 0 0-.5.5V16a2.49 2.49 0 0 1 1.5-.5H18V4H7.5ZM7 18a.5.5 0 0 0 .5.5H18v-1H7.5a.5.5 0 0 0-.5.5Z"
              />
            </svg>
            <span>规则</span>
          </button>

          <button className="nav-glass-btn" onClick={onOpenRecords}>
            <svg viewBox="0 0 24 24" className="ui-svg-icon" aria-hidden="true">
              <path
                fill="currentColor"
                d="M6 3h12v3h2.5a1 1 0 0 1 1 1v2a4.5 4.5 0 0 1-4.08 4.48A6.01 6.01 0 0 1 13 16.92V19h3.5v2h-9v-2H11v-2.08a6.01 6.01 0 0 1-4.42-3.44A4.5 4.5 0 0 1 2.5 9V7a1 1 0 0 1 1-1H6V3Zm-1.5 5v1a2.5 2.5 0 0 0 1.66 2.36A6.04 6.04 0 0 1 6 10V8H4.5Zm13.5 2c0 .47-.06.92-.16 1.36A2.5 2.5 0 0 0 19.5 9V8H18v2Z"
              />
            </svg>
            <span>战绩</span>
            {stats.total > 0 && <em className="nav-count-dot">{stats.total}</em>}
          </button>

          {!isIos && (
            <button
              className="nav-glass-btn nav-update-btn"
              onClick={() => {
                if (updater.hasAvailableUpdate) {
                  updater.openModal();
                } else {
                  void updater.checkNow({ silent: false });
                }
              }}
              title={`当前版本 v${updater.versionInfo.bundleVersion}，点击检查热更新`}
            >
              <svg viewBox="0 0 24 24" className="ui-svg-icon" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.93 7.93 0 0 0 20 12c0-4.42-3.58-8-8-8Zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.93 7.93 0 0 0 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3Z"
                />
              </svg>
              <span>
                {updater.checking
                  ? '检查中'
                  : updater.hasAvailableUpdate
                    ? '有更新'
                    : `v${updater.versionInfo.bundleVersion}`}
              </span>
              {updater.hasAvailableUpdate && <em className="nav-update-dot" aria-hidden="true" />}
            </button>
          )}

          <button className="nav-glass-btn" onClick={onOpenSettings}>
            <svg viewBox="0 0 24 24" className="ui-svg-icon" aria-hidden="true">
              <path
                fill="currentColor"
                d="M12 8.75a3.25 3.25 0 1 0 0 6.5 3.25 3.25 0 0 0 0-6.5Zm8.94 2.25-1.76-.58a7.4 7.4 0 0 0-.64-1.54l.83-1.66a1 1 0 0 0-.18-1.15l-1.26-1.26a1 1 0 0 0-1.15-.18l-1.66.83a7.4 7.4 0 0 0-1.54-.64L13 3.06a1 1 0 0 0-.95-.68h-1.78a1 1 0 0 0-.95.68l-.58 1.76a7.4 7.4 0 0 0-1.54.64l-1.66-.83a1 1 0 0 0-1.15.18L3.13 6.07a1 1 0 0 0-.18 1.15l.83 1.66c-.27.49-.48 1-.64 1.54l-1.76.58a1 1 0 0 0-.68.95v1.78a1 1 0 0 0 .68.95l1.76.58c.16.54.37 1.05.64 1.54l-.83 1.66a1 1 0 0 0 .18 1.15l1.26 1.26a1 1 0 0 0 1.15.18l1.66-.83c.49.27 1 .48 1.54.64l.58 1.76a1 1 0 0 0 .95.68h1.78a1 1 0 0 0 .95-.68l.58-1.76c.54-.16 1.05-.37 1.54-.64l1.66.83a1 1 0 0 0 1.15-.18l1.26-1.26a1 1 0 0 0 .18-1.15l-.83-1.66c.27-.49.48-1 .64-1.54l1.76-.58a1 1 0 0 0 .68-.95v-1.78a1 1 0 0 0-.68-.95Z"
              />
            </svg>
            <span>设置</span>
          </button>
        </div>
      </header>

      {/* 主舞台：左侧古镇金匾 + 沉浸玩法区 | 右侧局域网雷达 + 牌例雅签 */}
      <main className="lobby-main">
        <section className="lobby-left-stage">
          {/* 顶部品牌华盖：枫叶玉印 + 烫金大字 + 立体麻将牌扇 */}
          <div className="lobby-hero">
            <div className="hero-brand-copy">
              <div className="hero-title-row">
                <svg viewBox="0 0 36 36" className="hero-maple-crest" aria-hidden="true">
                  <defs>
                    <linearGradient id="mapleGrad" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#ff7a52" />
                      <stop offset="55%" stopColor="#d83a28" />
                      <stop offset="100%" stopColor="#9d1b12" />
                    </linearGradient>
                  </defs>
                  <circle cx="18" cy="18" r="16.5" fill="rgba(216,181,108,0.12)" stroke="#e5c678" strokeWidth="1.2" />
                  <path
                    fill="url(#mapleGrad)"
                    d="M18 5.5 20.6 12.6 26.8 10.2 23.4 16 29 18.6 22.8 21 24.4 25.4 19 23.2 19 29.8 17 29.8 17 23.2 11.6 25.4 13.2 21 7 18.6 12.6 16 9.2 10.2 15.4 12.6Z"
                  />
                </svg>
                <h1 className="hero-brand-title serif">枫泾麻将</h1>
                <span className="hero-cinnabar-seal serif">正宗三百搭</span>
              </div>
              <p className="hero-tagline">
                江南古镇百搭雅韵 · 3D 实景玉瓷牌桌 · 离线畅玩与局域网零云端联机
              </p>
            </div>

            <div className="hero-tile-fan" aria-hidden="true">
              <div className="fan-tile fan-tile-l">
                <MahjongTile tile={TileId.Red} size="meld" />
              </div>
              <div className="fan-tile fan-tile-c">
                <MahjongTile tile={TileId.Green} size="meld" isBaida />
              </div>
              <div className="fan-tile fan-tile-r">
                <MahjongTile tile={TileId.White} size="meld" />
              </div>
            </div>
          </div>

          {/* 主卡：单机对局（离线规则 AI） */}
          <article className="salon-card salon-card-primary">
            <div className="salon-card-head">
              <div>
                <div className="salon-kicker-row">
                  <span className="mode-badge">纯离线 · 零流量</span>
                  {!is3DOnlyClient() && (
                    <button
                      type="button"
                      className="view-mode-pill"
                      onClick={() =>
                        onUpdateSettings({
                          viewMode: settings.viewMode === '2d' ? '3d' : '2d',
                        })
                      }
                      title="点击切换 3D 立体实景 / 2.5D 清晰平面"
                    >
                      {settings.viewMode === '2d' ? '当前：2.5D 平面' : '当前：3D 立体实景'}
                    </button>
                  )}
                </div>
                <h2 className="serif">单机开局 · 规则智算陪打</h2>
              </div>
            </div>

            <div className="bot-level-picker" role="group" aria-label="机器人难度">
              {BOT_LEVEL_LABELS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`level-chip ${settings.botLevel === item.id ? 'active' : ''}`}
                  onClick={() => onUpdateSettings({ botLevel: item.id })}
                >
                  <strong>{item.name}</strong>
                  <span>{item.desc}</span>
                </button>
              ))}
            </div>

            <div className="salon-primary-actions">
              <button
                className="btn btn-gold btn-hero-play"
                onClick={() => onStartOffline(settings.botLevel, false)}
              >
                <svg viewBox="0 0 24 24" className="ui-svg-icon" aria-hidden="true">
                  <path fill="currentColor" d="M8 5.14v13.72a1 1 0 0 0 1.53.85l10.8-6.86a1 1 0 0 0 0-1.7L9.53 4.29A1 1 0 0 0 8 5.14Z" />
                </svg>
                <span className="serif">立即开局</span>
                <small>+3 智能牌友</small>
              </button>
              <button
                className="btn btn-glass-secondary"
                title="开启上帝视角查看四家手牌"
                onClick={() => onStartOffline(settings.botLevel, true)}
              >
                <svg viewBox="0 0 24 24" className="ui-svg-icon" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M12 5C6.5 5 2.1 8.4 1 12c1.1 3.6 5.5 7 11 7s9.9-3.4 11-7c-1.1-3.6-5.5-7-11-7Zm0 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8Zm0-6.2a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4Z"
                  />
                </svg>
                <span>明牌体验</span>
              </button>
            </div>
          </article>

          {/* 下排三联机卡片：互联网 P2P 建房 / 局域网建房 / 输房号加入 */}
          <div className="salon-dual-row salon-triple-row">
            <article className="salon-mini-card salon-mini-sky" onClick={onStartP2pHost}>
              <div className="mini-card-icon mini-icon-sky" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <path
                    fill="currentColor"
                    d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm6.93 9h-3.17a15.3 15.3 0 0 0-1.29-5.06A8.03 8.03 0 0 1 18.93 11ZM12 4.04c.83 1.2 1.48 2.9 1.76 4.96h-3.52c.28-2.06.93-3.76 1.76-4.96ZM4.26 14a8.1 8.1 0 0 1 0-4h3.38a16.5 16.5 0 0 0 0 4Zm.81 2h2.95a15.3 15.3 0 0 0 1.29 5.06A8.03 8.03 0 0 1 5.07 16Zm2.95-8H5.07a8.03 8.03 0 0 1 4.24-3.06A15.3 15.3 0 0 0 8.02 8ZM12 19.96c-.83-1.2-1.48-2.9-1.76-4.96h3.52c-.28 2.06-.93 3.76-1.76 4.96Zm2.34-6.96H9.66a14.4 14.4 0 0 1 0-2h4.68a14.4 14.4 0 0 1 0 2Zm.35 6.06A15.3 15.3 0 0 0 15.98 16h2.95a8.03 8.03 0 0 1-4.24 3.06Zm1.67-5.06a16.5 16.5 0 0 0 0-4h3.38a8.1 8.1 0 0 1 0 4Z"
                  />
                </svg>
              </div>
              <div className="mini-card-copy">
                <h3 className="serif">互联网 P2P 建房</h3>
                <p>免云服务器 · 6 位房号直连</p>
              </div>
              <span className="mini-card-arrow">开房 ›</span>
            </article>

            <article className="salon-mini-card salon-mini-jade" onClick={onStartLanHost}>
              <div className="mini-card-icon mini-icon-jade" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <path
                    fill="currentColor"
                    d="M12 18a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm-4.95-2.05a7 7 0 0 1 9.9 0l1.42-1.42a9 9 0 0 0-12.74 0l1.42 1.42Zm-2.83-2.83a11 11 0 0 1 15.56 0l1.42-1.42a13 13 0 0 0-18.4 0l1.42 1.42Z"
                  />
                </svg>
              </div>
              <div className="mini-card-copy">
                <h3 className="serif">{isApk ? '局域网建房' : '创建联机房间'}</h3>
                <p>
                  {isApk
                    ? '同 Wi-Fi 扫码或自动发现'
                    : serverLanInfo && serverLanInfo.ips.length > 0
                      ? `局域网房服 ${serverLanInfo.ips[0]}:${serverLanInfo.port}`
                      : '建房邀亲友，可混编规则机器人补位'}
                </p>
              </div>
              <span className="mini-card-arrow">进入 ›</span>
            </article>

            <article
              className="salon-mini-card salon-mini-amber"
              onClick={() => openJoinModal('p2p')}
            >
              <div className="mini-card-icon mini-icon-amber" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <path
                    fill="currentColor"
                    d="M12.65 10A5.5 5.5 0 1 0 7.5 17a5.49 5.49 0 0 0 5.15-3.5H16v2.5h2.5v-2.5H21V11h-8.35ZM7.5 14a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z"
                  />
                </svg>
              </div>
              <div className="mini-card-copy">
                <h3 className="serif">输房号加入</h3>
                <p>互联网房号 · IP · 微信口令</p>
              </div>
              <span className="mini-card-arrow">加入 ›</span>
            </article>
          </div>

          {sessionMode === 'p2p-guest' && connStatus === 'connecting' && (
            <div className="p2p-connecting-bar">
              <span>🌐 正在通过互联网 P2P 打洞连接房主客户端，请稍候…</span>
              <button type="button" className="btn btn-xs btn-ghost" onClick={onCancelConnect}>
                取消连接
              </button>
            </div>
          )}
        </section>

        {/* 右侧：附近局域网牌桌雷达 + 枫泾核心规则铭牌 */}
        <aside className="nearby-panel">
          <div className="nearby-header">
            <div className="nearby-title-wrap">
              <span className="radar-live-dot" aria-hidden="true" />
              <div>
                <h3 className="serif">附近局域网牌桌</h3>
                <span className="nearby-sub">
                  {isApk ? '正自动搜索同 Wi-Fi / 热点房主' : '连接局域网桌面房服后显示'}
                </span>
              </div>
            </div>
            {!isApk && (
              <button
                className="btn btn-xs btn-outline"
                onClick={() => {
                  if (isIos && !(enteredServerUrl || settings.serverUrl.trim())) {
                    openJoinModal('lan');
                  } else {
                    onConnectServer(effectiveServerUrl);
                  }
                }}
              >
                刷新
              </button>
            )}
          </div>

          <div className="nearby-list">
            {visibleHosts.map((host) => (
              <div className="nearby-item" key={`${host.ip}:${host.port}`}>
                <div className="nearby-item-info">
                  <div className="nearby-item-title">
                    <strong>{host.hostName}</strong>
                    <span className="seat-dots" aria-label={`${host.occupied}/4人`}>
                      {[0, 1, 2, 3].map((i) => (
                        <i key={i} className={i < host.occupied ? 'on' : ''} />
                      ))}
                    </span>
                  </div>
                  <span>
                    {host.ip}:{host.port} · {host.roomId ? `房号 ${host.roomId}` : '大厅'}
                  </span>
                </div>
                <button
                  className="btn btn-xs btn-gold"
                  disabled={!host.roomId || host.status !== 'WAITING'}
                  onClick={() => onJoinRemote(host.url, host.roomId)}
                >
                  {host.status === 'WAITING' ? '入座' : '对局中'}
                </button>
              </div>
            ))}

            {roomsList.map((room) => (
              <div className="nearby-item" key={room.roomId}>
                <div className="nearby-item-info">
                  <div className="nearby-item-title">
                    <strong>
                      房号 {room.roomId} · {room.hostName}
                    </strong>
                    <span className="seat-dots" aria-label={`${room.occupied}/4人`}>
                      {[0, 1, 2, 3].map((i) => (
                        <i key={i} className={i < room.occupied ? 'on' : ''} />
                      ))}
                    </span>
                  </div>
                  <span>
                    真人 {room.humanCount} 位 ·{' '}
                    {room.status === 'WAITING' ? '等待开局' : `第 ${room.roundNumber} 局`}
                  </span>
                </div>
                <button
                  className="btn btn-xs btn-gold"
                  disabled={room.status !== 'WAITING'}
                  onClick={() => onJoinRemote(effectiveServerUrl, room.roomId)}
                >
                  入座
                </button>
              </div>
            ))}

            {visibleHosts.length === 0 && roomsList.length === 0 && (
              <div className="nearby-empty">
                <div className="radar-emblem" aria-hidden="true">
                  <span className="radar-ring r1" />
                  <span className="radar-ring r2" />
                  <span className="radar-core" />
                </div>
                <p className="serif">静候同桌牌友</p>
                <span>
                  {isIos
                    ? '点「刷新」填写房服地址'
                    : isApk
                      ? '任意一位亲友点「局域网建房」，牌桌将在此自动浮现'
                      : 'Windows 电脑运行 start-windows.bat 即可开启局域网房服'}
                </span>
              </div>
            )}
          </div>

          {/* 枫泾核心规则雅签 */}
          <div className="rule-plaque">
            <div className="rule-plaque-grid">
              {RULE_BADGES.map((b) => (
                <div className="rule-plaque-chip" key={b.title}>
                  <strong>{b.title}</strong>
                  <span>{b.sub}</span>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </main>

      {/* 加入房间弹窗（支持 互联网 P2P 房号 / 局域网 IP / 真·零云微信离线口令） */}
      {joinModalOpen && (
        <div className="modal-backdrop" onClick={() => setJoinModalOpen(false)}>
          <form
            className="modal-card modal-sm"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleJoinSubmit}
          >
            <div className="modal-head">
              <h3 className="serif">加入联机房间</h3>
              <button
                type="button"
                className="modal-close"
                onClick={() => setJoinModalOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="modal-body">
              <div className="join-mode-tabs" role="tablist">
                <button
                  type="button"
                  className={`join-tab-btn ${joinTab === 'p2p' ? 'active' : ''}`}
                  onClick={() => setJoinTab('p2p')}
                >
                  🌐 互联网房号
                </button>
                <button
                  type="button"
                  className={`join-tab-btn ${joinTab === 'lan' ? 'active' : ''}`}
                  onClick={() => setJoinTab('lan')}
                >
                  📡 局域网/IP
                </button>
                <button
                  type="button"
                  className={`join-tab-btn ${joinTab === 'manual' ? 'active' : ''}`}
                  onClick={() => setJoinTab('manual')}
                >
                  🔑 微信口令
                </button>
              </div>

              {joinTab === 'p2p' && (
                <>
                  <p className="p2p-hint-note">
                    免云服务器！输入房主生成的 6 位房间号，自动通过国内节点握手并建立 WebRTC P2P 直连。
                  </p>
                  <label className="field-label">
                    <span>6 位互联网房间号</span>
                    <input
                      className="input-box input-room-code"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      placeholder="请输入 6 位数字"
                      value={roomCode}
                      onChange={(e) => setRoomCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      autoFocus
                    />
                  </label>
                </>
              )}

              {joinTab === 'lan' && (
                <>
                  <label className="field-label">
                    <span>服务器地址或房间邀请链接</span>
                    <input
                      className="input-box"
                      type="text"
                      inputMode="url"
                      autoCapitalize="none"
                      autoCorrect="off"
                      placeholder="例如 http://192.168.1.8:3002"
                      value={customServer}
                      onChange={(e) => setCustomServer(e.target.value)}
                    />
                  </label>
                  <label className="field-label">
                    <span>6 位房间号</span>
                    <input
                      className="input-box input-room-code"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      placeholder="请输入 6 位数字"
                      value={joinRoomCode}
                      onChange={(e) => setRoomCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      readOnly={Boolean(lanInvite)}
                      autoFocus={!isIos}
                    />
                  </label>
                </>
              )}

              {joinTab === 'manual' && (
                <div className="manual-p2p-box">
                  <p className="p2p-hint-note">
                    真·零云离线直连：粘贴房主发来的邀请口令（FJMJ-O1 开头），生成应答口令发回房主即可直接入座。
                  </p>
                  <label className="field-label">
                    <span>1. 粘贴房主邀请口令</span>
                    <textarea
                      className="input-box p2p-code-textarea"
                      rows={3}
                      placeholder="粘贴 FJMJ-O1... 开头的邀请口令"
                      value={manualOfferInput}
                      onChange={(e) => setManualOfferInput(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btn-gold btn-sm"
                    disabled={manualBusy || !manualOfferInput.trim()}
                    onClick={() => void handleGenerateManualAnswer()}
                  >
                    {manualBusy
                      ? manualStage || '正在探测网络并生成应答口令…'
                      : '2. 生成并复制应答口令'}
                  </button>
                  {manualError && <p className="p2p-error-text">{manualError}</p>}
                  {manualAnswerCode && (
                    <div className="manual-answer-ready">
                      <span>已生成应答口令（已自动复制，发回房主粘贴即可自动入座）：</span>
                      <textarea
                        className="input-box p2p-code-textarea"
                        rows={3}
                        readOnly
                        value={manualAnswerCode}
                      />
                      <button
                        type="button"
                        className="btn btn-xs btn-outline"
                        onClick={() => onCopy(manualAnswerCode)}
                      >
                        📋 再次复制应答口令
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setJoinModalOpen(false)}
              >
                关闭
              </button>
              {joinTab !== 'manual' && (
                <button
                  type="submit"
                  className="btn btn-gold"
                  disabled={!canSubmitJoin}
                >
                  {joinTab === 'p2p' ? '🌐 P2P 直连牌桌' : '进入牌桌'}
                </button>
              )}
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
