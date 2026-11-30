import { useCallback, useEffect, useRef, useState } from 'react';
import { isIosApp } from '../net/iosApp.js';
import {
  APP_BUILD_VERSION,
  applyHotUpdateReload,
  checkForAppUpdate,
  clearHotUpdateBundle,
  getAppVersionInfo,
  getSkippedUpdateVersion,
  openExternalDownload,
  pollHotUpdateProgress,
  setSkippedUpdateVersion,
  startHotUpdateDownload,
  type AppVersionInfo,
  type HotUpdateProgress,
  type UpdateCheckResult,
} from '../net/updater.js';

export interface AppUpdaterState {
  versionInfo: AppVersionInfo;
  checking: boolean;
  result: UpdateCheckResult | null;
  progress: HotUpdateProgress;
  modalOpen: boolean;
  hasAvailableUpdate: boolean;
  openModal: () => void;
  closeModal: () => void;
  skipCurrentUpdate: () => void;
  checkNow: (opts?: { silent?: boolean }) => Promise<void>;
  startHotUpdate: () => Promise<void>;
  applyReload: () => void;
  rollbackHotUpdate: () => void;
  openDownloadUrl: (url: string) => void;
}

const INITIAL_PROGRESS: HotUpdateProgress = {
  state: 'idle',
  progress: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  version: '',
  error: '',
};

export function useAppUpdater(options: {
  customManifestUrl?: string;
  inGame: boolean;
  onToast: (msg: string) => void;
}): AppUpdaterState {
  const { customManifestUrl, inGame, onToast } = options;
  const supportsUpdateCheck = !isIosApp();

  const [versionInfo, setVersionInfo] = useState<AppVersionInfo>({
    platform: supportsUpdateCheck ? 'web' : 'ios',
    nativeVersion: APP_BUILD_VERSION,
    bundleVersion: APP_BUILD_VERSION,
    hotActive: false,
    supportsHotUpdate: false,
  });
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [progress, setProgress] = useState<HotUpdateProgress>(INITIAL_PROGRESS);
  const [modalOpen, setModalOpen] = useState(false);

  const inGameRef = useRef(inGame);
  inGameRef.current = inGame;
  const customUrlRef = useRef(customManifestUrl);
  customUrlRef.current = customManifestUrl;
  const autoCheckedRef = useRef(false);
  const lastCheckAtRef = useRef(0);
  const modalOpenRef = useRef(modalOpen);
  modalOpenRef.current = modalOpen;

  // 初始化读取本机版本信息
  useEffect(() => {
    void getAppVersionInfo().then((info) => setVersionInfo(info));
  }, []);

  const checkNow = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!supportsUpdateCheck) return;
      const silent = Boolean(opts?.silent);
      lastCheckAtRef.current = Date.now();
      setChecking(true);
      try {
        const res = await checkForAppUpdate({
          customManifestUrl: customUrlRef.current,
        });
        setVersionInfo(res.current);
        setResult(res);

        if (res.status === 'hot-available' || res.status === 'native-available') {
          const remoteVer = res.manifest?.version ?? '';
          const skipped = getSkippedUpdateVersion();
          if (!silent || (!inGameRef.current && remoteVer && remoteVer !== skipped)) {
            setModalOpen(true);
          }
        } else if (!silent) {
          if (res.status === 'up-to-date') {
            onToast(`当前已是最新版本 v${res.current.bundleVersion}`);
          } else {
            onToast(res.error || '检查更新失败，请检查网络连接');
          }
        }
      } finally {
        setChecking(false);
      }
    },
    [onToast, supportsUpdateCheck],
  );

  // 刚打开游戏时自动后台检查更新，以及从后台切回大厅超过 15 分钟时重新静默检测
  useEffect(() => {
    if (supportsUpdateCheck && !autoCheckedRef.current) {
      autoCheckedRef.current = true;
      const t = setTimeout(() => {
        if (!inGameRef.current) {
          void checkNow({ silent: true });
        }
      }, 1800);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [checkNow, supportsUpdateCheck]);

  useEffect(() => {
    if (!supportsUpdateCheck) return undefined;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (inGameRef.current || modalOpenRef.current) return;
      if (Date.now() - lastCheckAtRef.current < 15 * 60 * 1000) return;
      void checkNow({ silent: true });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [checkNow, supportsUpdateCheck]);

  // 热更新下载/校验/解压进度轮询
  useEffect(() => {
    const active =
      progress.state === 'downloading' ||
      progress.state === 'verifying' ||
      progress.state === 'extracting';
    if (!active) return;

    const timer = setInterval(() => {
      void pollHotUpdateProgress().then((next) => {
        setProgress(next);
        if (next.state === 'ready') {
          onToast(`热更新 v${next.version} 已就绪，点击即可生效！`);
        } else if (next.state === 'error' && next.error) {
          onToast(`热更新失败：${next.error}`);
        }
      });
    }, 240);

    return () => clearInterval(timer);
  }, [progress.state, onToast]);

  const startHotUpdate = useCallback(async () => {
    const manifest = result?.manifest;
    if (!manifest?.bundleUrl) return;
    const started = await startHotUpdateDownload(manifest);
    if (!started) {
      onToast('无法启动热更新任务，请稍后重试');
      return;
    }
    setProgress({
      state: 'downloading',
      progress: 1,
      downloadedBytes: 0,
      totalBytes: manifest.bundleSize ?? 0,
      version: manifest.version,
      error: '',
    });
  }, [result, onToast]);

  const skipCurrentUpdate = useCallback(() => {
    if (result?.manifest?.version) {
      setSkippedUpdateVersion(result.manifest.version);
    }
    setModalOpen(false);
  }, [result]);

  const applyReload = useCallback(() => {
    setSkippedUpdateVersion('');
    applyHotUpdateReload();
  }, []);

  const rollbackHotUpdate = useCallback(() => {
    setSkippedUpdateVersion('');
    clearHotUpdateBundle();
  }, []);

  const hasAvailableUpdate =
    result?.status === 'hot-available' || result?.status === 'native-available';

  return {
    versionInfo,
    checking,
    result,
    progress,
    modalOpen,
    hasAvailableUpdate,
    openModal: () => setModalOpen(true),
    closeModal: () => setModalOpen(false),
    skipCurrentUpdate,
    checkNow,
    startHotUpdate,
    applyReload,
    rollbackHotUpdate,
    openDownloadUrl: openExternalDownload,
  };
}
