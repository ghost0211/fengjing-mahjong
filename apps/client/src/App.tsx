import React, { useState } from 'react';
import { GameTable } from './components/GameTable.js';
import { LobbyScreen } from './components/LobbyScreen.js';
import {
  RecordsModal,
  RulesModal,
  SettlementModal,
  SettingsModal,
  UpdateModal,
} from './components/Modals.js';
import { WaitingRoom } from './components/WaitingRoom.js';
import { useAppUpdater } from './hooks/useAppUpdater.js';
import { useGameClient } from './hooks/useGameClient.js';
import { isAndroidApkEnv } from './net/androidLan.js';
import { getIosClipboardHandler } from './net/iosApp.js';

export const App: React.FC = () => {
  const client = useGameClient();
  const updater = useAppUpdater({
    customManifestUrl: client.settings.updateManifestUrl,
    inGame: Boolean(client.gameView || client.roomState),
    onToast: client.showToast,
  });
  const [isAndroidApp] = useState(isAndroidApkEnv);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const roundLimit = typeof client.roomState?.roundLimit === 'number'
    ? client.roomState.roundLimit
    : undefined;

  const handleCopy = (text: string) => {
    // 1. 安卓 APK 优先走原生 ClipboardManager（无视异步手势过期与非 HTTPS 限制，100% 写入系统剪贴板）
    const androidBridge = (
      window as unknown as { FengjingAndroid?: { copyToClipboard?: (v: string) => boolean } }
    ).FengjingAndroid;
    if (androidBridge?.copyToClipboard) {
      try {
        if (androidBridge.copyToClipboard(text)) {
          client.showToast('已复制到剪贴板');
          return;
        }
      } catch {
        // fallback below
      }
    }

    const fallbackCopy = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '0';
        ta.style.top = '0';
        ta.style.width = '1px';
        ta.style.height = '1px';
        ta.style.opacity = '0.01';
        ta.style.pointerEvents = 'none';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, text.length);
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        client.showToast(ok ? '已复制到剪贴板' : '口令已生成，请长按文本框手动复制');
      } catch {
        client.showToast('口令已生成，请长按文本框手动复制');
      }
    };

    const iosClipboard = getIosClipboardHandler();
    if (iosClipboard) {
      void iosClipboard.postMessage(text).then((copied) => {
        if (copied) client.showToast('已复制到剪贴板');
        else fallbackCopy();
      }, fallbackCopy);
    } else if (navigator.clipboard?.writeText) {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          fallbackCopy();
        }
      }, 1000);
      navigator.clipboard
        .writeText(text)
        .then(() => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          client.showToast('已复制到剪贴板');
        })
        .catch(() => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fallbackCopy();
        });
    } else {
      fallbackCopy();
    }
  };

  return (
    <div className={isAndroidApp ? 'app-shell is-android-app' : 'app-shell'}>
      {client.gameView ? (
        <>
          <GameTable
            view={client.gameView}
            roundLimit={roundLimit}
            settings={client.settings}
            voiceChat={client.voiceChat}
            onUpdateSettings={client.updateSettings}
            onAction={client.sendAction}
            onSend={client.sendMessage}
            onLeave={client.leaveRoomAndReset}
            onOpenRules={() => setRulesOpen(true)}
            onOpenSettings={() => setSettingsOpen(true)}
          />
          {client.gameView.phase === 'FINISHED' && client.gameView.settlement && (
            <SettlementModal
              view={client.gameView}
              roundLimit={roundLimit}
              onNextRound={() => client.sendMessage({ type: 'NEXT_ROUND' })}
              onLeave={client.leaveRoomAndReset}
              onToast={client.showToast}
            />
          )}
        </>
      ) : client.roomState ? (
        <WaitingRoom
          room={client.roomState}
          lanHostInfo={client.lanHostInfo}
          p2pHostStatus={client.p2pHostStatus}
          shareUrl={client.activeShareUrl}
          voiceChat={client.voiceChat}
          onCreateManualP2pInvite={client.createManualP2pInvite}
          onAcceptManualP2pAnswer={client.acceptManualP2pAnswer}
          onSend={client.sendMessage}
          onLeave={client.leaveRoomAndReset}
          onCopy={handleCopy}
        />
      ) : (
        <LobbyScreen
          settings={client.settings}
          records={client.records}
          connStatus={client.connStatus}
          sessionMode={client.sessionMode}
          onUpdateSettings={client.updateSettings}
          discoveredHosts={client.discoveredHosts}
          serverLanInfo={client.serverLanInfo}
          roomsList={client.roomsList}
          onStartOffline={client.startOfflineSolo}
          onStartLanHost={client.startLanHostRoom}
          onStartP2pHost={client.startP2pHostRoom}
          onJoinP2pRoom={client.joinP2pRoom}
          onBeginManualP2pJoin={client.beginManualP2pJoin}
          onCancelConnect={client.leaveRoomAndReset}
          onJoinRemote={client.joinRemoteRoom}
          onConnectServer={client.connectToServerLobby}
          onCopy={handleCopy}
          onOpenRules={() => setRulesOpen(true)}
          onOpenRecords={() => setRecordsOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          updater={updater}
        />
      )}

      {rulesOpen && (
        <RulesModal
          scoreCap={client.gameView?.scoreCap ?? client.roomState?.scoreCap}
          onClose={() => setRulesOpen(false)}
        />
      )}
      {recordsOpen && (
        <RecordsModal
          records={client.records}
          onClear={client.wipeRecords}
          onClose={() => setRecordsOpen(false)}
        />
      )}
      {settingsOpen && (
        <SettingsModal
          settings={client.settings}
          updater={updater}
          onUpdate={client.updateSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {updater.modalOpen && <UpdateModal updater={updater} />}

      {client.toast && <div className="toast-pill">{client.toast}</div>}
    </div>
  );
};
