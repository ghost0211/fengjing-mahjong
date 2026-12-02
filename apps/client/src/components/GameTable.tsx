import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  computeRemainingCounts,
  getDiscardTingMap,
  getLocalPlayHint,
  getWaitingTiles,
  type WaitingTileInfo,
} from '@fengjing/game-core';
import {
  BOT_PERSONALITY_BUDGET,
  VOICE_PACK_META,
  WIND_LABELS,
  computeOpeningDiceInfo,
  tileToZhName,
  type BotArchetype,
  type ClientMessage,
  type GameAction,
  type Meld,
  type PlayerView,
  type Seat,
  type Tile,
} from '@fengjing/protocol';
import { audioEngine, resolveWinAnnouncement } from '../utils/audio.js';
import { getMeldTilePlacements } from '../utils/meldLayout.js';
import { getRiverCell, getRiverColumns } from '../utils/riverLayout.js';
import type { VoiceChatController } from '../hooks/useGameClient.js';
import { is3DOnlyClient, type UserSettings } from '../utils/storage.js';
import {
  MahjongScene3D,
  computeIntroDrawnCount,
  computeIntroSeatHandCounts,
  isBaidaRelocatedToTail,
  type OpeningIntroState,
} from '../three/MahjongScene3D.js';
import { MahjongTile } from './MahjongTile.js';

const ARCHETYPE_ICON: Record<BotArchetype, string> = {
  gambler: '🔥',
  berserker: '⚡',
  steady: '🛡️',
  speedster: '💨',
  artisan: '🎯',
  tricky: '🎭',
};

interface GameTableProps {
  view: PlayerView;
  roundLimit?: number;
  settings: UserSettings;
  voiceChat: VoiceChatController;
  onUpdateSettings: (patch: Partial<UserSettings>) => void;
  onAction: (action: GameAction) => void;
  onSend: (msg: ClientMessage) => void;
  onLeave: () => void;
  onOpenRules: () => void;
  onOpenSettings: () => void;
}

const MELD_TAG: Record<Meld['type'], string> = {
  pong: '碰',
  ming_kong: '明杠',
  an_kong: '暗杠',
  bu_kong: '补杠',
};

