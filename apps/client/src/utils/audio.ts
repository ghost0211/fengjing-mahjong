import {
  isVoiceId,
  tileToSoundFile,
  type Gender,
  type RoundSettlement,
  type Tile,
  type VoiceId,
} from '@fengjing/protocol';

export type ActionVoiceKey =
  | 'peng'
  | 'gang'
  | 'angang'
  | 'bugang'
  | 'hu'
  | 'zimo'
  | 'qianggang'
  | 'tianhu'
  | 'dihu'
  | 'lezi'
  | 'liuju'
  | 'pengpenghu'
  | 'qingyise'
  | 'dadiaoche'
  | 'quanfengxiang'
  | 'gangkai'
  | 'sanbaida'
  | 'wubaida'
  | 'qingyise_pengpenghu'
  | 'qingyise_dadiaoche'
  | 'qingyise_gangkai'
  | 'qingyise_sanbaida'
  | 'pengpenghu_gangkai'
  | 'dadiaoche_gangkai'
  | 'quanfengxiang_gangkai'
  | 'sanbaida_gangkai'
  | 'qingyise_pengpenghu_gangkai'
  | 'qingyise_dadiaoche_gangkai'
  | 'wubaida_qingyise'
  | 'wubaida_dadiaoche'
  | 'wubaida_pengpenghu';

/**
 * 根据本局胡牌结算命中的番型组合，统一决定最贴切、最有气势的胡牌语音与桌面大字印章文案。
 */
export function resolveWinAnnouncement(
  settlement: RoundSettlement | null | undefined,
): { voiceKey: ActionVoiceKey; bannerText: string } {
  const keys = new Set(settlement?.fanItems.map((f) => f.key) ?? []);

  if (settlement?.isRobbingKong || keys.has('RobbingKong')) {
    return { voiceKey: 'qianggang', bannerText: '抢杠胡！' };
  }
  if (keys.has('TianHu')) {
    return { voiceKey: 'tianhu', bannerText: '天胡！' };
  }
  if (keys.has('DiHu')) {
    return { voiceKey: 'dihu', bannerText: '地胡！' };
  }

  const hasKong = keys.has('KongBloom');
  const hasNoBaida = keys.has('NoBaida');
  const hasQing = keys.has('QingYiSe');
  const hasDanDiao = keys.has('DanDiao');
  const hasPengPeng = keys.has('PengPengHu');
  const hasThreeBaidas = keys.has('ThreeBaidas');

  if (keys.has('ZiYiSe')) {
    return hasKong
      ? { voiceKey: 'quanfengxiang_gangkai', bannerText: '全风向杠开！' }
      : { voiceKey: 'quanfengxiang', bannerText: '全风向！' };
  }

  if (hasQing) {
    if (hasDanDiao && hasKong) {
      return { voiceKey: 'qingyise_dadiaoche_gangkai', bannerText: '清一色大吊车杠开！' };
    }
    if (hasDanDiao) {
      return { voiceKey: 'qingyise_dadiaoche', bannerText: '清一色大吊车！' };
    }
    if (hasPengPeng && hasKong) {
      return { voiceKey: 'qingyise_pengpenghu_gangkai', bannerText: '清一色碰碰胡杠开！' };
    }
    if (hasPengPeng) {
      return { voiceKey: 'qingyise_pengpenghu', bannerText: '清一色碰碰胡！' };
    }
    if (hasThreeBaidas) {
      return { voiceKey: 'qingyise_sanbaida', bannerText: '清一色三百搭！' };
    }
    if (hasKong) {
      return { voiceKey: 'qingyise_gangkai', bannerText: '清一色杠开！' };
    }
    if (hasNoBaida) {
      return { voiceKey: 'wubaida_qingyise', bannerText: '无百搭清一色！' };
    }
    return { voiceKey: 'qingyise', bannerText: '清一色！' };
  }

  // 注意：大吊车必然同时带有碰碰胡，需优先于碰碰胡匹配
  if (hasDanDiao) {
    if (hasKong) {
      return { voiceKey: 'dadiaoche_gangkai', bannerText: '大吊车杠开！' };
    }
    if (hasNoBaida) {
      return { voiceKey: 'wubaida_dadiaoche', bannerText: '无百搭大吊车！' };
    }
    return { voiceKey: 'dadiaoche', bannerText: '大吊车！' };
  }

  if (hasThreeBaidas) {
    return hasKong
      ? { voiceKey: 'sanbaida_gangkai', bannerText: '三百搭杠开！' }
      : { voiceKey: 'sanbaida', bannerText: '三百搭！' };
  }

  if (hasPengPeng) {
    if (hasKong) {
      return { voiceKey: 'pengpenghu_gangkai', bannerText: '碰碰胡杠开！' };
    }
    if (hasNoBaida) {
      return { voiceKey: 'wubaida_pengpenghu', bannerText: '无百搭碰碰胡！' };
    }
    return { voiceKey: 'pengpenghu', bannerText: '碰碰胡！' };
  }

  if (hasKong) {
    return { voiceKey: 'gangkai', bannerText: '杠上开花！' };
  }

  if (hasNoBaida) {
    return { voiceKey: 'wubaida', bannerText: '无百搭自摸！' };
  }

  return { voiceKey: 'zimo', bannerText: '自摸！' };
}

