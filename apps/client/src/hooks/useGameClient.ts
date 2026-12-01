import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BotLevel,
  ClientMessage,
  GameAction,
  LocalRecordEntry,
  PlayerView,
  RoomStateView,
  RoomSummary,
  Seat,
  ServerMessage,
} from '@fengjing/protocol';
import {
  buildLanHostBridgeWsUrl,
  buildLanJoinUrl,
  isNativeLanHostSupported,
  isTauriDesktopEnv,
  pollDiscoveredLanHosts,
  startNativeLanDiscovery,
  startNativeLanHost,
  stopNativeLanDiscovery,
  stopNativeLanHost,
  triggerHaptic,
  type DiscoveredLanHost,
} from '../net/androidLan.js';
import { isIosApp } from '../net/iosApp.js';
import { LocalWorkerTransport } from '../net/localTransport.js';
import {
  P2pHostManager,
  WebRtcGuestTransport,
  createManualGuestAnswer,
  isWebRtcSupported,
  type P2pHostStatus,
} from '../net/p2pTransport.js';
import {
  WsGameTransport,
  httpBaseToWsUrl,
  type ConnectionStatus,
  type GameTransport,
} from '../net/wsClient.js';
import { audioEngine, resolveWinAnnouncement } from '../utils/audio.js';
import { VoiceChatEngine, type VoiceMicMode } from '../utils/voiceChat.js';
import {
  appendLocalRecord,
  clearLocalRecords,
  is3DOnlyClient,
  loadLocalRecords,
  loadSettings,
  saveSettings,
  type UserSettings,
} from '../utils/storage.js';

export type SessionMode = 'offline' | 'lan-host' | 'p2p-host' | 'p2p-guest' | 'remote';

export interface ActiveLanHostInfo {
  port: number;
  primaryIp: string;
  ips: string[];
  peerCount: number;
  bridgeConnected: boolean;
}

export interface ServerLanInfo {
  port: number;
  ips: string[];
}

export interface VoiceChatController {
  micMode: VoiceMicMode;
  pttPressed: boolean;
  localTalking: boolean;
  mutedSeats: Seat[];
  speakingSeats: Seat[];
  setMicMode: (mode: VoiceMicMode) => Promise<void>;
  setPttPressed: (pressed: boolean) => void;
  toggleMuteSeat: (seat: Seat) => void;
}

