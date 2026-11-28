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

export const App: React.FC = () => {
  const client = useGameClient();
  const updater = useAppUpdater({
    customManifestUrl: client.settings.updateManifestUrl,
    inGame: Boolean(client.gameView || client.roomState),
    onToast: client.showToast,
  });
  const [rulesOpen, setRulesOpen] = useState(false);
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const handleCopy = (text: string) => {
    const fallbackCopy = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, text.length);
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        client.showToast(ok ? '已复制到剪贴板' : '复制失败，请长按文本框手动复制');
      } catch {
        client.showToast('复制失败，请长按文本框手动复制');
      }
    };

    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(() => client.showToast('已复制到剪贴板'))
        .catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
  };

  return (
    <div className="app-shell">
      {client.gameView ? (
        <>
          <GameTable
            view={client.gameView}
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
              onNextRound={() => client.sendMessage({ type: 'NEXT_ROUND' })}
              onLeave={client.leaveRoomAndReset}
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

      {rulesOpen && <RulesModal onClose={() => setRulesOpen(false)} />}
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