export type SfxKey =
  | 'shuffle'
  | 'dice_roll'
  | 'baida_reveal'
  | 'draw'
  | 'select'
  | 'discard_1'
  | 'discard_2'
  | 'discard_3'
  | 'table_land_1'
  | 'table_land_2'
  | 'table_land_3'
  | 'tile_touch_1'
  | 'tile_touch_2'
  | 'tile_touch_3'
  | 'pong'
  | 'kong'
  | 'ting'
  | 'countdown'
  | 'rob_kong'
  | 'win'
  | 'lezi'
  | 'draw_game';

type AudioContextCtor = typeof AudioContext;

/**
 * 枫泾麻将全套原创音频引擎（Web Audio API 硬混音主引擎 + HTMLAudio 兜底）：
 * - 90 条原创神经网络男女声 MP3 语音（34 张牌 + 碰/杠/暗杠/补杠/自摸/抢杠胡/天胡/地胡/勒子/流局）
 * - 15 组物理建模麻将拟真桌面音效 MP3（洗牌/翻百搭/摸牌/选牌/3组随机拍牌/碰/杠/听牌/倒计时/抢杠/胡牌/勒子/流局）
 * - 使用单一 AudioContext + 内存 AudioBuffer 缓存播放，彻底规避 Android WebView 多 <audio> 实例池上限导致的偶发丢音问题，
 *   多路并发（拍牌声 + 报牌人声 + 摸牌声）<5ms 零丢音叠加。
 */
class MahjongAudioEngine {
  private voiceEnabled = true;
  private sfxEnabled = true;
  private preloaded = false;
  private discardCycle = 0;
  private tableLandCycle = 0;
  private tileTouchCycle = 0;

  private ctx: AudioContext | null = null;
  private bufferCache = new Map<string, AudioBuffer>();
  private loadingMap = new Map<string, Promise<AudioBuffer | null>>();
  private fallbackPool = new Map<string, HTMLAudioElement>();
  private roundStartTimers: Array<ReturnType<typeof setTimeout>> = [];

  configure(voiceEnabled: boolean, sfxEnabled: boolean): void {
    this.voiceEnabled = voiceEnabled;
    this.sfxEnabled = sfxEnabled;
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor: AudioContextCtor | undefined =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlock(): void {
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    if (this.preloaded) return;
    this.preloaded = true;
    // 后台预解码高频桌面音效，确保点牌/拍牌/摸牌首次即零延迟响起
    const hotSfx: SfxKey[] = [
      'select',
      'draw',
      'discard_1',
      'discard_2',
      'discard_3',
      'table_land_1',
      'table_land_2',
      'table_land_3',
      'tile_touch_1',
      'tile_touch_2',
      'tile_touch_3',
      'pong',
      'kong',
      'ting',
      'shuffle',
      'dice_roll',
      'baida_reveal',
    ];
    for (const k of hotSfx) {
      void this.loadBuffer(`./sound/sfx/${k}.mp3`);
    }
  }

  private async loadBuffer(path: string): Promise<AudioBuffer | null> {
    const cached = this.bufferCache.get(path);
    if (cached) return cached;

    const inflight = this.loadingMap.get(path);
    if (inflight) return inflight;

    const ctx = this.ensureContext();
    if (!ctx || typeof fetch === 'undefined') return null;

    const task = (async () => {
      try {
        const res = await fetch(path);
        if (!res.ok) return null;
        const arr = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arr.slice(0));
        this.bufferCache.set(path, decoded);
        return decoded;
      } catch {
        return null;
      } finally {
        this.loadingMap.delete(path);
      }
    })();

    this.loadingMap.set(path, task);
    return task;
  }

  private playBufferNow(ctx: AudioContext, buf: AudioBuffer, volume: number): void {
    try {
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = ctx.createGain();
      gain.gain.value = Math.max(0, Math.min(1, volume));
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(0);
    } catch {
      // ignore playback race
    }
  }

  private playFallbackHtmlAudio(path: string, volume: number): void {
    if (typeof Audio === 'undefined') return;
    try {
      let el = this.fallbackPool.get(path);
      if (!el) {
        el = new Audio(path);
        this.fallbackPool.set(path, el);
      }
      el.volume = Math.max(0, Math.min(1, volume));
      el.currentTime = 0;
      el.play().catch(() => {});
    } catch {
      // ignore autoplay blocks
    }
  }