export function useGameClient() {
  const [settings, setSettingsState] = useState<UserSettings>(() => loadSettings());
  const [sessionMode, setSessionMode] = useState<SessionMode>('offline');
  const [connStatus, setConnStatus] = useState<ConnectionStatus>('disconnected');
  const [roomState, setRoomState] = useState<RoomStateView | null>(null);
  const [gameView, setGameView] = useState<PlayerView | null>(null);
  const [roomsList, setRoomsList] = useState<RoomSummary[]>([]);
  const [records, setRecords] = useState<LocalRecordEntry[]>(() => loadLocalRecords());
  const [discoveredHosts, setDiscoveredHosts] = useState<DiscoveredLanHost[]>([]);
  const [lanHostInfo, setLanHostInfo] = useState<ActiveLanHostInfo | null>(null);
  const [p2pHostStatus, setP2pHostStatus] = useState<P2pHostStatus | null>(null);
  const [serverLanInfo, setServerLanInfo] = useState<ServerLanInfo | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [voiceMicMode, setVoiceMicModeState] = useState<VoiceMicMode>('off');
  const [voicePttPressed, setVoicePttPressedState] = useState(false);
  const [localTalking, setLocalTalking] = useState(false);
  const [mutedVoiceSeats, setMutedVoiceSeats] = useState<Seat[]>([]);
  const [speakingSeats, setSpeakingSeats] = useState<Seat[]>([]);

  const transportRef = useRef<GameTransport | null>(null);
  const p2pHostRef = useRef<P2pHostManager | null>(null);
  const p2pStartedRoomRef = useRef<string | null>(null);
  const voiceEngineRef = useRef<VoiceChatEngine | null>(null);
  const speakingTimersRef = useRef<Map<Seat, ReturnType<typeof setTimeout>>>(new Map());
  const sessionRef = useRef<{ roomId: string; playerId: string; seat: Seat } | null>(null);
  const pendingSendRef = useRef<ClientMessage | null>(null);
  const lastEventSeqRef = useRef<number>(0);
  const lastRoundKeyRef = useRef<string>('');
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionModeRef = useRef<SessionMode>(sessionMode);
  sessionModeRef.current = sessionMode;
  const settingsRef = useRef<UserSettings>(settings);
  settingsRef.current = settings;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2800);
  }, []);

  const markSeatSpeaking = useCallback((seat: Seat, active: boolean) => {
    const timers = speakingTimersRef.current;
    const prev = timers.get(seat);
    if (prev) {
      clearTimeout(prev);
      timers.delete(seat);
    }
    if (!active) {
      setSpeakingSeats((list) => list.filter((s) => s !== seat));
      return;
    }
    setSpeakingSeats((list) => (list.includes(seat) ? list : [...list, seat]));
    const t = setTimeout(() => {
      timers.delete(seat);
      setSpeakingSeats((list) => list.filter((s) => s !== seat));
    }, 520);
    timers.set(seat, t);
  }, []);

  const ensureVoiceEngine = useCallback(() => {
    if (!voiceEngineRef.current) {
      voiceEngineRef.current = new VoiceChatEngine({
        onSendFrame: (seq, sampleRate, data) => {
          transportRef.current?.send({ type: 'VOICE_FRAME', seq, sampleRate, data });
        },
        onSendTalking: (talking) => {
          transportRef.current?.send({ type: 'VOICE_STATE', talking });
        },
        onLocalTalkingChange: (talking) => {
          setLocalTalking(talking);
        },
        onError: (msg) => {
          showToast(msg);
        },
      });
    }
    return voiceEngineRef.current;
  }, [showToast]);

  const setVoiceMicMode = useCallback(
    async (mode: VoiceMicMode) => {
      const engine = ensureVoiceEngine();
      const actual = await engine.setMode(mode);
      setVoiceMicModeState(actual);
      if (actual !== 'ptt') setVoicePttPressedState(false);
    },
    [ensureVoiceEngine],
  );

  const setVoicePttPressed = useCallback(
    (pressed: boolean) => {
      setVoicePttPressedState(pressed);
      ensureVoiceEngine().setPttPressed(pressed);
    },
    [ensureVoiceEngine],
  );

  const toggleMuteVoiceSeat = useCallback(
    (seat: Seat) => {
      const engine = ensureVoiceEngine();
      const nextMuted = !engine.isSeatMuted(seat);
      engine.setSeatMuted(seat, nextMuted);
      setMutedVoiceSeats(engine.getMutedSeats());
      if (nextMuted) markSeatSpeaking(seat, false);
    },
    [ensureVoiceEngine, markSeatSpeaking],
  );

  const updateSettings = useCallback((patch: Partial<UserSettings>) => {
    setSettingsState((prev) => {
      const next: UserSettings = {
        ...prev,
        ...patch,
        ...(is3DOnlyClient() ? { viewMode: '3d' as const } : {}),
      };
      saveSettings(next);
      return next;
    });
  }, []);

  // 同步音频配置、牌桌主题皮肤与麻将牌材质风格
  useEffect(() => {
    audioEngine.configure(settings.voiceEnabled, settings.sfxEnabled);
    document.documentElement.setAttribute('data-table-skin', settings.skin);
    document.documentElement.setAttribute('data-tile-style', settings.tileStyle);
  }, [settings.voiceEnabled, settings.sfxEnabled, settings.skin, settings.tileStyle]);

  // 播放事件对应的原创男女声语音与全套拟真麻将音效（按流水回放本帧全部未播放事件，避免出牌/杠牌被紧随摸牌覆盖丢音）
  const handleGameEventSound = useCallback((view: PlayerView) => {
    const roundKey = `${view.roomId}#${view.roundNumber}`;
    if (roundKey !== lastRoundKeyRef.current) {
      lastRoundKeyRef.current = roundKey;
      lastEventSeqRef.current = 0;
    }

    const rawEvents =
      view.recentEvents && view.recentEvents.length > 0
        ? view.recentEvents
        : view.lastEvent
          ? [view.lastEvent]
          : [];
    const unseen = rawEvents
      .filter((e) => e.seq > lastEventSeqRef.current)
      .sort((a, b) => a.seq - b.seq);
    if (unseen.length === 0) return;

    lastEventSeqRef.current = unseen[unseen.length - 1].seq;
    let hadMajorAction = false;
    let hadRoundStart = false;

    for (const ev of unseen) {
      const actor = view.seats[ev.seat];
      const voice = actor?.voiceId ?? actor?.gender ?? 'male';

      switch (ev.kind) {
        case 'round_start':
          hadMajorAction = true;
          hadRoundStart = true;
          audioEngine.playRoundStartSequence();
          break;
        case 'draw':
          // 开局首张庄家摸牌已由开局发牌仪式音效完整演绎，避免与掷骰子重叠
          if (hadRoundStart) break;
          if (hadMajorAction) {
            const isSelf = ev.seat === view.mySeat;
            setTimeout(() => {
              audioEngine.playDrawSlide(isSelf);
            }, 340);
          } else {
            audioEngine.playDrawSlide(ev.seat === view.mySeat);
          }
          break;
        case 'discard':
          hadMajorAction = true;
          audioEngine.playDiscardImpact(ev.seat === view.mySeat);
          if (ev.tile !== undefined) {
            audioEngine.playTileVoice(voice, ev.tile);
          }
          break;
        case 'pong':
          hadMajorAction = true;
          audioEngine.playMeldImpact('pong');
          audioEngine.playActionVoice(voice, 'peng');
          triggerHaptic(28);
          break;
        case 'ming_kong':
          hadMajorAction = true;
          audioEngine.playMeldImpact('kong');
          audioEngine.playActionVoice(voice, 'gang');
          triggerHaptic(34);
          break;
        case 'an_kong':
          hadMajorAction = true;
          audioEngine.playMeldImpact('kong');
          audioEngine.playActionVoice(voice, 'angang');
          triggerHaptic(34);
          break;
        case 'bu_kong':
          hadMajorAction = true;
          audioEngine.playMeldImpact('kong');
          audioEngine.playActionVoice(voice, 'bugang');
          triggerHaptic(34);
          break;
        case 'win': {
          hadMajorAction = true;
          const s = view.settlement;
          const isLezi = Boolean(s?.isLezi);
          audioEngine.playWinFanfare(isLezi);
          const { voiceKey } = resolveWinAnnouncement(s);
          audioEngine.playActionVoice(voice, voiceKey);
          triggerHaptic(55);
          break;
        }
        case 'rob_kong':
          hadMajorAction = true;
          audioEngine.playRobKongAlert();
          audioEngine.playActionVoice(voice, 'qianggang');
          triggerHaptic(65);
          break;
        case 'draw_game':
          hadMajorAction = true;
          audioEngine.playDrawGameSound();
          audioEngine.playActionVoice(voice, 'liuju');
          break;
        default:
          break;
      }
    }
  }, []);

  const handleServerMessage = useCallback(
    (msg: ServerMessage) => {
      switch (msg.type) {
        case 'ROOM_JOINED':
          sessionRef.current = {
            roomId: msg.roomId,
            playerId: msg.playerId,
            seat: msg.seat,
          };
          if (
            sessionModeRef.current === 'p2p-host' &&
            p2pHostRef.current &&
            p2pStartedRoomRef.current !== msg.roomId
          ) {
            p2pStartedRoomRef.current = msg.roomId;
            void p2pHostRef.current.start(msg.roomId, settingsRef.current.playerName);
          }
          break;
        case 'ROOM_STATE':
          setRoomState(msg.room);
          if (msg.room.status === 'WAITING') {
            setGameView(null);
            lastEventSeqRef.current = 0;
            lastRoundKeyRef.current = '';
          }
          break;
        case 'GAME_STATE':
          setGameView(msg.view);
          handleGameEventSound(msg.view);
          // 远端模式同样在本地缓存一份战绩，方便断网回顾
          if (msg.view.phase === 'FINISHED' && msg.view.settlement) {
            const s = msg.view.settlement;
            const mySeat = msg.view.mySeat;
            const entry: LocalRecordEntry = {
              id: `${msg.view.roomId}-${s.roundNumber}-${s.timestamp}`,
              roomId: msg.view.roomId,
              roundNumber: s.roundNumber,
              timestamp: s.timestamp,
              mode:
                sessionModeRef.current === 'offline'
                  ? 'offline'
                  : sessionModeRef.current === 'lan-host'
                    ? 'lan'
                    : 'online',
              isDraw: s.isDraw,
              winnerName: s.winnerSeat !== null ? msg.view.seats[s.winnerSeat].name : null,
              winnerSeat: s.winnerSeat,
              mySeat,
              myDelta: s.scoreDeltas[mySeat],
              myScore: s.totalScores[mySeat],
              totalMultiplier: s.totalMultiplier,
              isLezi: s.isLezi,
              fanLabels: s.fanItems.map((f) => f.label),
              players: msg.view.seats.map((seatInfo, idx) => ({
                seat: idx as Seat,
                name: seatInfo.name,
                isBot: seatInfo.isBot,
                delta: s.scoreDeltas[idx],
                score: s.totalScores[idx],
              })),
            };
            setRecords(appendLocalRecord(entry));
          }
          break;
        case 'ROOMS_LIST':
          setRoomsList(msg.rooms);
          break;
        case 'VOICE_FRAME': {
          const played = ensureVoiceEngine().playRemoteFrame(
            msg.fromSeat,
            msg.sampleRate,
            msg.data,
          );
          if (played) markSeatSpeaking(msg.fromSeat, true);
          break;
        }
        case 'VOICE_STATE':
          if (!ensureVoiceEngine().isSeatMuted(msg.fromSeat)) {
            markSeatSpeaking(msg.fromSeat, msg.talking);
          }
          break;
        case 'ROOM_LEFT':
          sessionRef.current = null;
          setRoomState(null);
          setGameView(null);
          lastEventSeqRef.current = 0;
          lastRoundKeyRef.current = '';
          if (msg.reason) showToast(msg.reason);
          break;
        case 'ACTION_ERROR':
          showToast(msg.message);
          break;
        default:
          break;
      }
    },
    [ensureVoiceEngine, handleGameEventSound, markSeatSpeaking, showToast],
  );

  const teardownTransport = useCallback(() => {
    if (voiceEngineRef.current) {
      void voiceEngineRef.current.setMode('off');
    }
    setVoiceMicModeState('off');
    setVoicePttPressedState(false);
    setLocalTalking(false);
    for (const t of speakingTimersRef.current.values()) clearTimeout(t);
    speakingTimersRef.current.clear();
    setSpeakingSeats([]);
    if (p2pHostRef.current) {
      p2pHostRef.current.dispose();
      p2pHostRef.current = null;
    }
    p2pStartedRoomRef.current = null;
    setP2pHostStatus(null);
    if (transportRef.current) {
      transportRef.current.dispose();
      transportRef.current = null;
    }
    sessionRef.current = null;
    pendingSendRef.current = null;
    setRoomState(null);
    setGameView(null);
    setRoomsList([]);
    setConnStatus('disconnected');
  }, []);

  const mountTransport = useCallback(
    (transport: GameTransport, mode: SessionMode, initialCmd?: ClientMessage) => {
      teardownTransport();
      transportRef.current = transport;
      sessionModeRef.current = mode;
      setSessionMode(mode);
      if (initialCmd) {
        pendingSendRef.current = initialCmd;
      }

      transport.onMessage(handleServerMessage);
      transport.onStatus((st) => {
        setConnStatus(st);
        if (st === 'connected') {
          if (pendingSendRef.current) {
            const cmd = pendingSendRef.current;
            pendingSendRef.current = null;
            transport.send(cmd);
          } else if (sessionRef.current) {
            // 断线重连后自动恢复原座位
            transport.send({
              type: 'RECONNECT',
              roomId: sessionRef.current.roomId,
              playerId: sessionRef.current.playerId,
            });
          }
        }
      });

      transport.connect();
    },
    [handleServerMessage, teardownTransport],
  );

  const sendMessage = useCallback((msg: ClientMessage) => {
    audioEngine.unlock();
    const t = transportRef.current;
    if (!t) return;
    t.send(msg);
  }, []);

  // 1. 纯离线单机秒开（1 真人 + 3 规则机器人）
  const startOfflineSolo = useCallback(
    (botLevel?: BotLevel, debugMode = false) => {
      audioEngine.unlock();
      stopNativeLanHost();
      setLanHostInfo(null);
      const s = settingsRef.current;
      const lvl = botLevel ?? s.botLevel;
      const transport = new LocalWorkerTransport({
        onRoomsChanged: (rooms) => setRoomsList(rooms),
      });
      mountTransport(transport, 'offline', {
        type: 'CREATE_ROOM',
        playerName: s.playerName,
        gender: s.gender,
        voiceId: s.voiceId,
        fillBots: true,
        autoStart: true,
        debugMode,
        botLevel: lvl,
      });
    },
    [mountTransport],
  );

  // 2. 启动本机局域网房主（Windows Tauri 桌面端内置 Rust HTTP/WS + UDP；安卓 APK 内置 Java HTTP/WS + UDP）
  const startLanHostRoom = useCallback(async () => {
    audioEngine.unlock();
    const s = settingsRef.current;

    if (isNativeLanHostSupported()) {
      const started = await startNativeLanHost(3002, s.playerName);
      if (!started.ok) {
        showToast(started.error || '无法启动本机局域网房主');
        return;
      }
      const bridgeUrl = buildLanHostBridgeWsUrl(started.port, started.hostToken);
      setLanHostInfo({
        port: started.port,
        primaryIp: started.primaryIp,
        ips: started.ips,
        peerCount: 0,
        bridgeConnected: false,
      });
      const transport = new LocalWorkerTransport(
        {
          onRoomsChanged: (rooms) => setRoomsList(rooms),
          onLanBridgeStatus: (st) => {
            setLanHostInfo((prev) =>
              prev
                ? { ...prev, bridgeConnected: st.connected, peerCount: st.peerCount }
                : prev,
            );
          },
        },
        bridgeUrl,
      );
      mountTransport(transport, 'lan-host', {
        type: 'CREATE_ROOM',
        playerName: s.playerName,
        gender: s.gender,
        voiceId: s.voiceId,
        fillBots: false,
        autoStart: false,
        botLevel: s.botLevel,
      });
      showToast(`局域网房主已开启：${started.primaryIp || '本机'}:${started.port}`);
      return;
    }

    const configuredServer = s.serverUrl.trim();
    if (isIosApp() && !configuredServer) {
      showToast('请先在设置中填写服务器地址，或使用互联网 P2P 建房');
      return;
    }
    const targetUrl = configuredServer || (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3002');
    const wsUrl = httpBaseToWsUrl(targetUrl);
    const transport = new WsGameTransport(wsUrl);
    mountTransport(transport, 'remote', {
      type: 'CREATE_ROOM',
      playerName: s.playerName,
      gender: s.gender,
      voiceId: s.voiceId,
      fillBots: false,
      autoStart: false,
      botLevel: s.botLevel,
    });
  }, [mountTransport, showToast]);

  // 2b. 启动互联网 P2P 纯客户端房主（免云服务器，房主本机运行权威逻辑，支持 6 位房号自动互联 + 微信离线口令直连）
  const startP2pHostRoom = useCallback(async () => {
    audioEngine.unlock();
    if (!isWebRtcSupported()) {
      showToast('当前环境不支持 WebRTC 互联网直连');
      return;
    }
    const s = settingsRef.current;

    // 在安卓/Windows 原生端顺带启动本地局域网保活桥，既可防安卓切微信被杀进程，也可同时接入同 Wi-Fi 亲友
    let bridgeUrl: string | undefined;
    if (isNativeLanHostSupported()) {
      const started = await startNativeLanHost(3002, s.playerName).catch(() => ({
        ok: false as const,
        port: 3002,
        primaryIp: '',
        ips: [] as string[],
        hostToken: '',
      }));
      if (started.ok) {
        bridgeUrl = buildLanHostBridgeWsUrl(started.port, started.hostToken);
        setLanHostInfo({
          port: started.port,
          primaryIp: started.primaryIp,
          ips: started.ips,
          peerCount: 0,
          bridgeConnected: false,
        });
      }
    }

    const transport = new LocalWorkerTransport(
      {
        onRoomsChanged: (rooms) => setRoomsList(rooms),
        onLanBridgeStatus: (st) => {
          setLanHostInfo((prev) =>
            prev ? { ...prev, bridgeConnected: st.connected, peerCount: st.peerCount } : prev,
          );
        },
      },
      bridgeUrl,
    );

    const mgr = new P2pHostManager(
      transport,
      {
        customBrokerUrl: s.p2pSignalingUrl,
        customIceConfig: s.p2pIceServers,
      },
      (st) => setP2pHostStatus(st),
    );

    mountTransport(transport, 'p2p-host', {
      type: 'CREATE_ROOM',
      playerName: s.playerName,
      gender: s.gender,
      voiceId: s.voiceId,
      fillBots: false,
      autoStart: false,
      botLevel: s.botLevel,
    });

    p2pHostRef.current = mgr;
    if (sessionRef.current?.roomId && p2pStartedRoomRef.current !== sessionRef.current.roomId) {
      p2pStartedRoomRef.current = sessionRef.current.roomId;
      void mgr.start(sessionRef.current.roomId, s.playerName);
    }
    showToast('互联网 P2P 房主已开启，正在连接信令节点…');
  }, [mountTransport, showToast]);

  // 2c. 通过 6 位房间号加入互联网 P2P 房主牌桌（免云服务器）
  const joinP2pRoom = useCallback(
    (roomId: string) => {
      audioEngine.unlock();
      const cleanCode = roomId.replace(/\D/g, '').slice(0, 6);
      if (cleanCode.length !== 6) {
        showToast('请输入完整的 6 位房间号');
        return;
      }
      if (!isWebRtcSupported()) {
        showToast('当前环境不支持 WebRTC 互联网直连');
        return;
      }
      stopNativeLanHost();
      setLanHostInfo(null);
      const s = settingsRef.current;
      const transport = new WebRtcGuestTransport(
        cleanCode,
        s.playerName,
        {
          customBrokerUrl: s.p2pSignalingUrl,
          customIceConfig: s.p2pIceServers,
        },
        showToast,
      );
      mountTransport(transport, 'p2p-guest', {
        type: 'JOIN_ROOM',
        roomId: cleanCode,
        playerName: s.playerName,
        gender: s.gender,
        voiceId: s.voiceId,
      });
      showToast(`正在 P2P 直连房间 ${cleanCode}…`);
    },
    [mountTransport, showToast],
  );

  // 2d. 房主生成/核验「真·零云微信离线口令」
  const createManualP2pInvite = useCallback(async (onStage?: (stage: string) => void) => {
    const mgr = p2pHostRef.current;
    if (!mgr) throw new Error('仅互联网 P2P 房主可生成离线口令');
    return mgr.createManualInvite(onStage);
  }, []);

  const acceptManualP2pAnswer = useCallback(
    async (inviteId: string, answerCode: string) => {
      const mgr = p2pHostRef.current;
      if (!mgr) throw new Error('房主连接未就绪');
      await mgr.acceptManualAnswer(inviteId, answerCode);
      showToast('已接受应答口令，正在建立 P2P 直连…');
    },
    [showToast],
  );

  // 2e. 牌友粘贴房主离线邀请口令，生成应答口令并等待房主放行入座
  const beginManualP2pJoin = useCallback(
    async (
      offerCode: string,
      onStage?: (stage: string) => void,
    ): Promise<{ roomId: string; answerCode: string }> => {
      audioEngine.unlock();
      stopNativeLanHost();
      setLanHostInfo(null);
      const s = settingsRef.current;
      const { roomId, answerCode, transport } = await createManualGuestAnswer(
        offerCode,
        {
          customBrokerUrl: s.p2pSignalingUrl,
          customIceConfig: s.p2pIceServers,
        },
        onStage,
      );
      mountTransport(transport, 'p2p-guest', {
        type: 'JOIN_ROOM',
        roomId,
        playerName: s.playerName,
        gender: s.gender,
        voiceId: s.voiceId,
      });
      return { roomId, answerCode };
    },
    [mountTransport],
  );

  // 3. 加入远端 / 局域网房间
  const joinRemoteRoom = useCallback(
    (httpBase: string, roomId: string) => {
      audioEngine.unlock();
      stopNativeLanHost();
      setLanHostInfo(null);
      const s = settingsRef.current;
      const wsUrl = httpBaseToWsUrl(httpBase);
      const transport = new WsGameTransport(wsUrl);
      const cleanCode = roomId.trim();
      mountTransport(
        transport,
        'remote',
        /^\d{6}$/.test(cleanCode)
          ? {
              type: 'JOIN_ROOM',
              roomId: cleanCode,
              playerName: s.playerName,
              gender: s.gender,
              voiceId: s.voiceId,
            }
          : undefined,
      );
    },
    [mountTransport],
  );

  // 4. 连接远端大厅浏览房间列表
  const connectToServerLobby = useCallback(
    (httpBase: string) => {
      stopNativeLanHost();
      setLanHostInfo(null);
      const wsUrl = httpBaseToWsUrl(httpBase);
      const transport = new WsGameTransport(wsUrl);
      mountTransport(transport, 'remote');
    },
    [mountTransport],
  );

  // 5. 返回大厅
  const leaveRoomAndReset = useCallback(() => {
    if (transportRef.current) {
      transportRef.current.send({ type: 'LEAVE_ROOM' });
    }
    if (sessionModeRef.current === 'lan-host' || sessionModeRef.current === 'p2p-host') {
      stopNativeLanHost();
      setLanHostInfo(null);
    }
    teardownTransport();
  }, [teardownTransport]);

  // 自动检测当前页面是否运行在 Node 房服下（供 Windows 桌面房主生成局域网二维码）+ 支持扫码 URL 直入
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isHttp = window.location.protocol === 'http:' || window.location.protocol === 'https:';
    const isVirtualNativeHost =
      isTauriDesktopEnv() ||
      window.location.hostname.endsWith('.local') ||
      window.location.hostname.endsWith('.localhost') ||
      window.location.hostname === 'tauri.localhost';

    if (isHttp && !isVirtualNativeHost) {
      fetch('/api/health')
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { ok?: boolean; port?: number; ips?: string[] } | null) => {
          if (data?.ok && data.port) {
            setServerLanInfo({ port: data.port, ips: Array.isArray(data.ips) ? data.ips : [] });
          }
        })
        .catch(() => {});

      const params = new URLSearchParams(window.location.search);
      const roomParam = params.get('room');
      if (roomParam && /^\d{6}$/.test(roomParam)) {
        joinRemoteRoom(window.location.origin, roomParam);
      }
    }
  }, [joinRemoteRoom]);

  // 安卓 APK 与 Windows Tauri 桌面端自动开启 UDP 局域网发现（在大厅展示附近可加入的安卓/Windows 房主）
  useEffect(() => {
    if (!isNativeLanHostSupported()) return;
    let alive = true;
    startNativeLanDiscovery();
    const refresh = () => {
      void pollDiscoveredLanHosts().then((list) => {
        if (alive) setDiscoveredHosts(list);
      });
    };
    refresh();
    const timer = setInterval(refresh, 1500);
    return () => {
      alive = false;
      clearInterval(timer);
      stopNativeLanDiscovery();
    };
  }, []);

  // 页面卸载清理
  useEffect(() => {
    return () => {
      voiceEngineRef.current?.dispose();
      voiceEngineRef.current = null;
      teardownTransport();
      stopNativeLanHost();
    };
  }, [teardownTransport]);

  const sendAction = useCallback(
    (action: GameAction) => {
      sendMessage({ type: 'GAME_ACTION', action });
    },
    [sendMessage],
  );

  // 计算当前房间的局域网扫码链接（同时兼容 Android 房主与 Windows Node 房主）
  const activeShareUrl = (() => {
    const code = roomState?.roomId;
    if (lanHostInfo && lanHostInfo.primaryIp) {
      return buildLanJoinUrl(lanHostInfo.primaryIp, lanHostInfo.port, code);
    }
    if (sessionMode === 'remote' && serverLanInfo && serverLanInfo.ips.length > 0) {
      return buildLanJoinUrl(serverLanInfo.ips[0], serverLanInfo.port, code);
    }
    return null;
  })();

  const wipeRecords = useCallback(() => {
    clearLocalRecords();
    setRecords([]);
    showToast('本地战绩已清空');
  }, [showToast]);

  const voiceChat: VoiceChatController = {
    micMode: voiceMicMode,
    pttPressed: voicePttPressed,
    localTalking,
    mutedSeats: mutedVoiceSeats,
    speakingSeats,
    setMicMode: setVoiceMicMode,
    setPttPressed: setVoicePttPressed,
    toggleMuteSeat: toggleMuteVoiceSeat,
  };

  return {
    settings,
    updateSettings,
    sessionMode,
    connStatus,
    roomState,
    gameView,
    roomsList,
    records,
    wipeRecords,
    discoveredHosts,
    lanHostInfo,
    p2pHostStatus,
    serverLanInfo,
    activeShareUrl,
    voiceChat,
    toast,
    showToast,
    startOfflineSolo,
    startLanHostRoom,
    startP2pHostRoom,
    joinP2pRoom,
    createManualP2pInvite,
    acceptManualP2pAnswer,
    beginManualP2pJoin,
    joinRemoteRoom,
    connectToServerLobby,
    leaveRoomAndReset,
    sendMessage,
    sendAction,
  };
}
