import {
  isVoiceId,
  voiceIdToGender,
  type BotLevel,
  type Gender,
  type LocalRecordEntry,
  type VoiceId,
} from '@fengjing/protocol';
import { isAndroidApkEnv } from '../net/androidLan.js';
import { isIosApp } from '../net/iosApp.js';

export type TableSkin = 'jade' | 'cinnabar' | 'night-blue';
export type TileStyle = 'jade-ivory' | 'obsidian-gold' | 'celadon-porcelain';
export type TableViewMode = '3d' | '2d';

export interface UserSettings {
  playerName: string;
  gender: Gender;
  voiceId: VoiceId;
  skin: TableSkin;
  tileStyle: TileStyle;
  viewMode: TableViewMode;
  botLevel: BotLevel;
  voiceEnabled: boolean;
  sfxEnabled: boolean;
  showHintHelper: boolean;
  serverUrl: string;
  updateManifestUrl: string;
  p2pSignalingUrl: string;
  p2pIceServers: string;
}

const SETTINGS_KEY = 'fengjing_mahjong_settings_v2';
const RECORDS_KEY = 'fengjing_mahjong_records_v2';

export const DEFAULT_SETTINGS: UserSettings = {
  playerName: '枫泾牌友',
  gender: 'male',
  voiceId: 'male',
  skin: 'jade',
  tileStyle: 'jade-ivory',
  viewMode: '3d',
  botLevel: 'master',
  voiceEnabled: true,
  sfxEnabled: true,
  showHintHelper: true,
  serverUrl: '',
  updateManifestUrl: '',
  p2pSignalingUrl: '',
  p2pIceServers: '',
};

const VALID_TILE_STYLES: readonly TileStyle[] = [
  'jade-ivory',
  'obsidian-gold',
  'celadon-porcelain',
];

export function is3DOnlyClient(): boolean {
  return isIosApp() || isAndroidApkEnv();
}

export function loadSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    const voiceId: VoiceId = isVoiceId(parsed.voiceId)
      ? parsed.voiceId
      : parsed.gender === 'female'
        ? 'female'
        : 'male';
    const tileStyle: TileStyle =
      typeof parsed.tileStyle === 'string' &&
      (VALID_TILE_STYLES as readonly string[]).includes(parsed.tileStyle)
        ? (parsed.tileStyle as TileStyle)
        : DEFAULT_SETTINGS.tileStyle;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      viewMode: is3DOnlyClient() ? '3d' : parsed.viewMode === '2d' ? '2d' : '3d',
      voiceId,
      gender: voiceIdToGender(voiceId),
      tileStyle,
      playerName:
        (parsed.playerName || DEFAULT_SETTINGS.playerName).trim().slice(0, 14) || '枫泾牌友',
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: UserSettings): void {
  try {
    const normalized = is3DOnlyClient() ? { ...settings, viewMode: '3d' as const } : settings;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalized));
  } catch {
    // ignore storage quota errors
  }
}

export function loadLocalRecords(): LocalRecordEntry[] {
  try {
    const raw = localStorage.getItem(RECORDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LocalRecordEntry[]) : [];
  } catch {
    return [];
  }
}

export function appendLocalRecord(entry: LocalRecordEntry): LocalRecordEntry[] {
  const list = loadLocalRecords();
  const next = [entry, ...list.filter((r) => r.id !== entry.id)].slice(0, 50);
  try {
    localStorage.setItem(RECORDS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function clearLocalRecords(): void {
  try {
    localStorage.removeItem(RECORDS_KEY);
  } catch {
    // ignore
  }
}