  private playClip(path: string, volume: number): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      this.playFallbackHtmlAudio(path, volume);
      return;
    }

    const cached = this.bufferCache.get(path);
    if (cached) {
      this.playBufferNow(ctx, cached, volume);
      return;
    }

    void this.loadBuffer(path).then((buf) => {
      if (buf && this.ctx) {
        this.playBufferNow(this.ctx, buf, volume);
      } else {
        this.playFallbackHtmlAudio(path, volume);
      }
    });
  }

  private resolveVoiceDir(voiceOrGender: VoiceId | Gender): VoiceId {
    if (isVoiceId(voiceOrGender)) return voiceOrGender;
    return voiceOrGender === 'female' ? 'female' : 'male';
  }

  playTileVoice(voiceOrGender: VoiceId | Gender, tile: Tile): void {
    if (!this.voiceEnabled) return;
    const file = tileToSoundFile(tile);
    if (!file) return;
    const dir = this.resolveVoiceDir(voiceOrGender);
    this.playClip(`./sound/${dir}/${file}`, 0.96);
  }

  playActionVoice(voiceOrGender: VoiceId | Gender, key: ActionVoiceKey): void {
    if (!this.voiceEnabled) return;
    const dir = this.resolveVoiceDir(voiceOrGender);
    this.playClip(`./sound/${dir}/${key}.mp3`, 0.98);
  }

  playSfx(key: SfxKey, volume = 0.85): void {
    if (!this.sfxEnabled) return;
    this.playClip(`./sound/sfx/${key}.mp3`, volume);
  }

  playTileClack(): void {
    const keys: readonly SfxKey[] = ['discard_1', 'discard_2', 'discard_3'];
    const idx = (this.discardCycle + Math.floor(Math.random() * 2)) % keys.length;
    this.discardCycle = (this.discardCycle + 1) % keys.length;
    this.playSfx(keys[idx], 0.55);
  }

  /** 出牌时牌与绒面实木牌桌接触的沉实落桌声（可配合 3D 抛牌落地延迟触发） */
  playTableContact(isSelf = true): void {
    const keys: readonly SfxKey[] = ['table_land_1', 'table_land_2', 'table_land_3'];
    const idx = (this.tableLandCycle + Math.floor(Math.random() * 2)) % keys.length;
    this.tableLandCycle = (this.tableLandCycle + 1) % keys.length;
    this.playSfx(keys[idx], isSelf ? 0.96 : 0.84);
  }

  /** 摸牌/理牌时牌与牌之间清脆碰撞的密胺碰击声 */
  playTileContact(volume = 0.86): void {
    const keys: readonly SfxKey[] = ['tile_touch_1', 'tile_touch_2', 'tile_touch_3'];
    const idx = (this.tileTouchCycle + Math.floor(Math.random() * 2)) % keys.length;
    this.tileTouchCycle = (this.tileTouchCycle + 1) % keys.length;
    this.playSfx(keys[idx], volume);
  }

  /** 完整出牌物理声效：0ms 轻脱手 -> 150ms 牌触碰绒面桌面沉实落桌声 */
  playDiscardImpact(isSelf = true): void {
    if (!this.sfxEnabled) return;
    this.playSfx('select', isSelf ? 0.28 : 0.18);
    setTimeout(() => {
      this.playTableContact(isSelf);
    }, 150);
  }

  playSelectTick(): void {
    this.playSfx('select', 0.65);
  }

  playDrawSlide(isSelf: boolean): void {
    // 摸牌主听感：牌离开牌墙并轻磕入手牌时的真实牌碰牌脆响
    this.playTileContact(isSelf ? 0.88 : 0.58);
  }

  playDiceRoll(): void {
    this.playSfx('dice_roll', 0.88);
  }

  cancelRoundStartSequence(): void {
    for (const t of this.roundStartTimers) clearTimeout(t);
    this.roundStartTimers = [];
  }

  playRoundStartSequence(): void {
    this.cancelRoundStartSequence();
    if (!this.sfxEnabled) return;
    // 开局完整仪式配音：0ms 掷骰落盘 -> 1150ms 翻开百搭玉磬音并同步启动 13 批抓牌脆响 -> 4140ms 理牌轻磕声
    this.playSfx('dice_roll', 0.88);
    this.roundStartTimers.push(
      setTimeout(() => {
        this.playSfx('baida_reveal', 0.84);
      }, 1150),
    );
    const dealTimes: number[] = [];
    for (let step = 0; step < 12; step++) {
      dealTimes.push(1150 + step * 220);
    }
    dealTimes.push(3820);
    dealTimes.forEach((ms) => {
      const t = setTimeout(() => {
        this.playTileContact(0.46);
      }, ms);
      this.roundStartTimers.push(t);
    });
    this.roundStartTimers.push(
      setTimeout(() => {
        this.playTileContact(0.72);
      }, 4140),
    );
  }

  playMeldImpact(kind: 'pong' | 'kong'): void {
    this.playSfx(kind === 'pong' ? 'pong' : 'kong', 0.92);
  }

  playTingChime(): void {
    this.playSfx('ting', 0.72);
  }

  playCountdownTick(): void {
    this.playSfx('countdown', 0.62);
  }

  playRobKongAlert(): void {
    this.playSfx('rob_kong', 0.95);
  }

  playWinFanfare(isLezi: boolean): void {
    this.playSfx(isLezi ? 'lezi' : 'win', 0.94);
  }

  playDrawGameSound(): void {
    this.playSfx('draw_game', 0.8);
  }
}

export const audioEngine = new MahjongAudioEngine();