export const GameTable: React.FC<GameTableProps> = ({
  view,
  roundLimit,
  settings,
  voiceChat,
  onUpdateSettings,
  onAction,
  onSend,
  onLeave,
  onOpenRules,
  onOpenSettings,
}) => {
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [kongPickerOpen, setKongPickerOpen] = useState(false);
  const [hintActive, setHintActive] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const roundLabel = `第 ${view.roundNumber}${roundLimit ? ` / ${roundLimit}` : ''} 局`;
  const toolsRef = useRef<HTMLDivElement>(null);
  const toolsButtonRef = useRef<HTMLButtonElement>(null);
  const [bannerState, setBannerState] = useState<{ text: string; seq: number } | null>(null);
  const [countdownSec, setCountdownSec] = useState<number | null>(null);
  const [inspectBotSeat, setInspectBotSeat] = useState<Seat | null>(null);
  const [baidaMoveNotice, setBaidaMoveNotice] = useState<string | null>(null);
  const [intro, setIntro] = useState<OpeningIntroState>({
    stage: 'done',
    dealStep: 13,
    stageStartedAt: 0,
  });
  const lastTickSecRef = useRef<number | null>(null);
  const lastBannerSeqRef = useRef<number>(0);
  const lastBannerRoundRef = useRef<string>('');
  const lastIntroRoundRef = useRef<string>('');
  const baidaRelocatedRoundRef = useRef<string>('');
  const baidaSeenInitialRoundRef = useRef<string>('');
  const wasStandingTingRef = useRef<boolean>(false);

  const mySeat = view.mySeat;
  const me = view.seats[mySeat];
  const isMultiplayer = view.seats.filter((s) => !s.isBot).length >= 2;
  const isPaused = Boolean(view.pausedBy);
  const isMyTurn = view.phase === 'PLAYING' && view.turn === mySeat;

  useEffect(() => {
    if (!toolsOpen) return;

    const closeOutside = (event: PointerEvent) => {
      if (!toolsRef.current?.contains(event.target as Node)) setToolsOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setToolsOpen(false);
      toolsButtonRef.current?.focus();
    };

    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [toolsOpen]);

  // 相对方位映射：下=本家(0)、右=下家(+1)、上=对家(+2)、左=上家(+3)
  const rightSeat = ((mySeat + 1) % 4) as Seat;
  const topSeat = ((mySeat + 2) % 4) as Seat;
  const leftSeat = ((mySeat + 3) % 4) as Seat;

  // 东南西北按牌桌顺时针排布（出牌流转仍为逆时针）
  const seatWind = (seat: Seat) => WIND_LABELS[(view.banker - seat + 4) % 4];

  // 开局仪式：136张完整牌墙 -> 庄家掷骰子(1.15s) -> 翻出百搭的同时按真实抓牌顺序4-4-4-1抓牌(1.15s..3.82s) -> 自动理牌开打(4.18s)
  useEffect(() => {
    const roundKey = `${view.roomId}#${view.roundNumber}`;
    if (roundKey === lastIntroRoundRef.current) return;
    lastIntroRoundRef.current = roundKey;

    const isFreshOpening =
      view.phase !== 'FINISHED' &&
      view.wallCount === 82 &&
      view.seats.every((s) => s.discards.length === 0 && s.melds.length === 0);

    if (!isFreshOpening) {
      setIntro({ stage: 'done', dealStep: 13, stageStartedAt: performance.now() });
      return;
    }

    const timers: ReturnType<typeof setTimeout>[] = [];
    setIntro({ stage: 'dice', dealStep: 0, stageStartedAt: performance.now() });

    for (let step = 1; step <= 12; step++) {
      timers.push(
        setTimeout(() => {
          setIntro({ stage: 'dealing', dealStep: step, stageStartedAt: performance.now() });
        }, 1150 + (step - 1) * 220),
      );
    }
    // 末轮各摸 1 张 + 庄家第 14 张
    timers.push(
      setTimeout(() => {
        setIntro({ stage: 'dealing', dealStep: 13, stageStartedAt: performance.now() });
      }, 3820),
    );
    // 抓牌结束自动理牌开打
    timers.push(
      setTimeout(() => {
        setIntro({ stage: 'done', dealStep: 13, stageStartedAt: performance.now() });
      }, 4180),
    );

    return () => {
      for (const t of timers) clearTimeout(t);
      audioEngine.cancelRoundStartSequence();
    };
  }, [view.roomId, view.roundNumber]);

  const introActive = intro.stage !== 'done';
  // 掷完骰子进入抓牌阶段即同步翻开百搭！
  const baidaRevealed = intro.stage !== 'dice';
  const openingDice = useMemo(
    () => view.openingDice ?? computeOpeningDiceInfo(view.banker, 3, 5),
    [view.openingDice, view.banker],
  );

  // 监测是否摸至翻出百搭的位置：首次触发时播放柔和提示音并弹出横幅提示「百搭移至末张右侧」
  const baidaAtTail =
    !introActive && view.phase !== 'FINISHED' && isBaidaRelocatedToTail(openingDice, view.wallCount);
  useEffect(() => {
    const roundKey = `${view.roomId}#${view.roundNumber}`;
    if (!baidaAtTail) {
      baidaSeenInitialRoundRef.current = roundKey;
      setBaidaMoveNotice(null);
      return;
    }
    if (
      baidaSeenInitialRoundRef.current === roundKey &&
      baidaRelocatedRoundRef.current !== roundKey
    ) {
      baidaRelocatedRoundRef.current = roundKey;
      // 离墙牌碰牌脆响 + 620ms 落至末张右侧时的绒桌接触声
      audioEngine.playTileContact(0.75);
      const landTimer = setTimeout(() => audioEngine.playTableContact(false), 620);
      setBaidaMoveNotice(`牌墙已摸至百搭位 · ${tileToZhName(view.baida)}移至末张右侧`);
      const t = setTimeout(() => setBaidaMoveNotice(null), 2400);
      return () => {
        clearTimeout(landTimer);
        clearTimeout(t);
      };
    }
  }, [baidaAtTail, view.roomId, view.roundNumber, view.baida]);
  const introSeatCounts = useMemo(
    () => computeIntroSeatHandCounts(view.banker, intro.stage, intro.dealStep),
    [view.banker, intro.stage, intro.dealStep],
  );
  const liveDisplayWallCount =
    intro.stage === 'dice'
      ? 136
      : intro.stage === 'dealing'
        ? 136 - computeIntroDrawnCount(intro.stage, intro.dealStep)
        : view.wallCount;

  const describeRelativeToBanker = (targetSeat: Seat): string => {
    const diff = (targetSeat - view.banker + 4) % 4;
    if (diff === 0) return '庄家门前';
    if (diff === 1) return '下家门前';
    if (diff === 2) return '对家门前';
    return '上家门前';
  };

  const introCeremonyText = (() => {
    const [d1, d2] = openingDice.dice;
    if (intro.stage === 'dice') {
      return `庄家掷骰 ${d1} + ${d2} = ${openingDice.sum} 点 · ${describeRelativeToBanker(openingDice.openWallSeat)}左起第 ${openingDice.startStackFromLeft} 堆起摸`;
    }
    if (intro.stage === 'dealing') {
      return `掷出 ${d1} + ${d2} = ${openingDice.sum} 点 · 翻出百搭 ${tileToZhName(view.baida)} · 抓牌中（余 ${liveDisplayWallCount} 张）`;
    }
    if (intro.stage === 'flip_baida') {
      return `${describeRelativeToBanker(openingDice.baidaWallSeat)}右起第 ${openingDice.baidaStackFromRight} 堆翻出百搭：${tileToZhName(view.baida)}`;
    }
    return null;
  })();

  // 电脑端在「按住说话」模式下支持按住空格键快捷讲话
  useEffect(() => {
    if (!isMultiplayer || voiceChat.micMode !== 'ptt') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      voiceChat.setPttPressed(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      voiceChat.setPttPressed(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [isMultiplayer, voiceChat]);

  // 重置选牌与提示状态
  useEffect(() => {
    setSelectedIdx(null);
    setKongPickerOpen(false);
    setHintActive(false);
  }, [view.turn, view.phase, view.roundNumber, me.hand?.length]);

  // 动作炫酷印章横幅（扫描本帧未处理的全部事件，避免杠牌后紧跟摸牌覆盖导致漏弹“杠！”）
  useEffect(() => {
    const roundKey = `${view.roomId}#${view.roundNumber}`;
    if (roundKey !== lastBannerRoundRef.current) {
      lastBannerRoundRef.current = roundKey;
      lastBannerSeqRef.current = 0;
    }

    const events =
      view.recentEvents && view.recentEvents.length > 0
        ? view.recentEvents
        : view.lastEvent
          ? [view.lastEvent]
          : [];
    const unseen = events
      .filter((e) => e.seq > lastBannerSeqRef.current)
      .sort((a, b) => a.seq - b.seq);
    if (unseen.length === 0) return;

    lastBannerSeqRef.current = unseen[unseen.length - 1].seq;
    let picked: { text: string; seq: number } | null = null;
    for (const ev of unseen) {
      if (ev.kind === 'pong') picked = { text: '碰！', seq: ev.seq };
      else if (ev.kind === 'ming_kong' || ev.kind === 'an_kong' || ev.kind === 'bu_kong') {
        picked = { text: '杠！', seq: ev.seq };
      } else if (ev.kind === 'win') {
        picked = { text: resolveWinAnnouncement(view.settlement).bannerText, seq: ev.seq };
      } else if (ev.kind === 'rob_kong') picked = { text: '抢杠胡！', seq: ev.seq };
      else if (ev.kind === 'draw_game') picked = { text: '流局', seq: ev.seq };
    }
    if (!picked) return;
    setBannerState(picked);
    const t = setTimeout(() => setBannerState(null), 1350);
    return () => clearTimeout(t);
  }, [view.roomId, view.roundNumber, view.lastEvent?.seq, view.recentEvents, view.settlement]);

  // 倒计时刷新 + 最后 5 秒木鱼滴答预警音（暂停或开局发牌期冻结不倒数）
  useEffect(() => {
    if (view.remainingMs === null || view.phase === 'FINISHED') {
      setCountdownSec(null);
      lastTickSecRef.current = null;
      return;
    }
    if (isPaused) {
      setCountdownSec(Math.max(0, Math.ceil(view.remainingMs / 1000)));
      return;
    }
    const deadline = Date.now() + view.remainingMs;
    const isMyPromptActive = !introActive && (isMyTurn || Boolean(view.askingPrompt));
    const tick = () => {
      const sec = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setCountdownSec(sec);
      if (isMyPromptActive && sec >= 1 && sec <= 5 && lastTickSecRef.current !== sec) {
        lastTickSecRef.current = sec;
        audioEngine.playCountdownTick();
      }
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [view.remainingMs, view.phase, view.turn, view.lastEvent?.seq, isMyTurn, view.askingPrompt, isPaused, introActive]);

  // 实时残张计数（用于听牌提示显示剩余活张）
  const remainingCounts = useMemo(() => computeRemainingCounts(view), [view]);

  // 将刚摸到的牌排到最右侧分离展示（提升真实麻将手感）
  const displayHand = useMemo(() => {
    const raw = me.hand ? [...me.hand] : [];
    if (me.lastDrawnTile !== null && raw.length > 0 && raw.length % 3 === 2) {
      const idx = raw.lastIndexOf(me.lastDrawnTile);
      if (idx !== -1) {
        raw.splice(idx, 1);
        raw.push(me.lastDrawnTile);
      }
    }
    return raw;
  }, [me.hand, me.lastDrawnTile]);

  // 开局抓牌阶段采用真实未排序抓牌顺序（防止前4张总全是万子），抓完进入 done 自动理牌为 displayHand
  const dealingHand = useMemo(() => {
    if (me.initialDealHand && me.initialDealHand.length > 0) {
      return me.initialDealHand;
    }
    return displayHand;
  }, [me.initialDealHand, displayHand]);

  const selectedTile: Tile | null =
    selectedIdx !== null && selectedIdx < displayHand.length ? displayHand[selectedIdx] : null;

  // 打牌听牌预览（14 张回合）与当前已听牌（13 张等待回合）
  const discardTingMap = useMemo(() => {
    if (!isMyTurn || !me.hand || me.hand.length + me.melds.length * 3 !== 14) {
      return new Map<Tile, WaitingTileInfo[]>();
    }
    return getDiscardTingMap(me.hand, me.melds, view.baida, view.scoreCap);
  }, [isMyTurn, me.hand, me.melds, view.baida, view.scoreCap]);

  const currentWaits: WaitingTileInfo[] = useMemo(() => {
    if (!me.hand) return [];
    if (isMyTurn && selectedTile !== null) {
      return discardTingMap.get(selectedTile) ?? [];
    }
    if (me.hand.length + me.melds.length * 3 === 13) {
      return getWaitingTiles(me.hand, me.melds, view.baida, view.scoreCap);
    }
    return [];
  }, [isMyTurn, selectedTile, discardTingMap, me.hand, me.melds, view.baida, view.scoreCap]);

  // 刚进入 13 张听牌状态时，播放清越玉磬听牌提示音
  const isStandingTing = Boolean(
    !isMyTurn &&
      view.phase !== 'FINISHED' &&
      me.hand &&
      me.hand.length + me.melds.length * 3 === 13 &&
      currentWaits.length > 0,
  );
  useEffect(() => {
    if (isStandingTing && !wasStandingTingRef.current) {
      audioEngine.playTingChime();
    }
    wasStandingTingRef.current = isStandingTing;
  }, [isStandingTing]);

  // 本地零延迟规则出牌提示
  const localHint = useMemo(() => {
    if (!hintActive && !settings.showHintHelper) return null;
    if (!hintActive) return null;
    return getLocalPlayHint(view);
  }, [hintActive, settings.showHintHelper, view]);

  const recommendedTile: Tile | null =
    localHint?.action.type === 'DISCARD' ? localHint.action.tile : null;

  const tingDiscardTiles = useMemo(
    () => new Set<Tile>(discardTingMap.keys()),
    [discardTingMap],
  );

  const force3D = is3DOnlyClient();
  const is3D = force3D || settings.viewMode !== '2d';

  const handle3DSelect = (idx: number | null) => {
    audioEngine.unlock();
    if (idx !== null) audioEngine.playSelectTick();
    setSelectedIdx(idx);
  };

  const handle3DDiscard = (tile: Tile) => {
    audioEngine.unlock();
    onAction({ type: 'DISCARD', tile });
    setSelectedIdx(null);
  };

  const handleTileClick = (idx: number) => {
    audioEngine.unlock();
    if (!isMyTurn || me.autoBot || isPaused) return;
    if (selectedIdx === idx) {
      const tile = displayHand[idx];
      onAction({ type: 'DISCARD', tile });
      setSelectedIdx(null);
    } else {
      audioEngine.playSelectTick();
      setSelectedIdx(idx);
    }
  };

  const handleTileDoubleClick = (idx: number) => {
    if (!isMyTurn || me.autoBot || isPaused) return;
    const tile = displayHand[idx];
    onAction({ type: 'DISCARD', tile });
    setSelectedIdx(null);
  };

  const handleSelfKongClick = () => {
    const opts = view.selfPrompt?.kongOptions ?? [];
    if (opts.length === 0) return;
    if (opts.length === 1) {
      const opt = opts[0];
      onAction(
        opt.kind === 'an_kong'
          ? { type: 'AN_KONG', tile: opt.tile }
          : { type: 'BU_KONG', tile: opt.tile },
      );
      return;
    }
    setKongPickerOpen((prev) => !prev);
  };

  const renderMelds = (melds: Meld[], compact = false) => {
    if (melds.length === 0) return null;
    return (
      <div className={`meld-strip ${compact ? 'compact' : ''}`}>
        {melds.map((meld, i) => (
          <div
            className={meld.type === 'pong' ? 'meld-group' : 'meld-group meld-group-kong'}
            key={`${meld.type}-${i}`}
          >
            {getMeldTilePlacements(meld).map(({ column, stacked, tile, faceDown }) => (
              <div
                className={stacked ? 'meld-tile meld-tile-stacked' : 'meld-tile'}
                key={stacked ? 'stacked' : column}
                style={{ gridColumn: column + 1 }}
              >
                <MahjongTile
                  tile={tile}
                  faceDown={faceDown}
                  size={compact ? 'mini' : 'meld'}
                  highlighted={tile !== null && tile === selectedTile}
                />
              </div>
            ))}
            <span className="meld-label">{MELD_TAG[meld.type]}</span>
          </div>
        ))}
      </div>
    );
  };

  const renderRiver = (seat: Seat, className: string) => {
    const discards = view.seats[seat].discards;
    const isLastSeat = view.lastDiscard?.seat === seat;
    return (
      <div
        className={`river-zone ${className}`}
        style={{ gridTemplateColumns: `repeat(${getRiverColumns(discards.length)}, minmax(0, 1fr))` }}
      >
        {discards.map((t, idx) => {
          const isLast = isLastSeat && idx === discards.length - 1;
          const { row, column } = getRiverCell(idx);
          return (
            <div
              key={`${seat}-d-${idx}`}
              className="river-cell"
              style={{ gridRow: row + 1, gridColumn: column + 1 }}
            >
              <MahjongTile
                tile={t}
                size="river"
                isBaida={t === view.baida}
                isLastDiscard={isLast}
                highlighted={selectedTile !== null && t === selectedTile}
              />
            </div>
          );
        })}
      </div>
    );
  };

  const renderSeatPlate = (seat: Seat, pos: 'top' | 'left' | 'right' | 'bottom') => {
    const s = view.seats[seat];
    const active = !introActive && !isPaused && view.phase === 'PLAYING' && view.turn === seat;
    const isBanker = view.banker === seat;
    const shownHandCount = introActive ? introSeatCounts[seat] : s.handCount;
    const personality = s.isBot ? s.botPersonality : undefined;
    const clickable = Boolean(personality);
    const isSelfSeat = seat === mySeat;
    const canMuteThis = isMultiplayer && !s.isBot && !isSelfSeat;
    const isMuted = canMuteThis && voiceChat.mutedSeats.includes(seat);
    const isSpeaking =
      isMultiplayer &&
      !s.isBot &&
      ((isSelfSeat && voiceChat.localTalking) || voiceChat.speakingSeats.includes(seat));
    return (
      <div
        className={`seat-plate seat-plate-${pos} ${active ? 'active-turn' : ''} ${clickable ? 'is-clickable' : ''} ${isSpeaking ? 'voice-speaking' : ''}`}
        onClick={clickable ? () => setInspectBotSeat(seat) : undefined}
        title={
          personality
            ? `${personality.label}（点击查看五维性格参数）：${personality.description}`
            : undefined
        }
      >
        <div className="plate-wind">{seatWind(seat)}</div>
        <div className="plate-info">
          <div className="plate-name-row">
            <span className="plate-name">{s.name}</span>
            {isBanker && <span className="banker-seal">庄</span>}
            {personality ? (
              <span className={`bot-arch-tag arch-${personality.archetype}`}>
                {personality.shortLabel}
              </span>
            ) : (
              s.isBot && <span className="bot-mini-tag">AI</span>
            )}
            {canMuteThis && (
              <button
                type="button"
                className={`plate-mute-btn ${isMuted ? 'is-muted' : ''}`}
                title={isMuted ? '点击取消静音该玩家' : '点击静音该玩家语音'}
                onClick={(e) => {
                  e.stopPropagation();
                  voiceChat.toggleMuteSeat(seat);
                }}
              >
                {isMuted ? '🔇' : isSpeaking ? '🔊' : '🔈'}
              </button>
            )}
            {!s.isOnline && !s.isBot && <span className="offline-tag">离线</span>}
          </div>
          <div className="plate-score-row">
            <span className="plate-score">{s.score} 分</span>
            <span className="plate-hand-cnt">{shownHandCount}张</span>
          </div>
        </div>
      </div>
    );
  };

  const renderOpponentHand = (seat: Seat, orient: 'horizontal' | 'vertical') => {
    const s = view.seats[seat];
    if (!introActive && s.hand && (view.debugOpenHands || view.phase === 'FINISHED')) {
      return (
        <div className={`opp-hand-open opp-${orient}`}>
          {s.hand.map((t, idx) => (
            <MahjongTile
              key={`${seat}-oh-${idx}`}
              tile={t}
              size="mini"
              isBaida={baidaRevealed && t === view.baida}
            />
          ))}
        </div>
      );
    }
    const visibleCount = introActive ? introSeatCounts[seat] : s.handCount;
    return (
      <div className={`opp-hand-backs opp-${orient}`}>
        {Array.from({ length: visibleCount }).map((_, idx) => (
          <div className="opp-back-tile" key={idx} />
        ))}
      </div>
    );
  };

  const showPromptBar =
    !introActive &&
    !isPaused &&
    !me.autoBot &&
    ((view.phase === 'ASKING' && view.askingPrompt !== null) ||
      (isMyTurn && view.selfPrompt !== null));

  return (
    <div
      className={
        is3D
          ? force3D
            ? 'table-shell table-shell-3d is-3d-only'
            : 'table-shell table-shell-3d'
          : 'table-shell'
      }
    >
      {/* 顶部功能条 */}
      <header className="table-topbar">
        <div className="table-top-left">
          <span className="top-chip top-chip-room">房号 {view.roomId}</span>
          <span className="top-chip top-chip-round">{roundLabel}</span>
          <div
            className="baida-pill"
            title={
              baidaRevealed
                ? `本局百搭：${tileToZhName(view.baida)}（共3张可摸）`
                : '正在掷骰抓牌，即将翻出百搭'
            }
          >
            <span className="baida-pill-label">百搭</span>
            {baidaRevealed ? (
              <>
                <MahjongTile tile={view.baida} size="mini" isBaida />
                <span className="baida-pill-name">{tileToZhName(view.baida)}</span>
              </>
            ) : (
              <>
                <span className="baida-pending-tile">
                  <MahjongTile tile={null} faceDown size="mini" />
                </span>
                <span className="baida-pill-name">待翻开…</span>
              </>
            )}
          </div>
          <span className="top-chip chip-wall">
            余墙 <strong>{liveDisplayWallCount}</strong>
          </span>
        </div>

        <div className="table-top-right">
          {!force3D && (
            <button
              className={`btn btn-xs table-view-btn ${is3D ? 'btn-gold' : 'btn-outline'}`}
              title="切换 3D 立体实景 / 2.5D 清晰平面"
              onClick={() => onUpdateSettings({ viewMode: is3D ? '2d' : '3d' })}
            >
              {is3D ? '🧊 3D' : '🀄 2.5D'}
            </button>
          )}
          {settings.showHintHelper && (isMyTurn || Boolean(view.askingPrompt)) && (
            <button
              className={`btn btn-xs table-hint-btn ${hintActive ? 'btn-gold' : 'btn-outline'}`}
              onClick={() => setHintActive((v) => !v)}
            >
              <span aria-hidden="true">💡</span>
              <span>
                <span className="hint-full-word">规则</span>提示
              </span>
            </button>
          )}
          {isMultiplayer && view.phase !== 'FINISHED' && (
            <button
              className={`btn btn-xs table-pause-btn ${isPaused ? 'btn-gold' : 'btn-ghost'}`}
              onClick={() => onSend({ type: 'SET_PAUSED', paused: !isPaused })}
            >
              {isPaused ? '▶ 继续' : '⏸ 暂停'}
            </button>
          )}
          <div className="table-tools" ref={toolsRef}>
            <button
              ref={toolsButtonRef}
              type="button"
              className={`btn btn-xs table-tools-toggle ${toolsOpen ? 'btn-gold' : 'btn-outline'}`}
              aria-expanded={toolsOpen}
              aria-controls="table-tools-actions"
              onClick={() => setToolsOpen((open) => !open)}
            >
              更多
            </button>
            <div
              id="table-tools-actions"
              className={`table-tools-actions ${toolsOpen ? 'is-open' : ''}`}
              onClick={() => setToolsOpen(false)}
            >
              <div className="table-tools-room-info">
                <span>房号 {view.roomId}</span>
                <span>{roundLabel}</span>
              </div>
              {!isMultiplayer && (
                <>
                  <button
                    className={`btn btn-xs ${me.autoBot ? 'btn-accent' : 'btn-ghost'}`}
                    onClick={() => onSend({ type: 'SET_AUTO_BOT', enabled: !me.autoBot })}
                  >
                    {me.autoBot ? '取消托管' : '🤖 托管'}
                  </button>
                  <button
                    className={`btn btn-xs ${view.debugOpenHands ? 'btn-jade' : 'btn-ghost'}`}
                    title="切换明牌视角（仅单机练习可用）"
                    aria-pressed={view.debugOpenHands}
                    onClick={() =>
                      onSend({ type: 'TOGGLE_DEBUG_OPEN_HANDS', enabled: !view.debugOpenHands })
                    }
                  >
                    <span aria-hidden="true">👁</span>
                    <span className="table-tool-label">明牌</span>
                  </button>
                </>
              )}
              <button
                className="btn btn-xs btn-ghost"
                onClick={() =>
                  onUpdateSettings({
                    voiceEnabled: !settings.voiceEnabled,
                    sfxEnabled: !settings.sfxEnabled,
                  })
                }
                title="开关声音"
                aria-pressed={settings.voiceEnabled}
              >
                <span aria-hidden="true">{settings.voiceEnabled ? '🔊' : '🔇'}</span>
                <span className="table-tool-label">声音</span>
              </button>
              <button className="btn btn-xs btn-ghost" onClick={onOpenRules}>
                规则
              </button>
              <button className="btn btn-xs btn-ghost" onClick={onOpenSettings}>
                外观
              </button>
              <button
                className="btn btn-xs btn-ghost"
                onClick={() => onSend({ type: 'PROPOSE_DISSOLVE' })}
              >
                解散
              </button>
              <button className="btn btn-xs btn-ghost" onClick={onLeave}>
                退出
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* 主牌桌区域：支持 3D 立体实景（Three.js WebGL）与 2.5D 清晰平面一键切换 */}
      {is3D ? (
        <div className="table-arena-3d">
          {!webglUnavailable && (
            <MahjongScene3D
              view={view}
              skin={settings.skin}
              tileStyle={settings.tileStyle}
              displayHand={displayHand}
              dealingHand={dealingHand}
              intro={intro}
              selectedIdx={selectedIdx}
              selectedTile={selectedTile}
              recommendedTile={recommendedTile}
              tingDiscardTiles={tingDiscardTiles}
              countdownSec={countdownSec}
              canInteract={!introActive && !isPaused && isMyTurn && !me.autoBot}
              onSelectIndex={handle3DSelect}
              onDiscardTile={handle3DDiscard}
              onWebglError={() => {
                if (force3D) setWebglUnavailable(true);
                else onUpdateSettings({ viewMode: '2d' });
              }}
            />
          )}

          {(introCeremonyText || baidaMoveNotice) && (
            <div className="intro-ceremony-pill serif" key={introCeremonyText ? intro.stage : 'baida-tail'}>
              {introCeremonyText ?? baidaMoveNotice}
            </div>
          )}

          {/* 3D 边缘透明玩家信息铭牌 */}
          <div className="hud-3d-top">{renderSeatPlate(topSeat, 'top')}</div>
          <div className="hud-3d-left">{renderSeatPlate(leftSeat, 'left')}</div>
          <div className="hud-3d-right">{renderSeatPlate(rightSeat, 'right')}</div>
          <div className="hud-3d-bottom-left">{renderSeatPlate(mySeat, 'bottom')}</div>

          <div className="hud-3d-bottom-right">
            {!introActive && !isPaused && countdownSec !== null && view.phase !== 'FINISHED' && (
              <span className={`cue-timer-pill ${countdownSec <= 3 ? 'urgent' : ''}`}>
                ⏱ {countdownSec}s
              </span>
            )}
            {introActive ? (
              <span className="cue-tag cue-active">
                {intro.stage === 'dice'
                  ? '庄家掷骰子…'
                  : '翻百搭并抓牌中…'}
              </span>
            ) : isPaused ? (
              <span className="cue-tag">⏸ 已暂停</span>
            ) : me.autoBot ? (
              <span className="cue-tag cue-bot">🤖 规则托管中</span>
            ) : isMyTurn ? (
              selectedIdx !== null && selectedTile !== null ? (
                <button
                  className="btn btn-gold btn-sm"
                  onClick={() => handle3DDiscard(selectedTile)}
                >
                  打出 {tileToZhName(selectedTile)}
                </button>
              ) : (
                <span className="cue-tag cue-active">
                  请出牌<span className="cue-hint-detail">（点击或上滑）</span>
                </span>
              )
            ) : (
              <span className="cue-tag">等待 {view.seats[view.turn].name}</span>
            )}
          </div>

          {bannerState && (
            <div className="action-stamp serif" key={bannerState.seq}>
              {bannerState.text}
            </div>
          )}

          {hintActive && localHint && (
            <div className="hint-banner">
              <span>💡 规则建议：{localHint.reason}</span>
              <button className="btn btn-xs btn-ghost" onClick={() => setHintActive(false)}>
                收起
              </button>
            </div>
          )}

          {!introActive && currentWaits.length > 0 && view.phase !== 'FINISHED' && (
            <div className="ting-bar ting-bar-3d">
              <span className="ting-badge">听牌</span>
              <div className="ting-tiles">
                {currentWaits.slice(0, 9).map((w) => (
                  <div className="ting-item" key={w.tile}>
                    <MahjongTile tile={w.tile} size="mini" isBaida={w.tile === view.baida} />
                    <span className="ting-meta">
                      余{remainingCounts[w.tile]} · {w.totalMultiplier}倍{w.isLezi ? '封顶' : ''}
                    </span>
                  </div>
                ))}
                {currentWaits.length > 9 && (
                  <span className="ting-more">+{currentWaits.length - 9}种</span>
                )}
              </div>
            </div>
          )}

          {showPromptBar && (
            <div className="action-prompt-bar action-prompt-bar-3d">
              {view.phase === 'ASKING' && view.askingPrompt && (
                <>
                  <div className="prompt-target">
                    <MahjongTile tile={view.askingPrompt.tile} size="mini" />
                    <span>
                      {view.askingPrompt.reason === 'rob_kong' ? '可抢杠' : '目标牌'}
                      {countdownSec !== null ? ` · ${countdownSec}s` : ''}
                    </span>
                  </div>
                  {view.askingPrompt.actions.includes('win') && (
                    <button
                      className="action-btn action-win serif"
                      onClick={() => onAction({ type: 'WIN' })}
                    >
                      抢杠胡
                    </button>
                  )}
                  {view.askingPrompt.actions.includes('ming_kong') && (
                    <button
                      className="action-btn action-kong serif"
                      onClick={() => onAction({ type: 'MING_KONG' })}
                    >
                      杠
                    </button>
                  )}
                  {view.askingPrompt.actions.includes('pong') && (
                    <button
                      className="action-btn action-pong serif"
                      onClick={() => onAction({ type: 'PONG' })}
                    >
                      碰
                    </button>
                  )}
                  <button
                    className="action-btn action-pass"
                    onClick={() => onAction({ type: 'PASS' })}
                  >
                    过
                  </button>
                </>
              )}

              {isMyTurn && view.selfPrompt && (
                <>
                  {view.selfPrompt.canWin && (
                    <button
                      className="action-btn action-win serif"
                      onClick={() => onAction({ type: 'WIN' })}
                    >
                      自摸胡
                    </button>
                  )}
                  {view.selfPrompt.kongOptions.length > 0 && (
                    <button
                      className="action-btn action-kong serif"
                      onClick={handleSelfKongClick}
                    >
                      {view.selfPrompt.kongOptions.length > 1
                        ? `杠 (${view.selfPrompt.kongOptions.length})`
                        : view.selfPrompt.kongOptions[0].kind === 'an_kong'
                          ? '暗杠'
                          : '补杠'}
                    </button>
                  )}
                  <button
                    className="action-btn action-pass"
                    onClick={() => onAction({ type: 'PASS' })}
                  >
                    过
                  </button>
                </>
              )}

              {kongPickerOpen && view.selfPrompt && view.selfPrompt.kongOptions.length > 1 && (
                <div className="kong-picker-popover">
                  <span>选择要杠的牌：</span>
                  {view.selfPrompt.kongOptions.map((opt) => (
                    <button
                      key={`${opt.kind}-${opt.tile}`}
                      className="kong-pick-btn"
                      onClick={() => {
                        setKongPickerOpen(false);
                        onAction(
                          opt.kind === 'an_kong'
                            ? { type: 'AN_KONG', tile: opt.tile }
                            : { type: 'BU_KONG', tile: opt.tile },
                        );
                      }}
                    >
                      <MahjongTile tile={opt.tile} size="mini" />
                      <span>{opt.kind === 'an_kong' ? '暗杠' : '补杠'}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="table-arena">
        {/* 对家（上） */}
        <div className="zone-top">
          {renderSeatPlate(topSeat, 'top')}
          {renderOpponentHand(topSeat, 'horizontal')}
          {renderMelds(view.seats[topSeat].melds, true)}
        </div>

        {/* 上家（左） */}
        <div className="zone-left">
          {renderSeatPlate(leftSeat, 'left')}
          {renderOpponentHand(leftSeat, 'vertical')}
          {renderMelds(view.seats[leftSeat].melds, true)}
        </div>

        {/* 中央牌河与罗盘 */}
        <div className="zone-center">
          {renderRiver(topSeat, 'river-top')}
          <div className="center-middle-row">
            {renderRiver(leftSeat, 'river-left')}

            <div className="compass-hub">
              <div className={`compass-dir dir-top ${view.turn === topSeat ? 'lit' : ''}`}>
                {seatWind(topSeat)}
              </div>
              <div className="compass-mid">
                <span className={`compass-dir dir-left ${view.turn === leftSeat ? 'lit' : ''}`}>
                  {seatWind(leftSeat)}
                </span>
                <div className="compass-core">
                  <span className="compass-wall">{liveDisplayWallCount}</span>
                  <span className="compass-sub">
                    {!introActive && countdownSec !== null ? `${countdownSec}s` : '余牌'}
                  </span>
                </div>
                <span className={`compass-dir dir-right ${view.turn === rightSeat ? 'lit' : ''}`}>
                  {seatWind(rightSeat)}
                </span>
              </div>
              <div className={`compass-dir dir-bottom ${view.turn === mySeat ? 'lit' : ''}`}>
                {seatWind(mySeat)}
              </div>
            </div>

            {renderRiver(rightSeat, 'river-right')}
          </div>
          {renderRiver(mySeat, 'river-bottom')}
        </div>

        {/* 下家（右） */}
        <div className="zone-right">
          {renderSeatPlate(rightSeat, 'right')}
          {renderOpponentHand(rightSeat, 'vertical')}
          {renderMelds(view.seats[rightSeat].melds, true)}
        </div>

        {/* 开局仪式横幅（2.5D 模式同步提示） */}
        {introCeremonyText && (
          <div className="intro-ceremony-pill serif" key={intro.stage}>
            {introCeremonyText}
          </div>
        )}

        {/* 动作大字印章动效 */}
        {bannerState && (
          <div className="action-stamp serif" key={bannerState.seq}>
            {bannerState.text}
          </div>
        )}

        {/* 本地规则 AI 出牌建议浮条 */}
        {hintActive && localHint && (
          <div className="hint-banner">
            <span>💡 规则建议：{localHint.reason}</span>
            <button className="btn btn-xs btn-ghost" onClick={() => setHintActive(false)}>
              收起
            </button>
          </div>
        )}

        {/* 实时听牌浮条 */}
        {!introActive && currentWaits.length > 0 && view.phase !== 'FINISHED' && (
          <div className="ting-bar">
            <span className="ting-badge">听牌</span>
            <div className="ting-tiles">
              {currentWaits.slice(0, 9).map((w) => (
                <div className="ting-item" key={w.tile}>
                  <MahjongTile tile={w.tile} size="mini" isBaida={w.tile === view.baida} />
                  <span className="ting-meta">
                    余{remainingCounts[w.tile]} · {w.totalMultiplier}倍{w.isLezi ? '封顶' : ''}
                  </span>
                </div>
              ))}
              {currentWaits.length > 9 && (
                <span className="ting-more">+{currentWaits.length - 9}种</span>
              )}
            </div>
          </div>
        )}

        {/* 碰 / 杠 / 胡 / 抢杠胡 操作浮窗 */}
        {showPromptBar && (
          <div className="action-prompt-bar">
            {view.phase === 'ASKING' && view.askingPrompt && (
              <>
                <div className="prompt-target">
                  <MahjongTile tile={view.askingPrompt.tile} size="mini" />
                  <span>
                    {view.askingPrompt.reason === 'rob_kong' ? '可抢杠' : '目标牌'}
                    {countdownSec !== null ? ` · ${countdownSec}s` : ''}
                  </span>
                </div>
                {view.askingPrompt.actions.includes('win') && (
                  <button
                    className="action-btn action-win serif"
                    onClick={() => onAction({ type: 'WIN' })}
                  >
                    抢杠胡
                  </button>
                )}
                {view.askingPrompt.actions.includes('ming_kong') && (
                  <button
                    className="action-btn action-kong serif"
                    onClick={() => onAction({ type: 'MING_KONG' })}
                  >
                    杠
                  </button>
                )}
                {view.askingPrompt.actions.includes('pong') && (
                  <button
                    className="action-btn action-pong serif"
                    onClick={() => onAction({ type: 'PONG' })}
                  >
                    碰
                  </button>
                )}
                <button
                  className="action-btn action-pass"
                  onClick={() => onAction({ type: 'PASS' })}
                >
                  过
                </button>
              </>
            )}

            {isMyTurn && view.selfPrompt && (
              <>
                {view.selfPrompt.canWin && (
                  <button
                    className="action-btn action-win serif"
                    onClick={() => onAction({ type: 'WIN' })}
                  >
                    自摸胡
                  </button>
                )}
                {view.selfPrompt.kongOptions.length > 0 && (
                  <button
                    className="action-btn action-kong serif"
                    onClick={handleSelfKongClick}
                  >
                    {view.selfPrompt.kongOptions.length > 1
                      ? `杠 (${view.selfPrompt.kongOptions.length})`
                      : view.selfPrompt.kongOptions[0].kind === 'an_kong'
                        ? '暗杠'
                        : '补杠'}
                  </button>
                )}
                <button
                  className="action-btn action-pass"
                  onClick={() => onAction({ type: 'PASS' })}
                >
                  过
                </button>
              </>
            )}

            {kongPickerOpen && view.selfPrompt && view.selfPrompt.kongOptions.length > 1 && (
              <div className="kong-picker-popover">
                <span>选择要杠的牌：</span>
                {view.selfPrompt.kongOptions.map((opt) => (
                  <button
                    key={`${opt.kind}-${opt.tile}`}
                    className="kong-pick-btn"
                    onClick={() => {
                      setKongPickerOpen(false);
                      onAction(
                        opt.kind === 'an_kong'
                          ? { type: 'AN_KONG', tile: opt.tile }
                          : { type: 'BU_KONG', tile: opt.tile },
                      );
                    }}
                  >
                    <MahjongTile tile={opt.tile} size="mini" />
                    <span>{opt.kind === 'an_kong' ? '暗杠' : '补杠'}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 底部本家区域：信息牌 + 副露 + 手牌 */}
      <footer className="zone-bottom">
        <div className="bottom-left-meta">
          {renderSeatPlate(mySeat, 'bottom')}
          {renderMelds(me.melds, false)}
        </div>

        <div className="my-hand-dock">
          {(intro.stage === 'done'
            ? displayHand
            : dealingHand.slice(0, introSeatCounts[mySeat])
          ).map((tile, idx) => {
            const isJustDrawn =
              !introActive &&
              isMyTurn &&
              me.lastDrawnTile !== null &&
              idx === displayHand.length - 1 &&
              displayHand.length % 3 === 2;
            const canTing = !introActive && discardTingMap.has(tile);
            return (
              <div className="hand-slot" key={`my-${idx}-${tile}`}>
                {canTing && isMyTurn && <span className="slot-ting-dot" title="打出此牌听牌" />}
                <MahjongTile
                  tile={tile}
                  size="hand"
                  isBaida={baidaRevealed && tile === view.baida}
                  selected={!introActive && selectedIdx === idx}
                  recommended={!introActive && recommendedTile === tile}
                  isJustDrawn={isJustDrawn}
                  disabled={introActive || isPaused || !isMyTurn || me.autoBot}
                  onClick={() => handleTileClick(idx)}
                  onDoubleClick={() => handleTileDoubleClick(idx)}
                />
              </div>
            );
          })}
        </div>

        <div className="bottom-turn-cue">
          {me.autoBot ? (
            <span className="cue-tag cue-bot">🤖 规则托管中</span>
          ) : isMyTurn ? (
            selectedIdx !== null ? (
              <button
                className="btn btn-gold btn-sm"
                onClick={() => {
                  if (selectedTile !== null) {
                    onAction({ type: 'DISCARD', tile: selectedTile });
                    setSelectedIdx(null);
                  }
                }}
              >
                打出 {selectedTile !== null ? tileToZhName(selectedTile) : ''}
              </button>
            ) : (
              <span className="cue-tag cue-active">请出牌</span>
            )
          ) : (
            <span className="cue-tag">
              等待 {view.seats[view.turn].name}
            </span>
          )}
        </div>
      </footer>
        </>
      )}

      {webglUnavailable && view.phase !== 'FINISHED' && (
        <div className="modal-backdrop">
          <div className="modal-card modal-sm" role="alertdialog" aria-labelledby="webgl-unavailable-title">
            <div className="modal-head">
              <h3 id="webgl-unavailable-title" className="serif">3D 牌桌无法启动</h3>
            </div>
            <div className="modal-body">当前设备的图形环境暂时无法打开 3D 牌桌。</div>
            <div className="modal-foot">
              <button type="button" className="btn btn-ghost" onClick={onLeave}>返回大厅</button>
              <button type="button" className="btn btn-gold" onClick={() => setWebglUnavailable(false)}>重试</button>
            </div>
          </div>
        </div>
      )}

      {/* 机器人五维性格参数详情弹窗（点击牌桌任意机器人铭牌查看） */}
      {inspectBotSeat !== null && view.seats[inspectBotSeat]?.botPersonality && (() => {
        const bot = view.seats[inspectBotSeat];
        const p = bot.botPersonality!;
        const voiceMeta = VOICE_PACK_META.find((v) => v.id === bot.voiceId);
        const rows: Array<{ label: string; value: number; hint: string }> = [
          { label: '大牌野心', value: p.stats.ambition, hint: '追清一色/字一色/勒子，早盘敢过水小屁胡' },
          { label: '碰杠激进', value: p.stats.aggression, hint: '主动碰杠推进碰碰胡、杠上开花与大吊车' },
          { label: '沉稳防守', value: p.stats.caution, hint: '防喂对手大牌与残局抢杠，偏爱宽听稳赢' },
          { label: '清门执念', value: p.stats.suitFocus, hint: '起手倾向清一色/字一色，绝少碰杂牌' },
          { label: '快攻效率', value: p.stats.tempo, hint: '极致向听推进与最大进张，快速截胡对手' },
        ];
        return (
          <div className="modal-backdrop" onClick={() => setInspectBotSeat(null)}>
            <div
              className="modal-card modal-sm bot-profile-modal"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="modal-head">
                <div className="bot-profile-head">
                  <span className={`personality-pill arch-${p.archetype}`}>
                    {ARCHETYPE_ICON[p.archetype]} {p.label}
                  </span>
                  <h3 className="serif">{bot.name}</h3>
                </div>
                <button className="btn btn-xs btn-ghost" onClick={() => setInspectBotSeat(null)}>
                  ✕
                </button>
              </div>
              <div className="modal-body bot-profile-body">
                <p className="bot-profile-desc">{p.description}</p>
                <div className="bot-profile-meta">
                  <span>配音：{voiceMeta ? `${voiceMeta.name}（${voiceMeta.tag}）` : '标准'}</span>
                  <span>总属性池：{BOT_PERSONALITY_BUDGET} 点</span>
                </div>
                <div className="bot-stat-list">
                  {rows.map((r) => (
                    <div className="bot-stat-row" key={r.label}>
                      <div className="bot-stat-label">
                        <strong>{r.label}</strong>
                        <span>{r.value}</span>
                      </div>
                      <div className="bot-stat-bar">
                        <div className={`bot-stat-fill arch-${p.archetype}`} style={{ width: `${r.value}%` }} />
                      </div>
                      <small className="bot-stat-hint">{r.hint}</small>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 多人真人模式：悬浮语音聊天控制条（自由麦 / 按住说话） */}
      {isMultiplayer && (
        <div className="table-voice-dock">
          <div className="voice-mode-pills compact">
            <button
              type="button"
              className={`voice-pill ${voiceChat.micMode === 'off' ? 'active' : ''}`}
              title="关闭麦克风"
              onClick={() => void voiceChat.setMicMode('off')}
            >
              🔇 闭麦
            </button>
            <button
              type="button"
              className={`voice-pill ${voiceChat.micMode === 'open' ? 'active open' : ''}`}
              title="开启自由麦（说话自动传输）"
              onClick={() => void voiceChat.setMicMode('open')}
            >
              🎙 自由麦
            </button>
            <button
              type="button"
              className={`voice-pill ${voiceChat.micMode === 'ptt' ? 'active ptt' : ''}`}
              title="切换到按住说话模式（电脑端可按住空格键）"
              onClick={() => void voiceChat.setMicMode('ptt')}
            >
              👆 按住说
            </button>
          </div>
          {voiceChat.micMode === 'ptt' && (
            <button
              type="button"
              className={`btn btn-xs ptt-hold-btn ${voiceChat.pttPressed ? 'talking' : ''}`}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture?.(e.pointerId);
                voiceChat.setPttPressed(true);
              }}
              onPointerUp={() => voiceChat.setPttPressed(false)}
              onPointerCancel={() => voiceChat.setPttPressed(false)}
            >
              {voiceChat.pttPressed ? '🟢 说话中…' : '🎤 按住说话'}
            </button>
          )}
        </div>
      )}

      {/* 多人真人模式暂停遮罩（暂停后任意真人均可点击继续） */}
      {view.pausedBy && view.phase !== 'FINISHED' && (
        <div className="modal-backdrop pause-backdrop">
          <div className="modal-card modal-sm pause-card">
            <div className="modal-head">
              <h3 className="serif">⏸ 对局已暂停</h3>
            </div>
            <div className="modal-body">
              <p>
                <strong>{view.pausedBy.name}</strong> 暂停了本局对局。倒计时已冻结，任意玩家点击下方按钮即可继续。
              </p>
            </div>
            <div className="modal-foot">
              <button
                className="btn btn-gold btn-lg"
                onClick={() => onSend({ type: 'SET_PAUSED', paused: false })}
              >
                ▶ 继续对局
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 解散投票弹窗 */}
      {view.voteDissolve && (
        <div className="modal-backdrop">
          <div className="modal-card modal-sm">
            <div className="modal-head">
              <h3 className="serif">解散牌局投票</h3>
            </div>
            <div className="modal-body">
              <p>
                <strong>{view.seats[view.voteDissolve.initiatorSeat].name}</strong> 申请提前结束本桌牌局
                （已同意 {view.voteDissolve.agreedSeats.length}/3）。
              </p>
            </div>
            <div className="modal-foot">
              {view.voteDissolve.agreedSeats.includes(mySeat) ? (
                <span className="muted-note">你已同意，等待其他牌友表态…</span>
              ) : (
                <>
                  <button
                    className="btn btn-ghost"
                    onClick={() => onSend({ type: 'VOTE_DISSOLVE', agree: false })}
                  >
                    拒绝继续打
                  </button>
                  <button
                    className="btn btn-accent"
                    onClick={() => onSend({ type: 'VOTE_DISSOLVE', agree: true })}
                  >
                    同意解散
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
