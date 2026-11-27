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
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(() => client.showToast('已复制到剪贴板'))
        .catch(() => client.showToast(text));
    } else {
      client.showToast(text);
    }
  };

  return (
    <div className="app-shell">
      {client.gameView ? (
        <>
          <GameTable
            view={client.gameView}
            settings={client.settings}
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
          shareUrl={client.activeShareUrl}
          onSend={client.sendMessage}
          onLeave={client.leaveRoomAndReset}
          onCopy={handleCopy}
        />
      ) : (
        <LobbyScreen
          settings={client.settings}
          records={client.records}
          onUpdateSettings={client.updateSettings}
          discoveredHosts={client.discoveredHosts}
          serverLanInfo={client.serverLanInfo}
          roomsList={client.roomsList}
          onStartOffline={client.startOfflineSolo}
          onStartLanHost={client.startLanHostRoom}
          onJoinRemote={client.joinRemoteRoom}
          onConnectServer={client.connectToServerLobby}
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
