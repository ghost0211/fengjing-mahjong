/**
 * 枫泾麻将 · 真人联机实时语音聊天引擎（兼容局域网 WS + 互联网 P2P DataChannel）
 *
 * 设计亮点：
 * - 自包含 60ms IMA-ADPCM 4-bit 编码（16kHz 单声道，每帧仅 484 字节 ≈ 8KB/s，丢包零漂移）
 * - 支持双端采音：
 *   1) Android APK：调用原生 VoiceMicCapture（硬件 AEC 回声消除 + NS 降噪 + AGC 自动增益）
 *   2) Windows Tauri 2 / 浏览器：调用标准 WebRTC getUserMedia + Web Audio API 16kHz 降采样
 * - 支持三种麦控模式：闭麦 (off) / 自由麦 (open，带 VAD 静音门限防空发) / 按住说话 (ptt)
 * - 支持单人静音（所有人可独立关闭任意他人的语音）及实时说话状态指示
 */

import type { Seat } from '@fengjing/protocol';

export type VoiceMicMode = 'off' | 'open' | 'ptt';

const TARGET_SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 960; // 60ms @ 16kHz
const VAD_OPEN_THRESHOLD = 0.016;
const VAD_HANGOVER_MS = 380;

const INDEX_TABLE = [
  -1, -1, -1, -1, 2, 4, 6, 8,
  -1, -1, -1, -1, 2, 4, 6, 8,
];

const STEP_TABLE = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17,
  19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
  50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
  337, 371, 408, 449, 494, 544, 598, 658, 724, 796,
  876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
  2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358,
  5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
  15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

export function encodeImaAdpcm(samples: Int16Array): Uint8Array {
  const len = samples.length;
  const outLen = 4 + Math.ceil((len - 1) / 2);
  const out = new Uint8Array(outLen);
  let predictor = samples[0];
  let stepIndex = 0;

  out[0] = predictor & 0xff;
  out[1] = (predictor >> 8) & 0xff;
  out[2] = 0;
  out[3] = 0;

  let outPos = 4;
  let lowNibble = true;
  let curByte = 0;

  for (let i = 1; i < len; i++) {
    let diff = samples[i] - predictor;
    let sign = 0;
    if (diff < 0) {
      sign = 8;
      diff = -diff;
    }
    let step = STEP_TABLE[stepIndex];
    let delta = 0;
    let vpdiff = step >> 3;
    if (diff >= step) {
      delta |= 4;
      diff -= step;
      vpdiff += step;
    }
    step >>= 1;
    if (diff >= step) {
      delta |= 2;
      diff -= step;
      vpdiff += step;
    }
    step >>= 1;
    if (diff >= step) {
      delta |= 1;
      vpdiff += step;
    }

    predictor = sign !== 0 ? predictor - vpdiff : predictor + vpdiff;
    if (predictor > 32767) predictor = 32767;
    else if (predictor < -32768) predictor = -32768;

    const nibble = (delta | sign) & 0x0f;
    stepIndex += INDEX_TABLE[nibble];
    if (stepIndex < 0) stepIndex = 0;
    else if (stepIndex > 88) stepIndex = 88;

    if (lowNibble) {
      curByte = nibble;
      lowNibble = false;
    } else {
      out[outPos++] = curByte | (nibble << 4);
      lowNibble = true;
    }
  }
  if (!lowNibble && outPos < outLen) {
    out[outPos] = curByte;
  }
  return out;
}

export function decodeImaAdpcm(bytes: Uint8Array): Float32Array {
  if (bytes.length < 4) return new Float32Array(0);
  const nibbleCount = (bytes.length - 4) * 2;
  const out = new Float32Array(1 + nibbleCount);
  let predictor = (bytes[0] | (bytes[1] << 8));
  if (predictor >= 32768) predictor -= 65536;
  let stepIndex = Math.max(0, Math.min(88, bytes[2]));
  out[0] = predictor / 32768;

  let outPos = 1;
  for (let i = 4; i < bytes.length; i++) {
    const packed = bytes[i];
    for (let k = 0; k < 2; k++) {
      const nibble = k === 0 ? packed & 0x0f : (packed >> 4) & 0x0f;
      const step = STEP_TABLE[stepIndex];
      let vpdiff = step >> 3;
      if (nibble & 4) vpdiff += step;
      if (nibble & 2) vpdiff += step >> 1;
      if (nibble & 1) vpdiff += step >> 2;
      predictor = (nibble & 8) ? predictor - vpdiff : predictor + vpdiff;
      if (predictor > 32767) predictor = 32767;
      else if (predictor < -32768) predictor = -32768;

      stepIndex += INDEX_TABLE[nibble];
      if (stepIndex < 0) stepIndex = 0;
      else if (stepIndex > 88) stepIndex = 88;
      out[outPos++] = predictor / 32768;
    }
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface NativeMicBridge {
  startVoiceMic?: () => string;
  stopVoiceMic?: () => void;
}

function getAndroidMicBridge(): NativeMicBridge | null {
  if (typeof window === 'undefined') return null;
  const b = (window as unknown as { FengjingAndroid?: NativeMicBridge }).FengjingAndroid;
  if (b && typeof b.startVoiceMic === 'function') return b;
  return null;
}

interface VoiceChatCallbacks {
  onSendFrame: (seq: number, sampleRate: number, data: string) => void;
  onSendTalking: (talking: boolean) => void;
  onLocalTalkingChange: (talking: boolean) => void;
  onError: (msg: string) => void;
}

export class VoiceChatEngine {
  private playCtx: AudioContext | null = null;
  private capCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private nativeActive = false;

  private mode: VoiceMicMode = 'off';
  private pttPressed = false;
  private localTalking = false;
  private lastVadHitMs = 0;
  private seq = 0;
  private pcmAccum: number[] = [];

  private readonly mutedSeats = new Set<Seat>();
  private readonly seatPlayCursor = new Map<Seat, number>();

  constructor(private readonly callbacks: VoiceChatCallbacks) {}

  private ensurePlayContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.playCtx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.playCtx = new Ctor();
      } catch {
        return null;
      }
    }
    if (this.playCtx.state === 'suspended') {
      this.playCtx.resume().catch(() => {});
    }
    return this.playCtx;
  }

  setSeatMuted(seat: Seat, muted: boolean): void {
    if (muted) this.mutedSeats.add(seat);
    else this.mutedSeats.delete(seat);
  }

  isSeatMuted(seat: Seat): boolean {
    return this.mutedSeats.has(seat);
  }

  getMutedSeats(): Seat[] {
    return Array.from(this.mutedSeats);
  }

  playRemoteFrame(fromSeat: Seat, sampleRate: number, base64Data: string): boolean {
    if (this.mutedSeats.has(fromSeat)) return false;
    const ctx = this.ensurePlayContext();
    if (!ctx) return false;

    try {
      const bytes = base64ToBytes(base64Data);
      const floats = decodeImaAdpcm(bytes);
      if (floats.length === 0) return false;

      const sr = sampleRate >= 8000 && sampleRate <= 48000 ? sampleRate : TARGET_SAMPLE_RATE;
      const buf = ctx.createBuffer(1, floats.length, sr);
      buf.getChannelData(0).set(floats);

      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = ctx.createGain();
      gain.gain.value = 1.15;
      src.connect(gain);
      gain.connect(ctx.destination);

      const now = ctx.currentTime;
      const prevCursor = this.seatPlayCursor.get(fromSeat) ?? 0;
      let startAt = prevCursor;
      // 80ms 抖动缓冲；若落后或超前过大则重新对齐，避免杂音和堆积延迟
      if (startAt < now + 0.01 || startAt > now + 0.35) {
        startAt = now + 0.06;
      }
      src.start(startAt);
      this.seatPlayCursor.set(fromSeat, startAt + buf.duration);
      return true;
    } catch {
      return false;
    }
  }

  private setLocalTalking(next: boolean): void {
    if (this.localTalking === next) return;
    this.localTalking = next;
    this.callbacks.onLocalTalkingChange(next);
    this.callbacks.onSendTalking(next);
  }

  private handleEncodedFrame(base64Data: string, rms: number): void {
    if (this.mode === 'off') {
      this.setLocalTalking(false);
      return;
    }
    const now = Date.now();
    let shouldSend = false;
    if (this.mode === 'ptt') {
      shouldSend = this.pttPressed;
    } else if (this.mode === 'open') {
      if (rms >= VAD_OPEN_THRESHOLD) {
        this.lastVadHitMs = now;
      }
      shouldSend = now - this.lastVadHitMs <= VAD_HANGOVER_MS;
    }

    this.setLocalTalking(shouldSend);
    if (!shouldSend) return;

    this.seq = (this.seq + 1) & 0x7fffffff;
    this.callbacks.onSendFrame(this.seq, TARGET_SAMPLE_RATE, base64Data);
  }

  async setMode(nextMode: VoiceMicMode): Promise<VoiceMicMode> {
    if (nextMode === 'off') {
      this.mode = 'off';
      this.pttPressed = false;
      this.stopCapture();
      this.setLocalTalking(false);
      return 'off';
    }

    this.mode = nextMode;
    if (nextMode === 'open') {
      this.pttPressed = false;
    }

    const ok = await this.ensureCaptureStarted();
    if (!ok) {
      this.mode = 'off';
      this.pttPressed = false;
      this.setLocalTalking(false);
      return 'off';
    }
    return this.mode;
  }

  setPttPressed(pressed: boolean): void {
    this.pttPressed = pressed;
    if (this.mode === 'ptt') {
      this.setLocalTalking(pressed);
      if (pressed) {
        void this.ensureCaptureStarted();
      }
    }
  }

  private async ensureCaptureStarted(): Promise<boolean> {
    if (this.nativeActive || this.mediaStream) return true;

    const androidBridge = getAndroidMicBridge();
    if (androidBridge?.startVoiceMic) {
      const w = window as unknown as {
        __fengjingOnMicFrame?: (b64: string, rms: number) => void;
        __fengjingOnMicPermission?: (granted: boolean, err?: string) => void;
      };
      w.__fengjingOnMicFrame = (b64: string, rms: number) => {
        this.handleEncodedFrame(b64, rms);
      };

      const res = androidBridge.startVoiceMic();
      if (res === 'OK') {
        this.nativeActive = true;
        return true;
      }
      if (res === 'PENDING_PERMISSION') {
        return new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => {
            w.__fengjingOnMicPermission = undefined;
            this.callbacks.onError('等待麦克风授权超时，请重试');
            resolve(false);
          }, 20_000);
          w.__fengjingOnMicPermission = (granted: boolean, err?: string) => {
            clearTimeout(timer);
            w.__fengjingOnMicPermission = undefined;
            if (granted) {
              this.nativeActive = true;
              resolve(true);
            } else {
              this.callbacks.onError(err || '未授予麦克风权限，无法开启语音聊天');
              resolve(false);
            }
          };
        });
      }
      this.callbacks.onError(res || '无法启动安卓麦克风采集');
      return false;
    }

    // 标准浏览器 / Windows Tauri 2 WebView2 路径
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onError('当前环境不支持麦克风采集（需客户端或 HTTPS 浏览器）');
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });
      this.mediaStream = stream;
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      const capCtx = new Ctor();
      this.capCtx = capCtx;
      if (capCtx.state === 'suspended') {
        await capCtx.resume();
      }
      const source = capCtx.createMediaStreamSource(stream);
      this.sourceNode = source;
      const proc = capCtx.createScriptProcessor(2048, 1, 1);
      this.scriptNode = proc;
      this.pcmAccum = [];

      const ratio = capCtx.sampleRate / TARGET_SAMPLE_RATE;
      proc.onaudioprocess = (ev) => {
        if (this.mode === 'off') return;
        const input = ev.inputBuffer.getChannelData(0);
        // 线性降采样到 16kHz
        const outCount = Math.floor(input.length / ratio);
        for (let i = 0; i < outCount; i++) {
          const srcPos = i * ratio;
          const idx0 = Math.floor(srcPos);
          const idx1 = Math.min(input.length - 1, idx0 + 1);
          const frac = srcPos - idx0;
          const v = input[idx0] * (1 - frac) + input[idx1] * frac;
          this.pcmAccum.push(Math.max(-32768, Math.min(32767, Math.round(v * 32767))));
        }

        while (this.pcmAccum.length >= FRAME_SAMPLES) {
          const chunk = this.pcmAccum.splice(0, FRAME_SAMPLES);
          const int16 = new Int16Array(chunk);
          let sumSq = 0;
          for (let i = 0; i < FRAME_SAMPLES; i++) {
            const s = int16[i] / 32768;
            sumSq += s * s;
          }
          const rms = Math.sqrt(sumSq / FRAME_SAMPLES);
          const encoded = encodeImaAdpcm(int16);
          this.handleEncodedFrame(bytesToBase64(encoded), rms);
        }
      };

      // 需要接到静音 GainNode 才能在所有 Chromium/WebView2 中驱动 ScriptProcessorNode
      const silent = capCtx.createGain();
      silent.gain.value = 0;
      source.connect(proc);
      proc.connect(silent);
      silent.connect(capCtx.destination);
      return true;
    } catch (err) {
      this.stopCapture();
      const msg = err instanceof Error ? err.message : String(err);
      this.callbacks.onError(
        msg.includes('Permission') || msg.includes('NotAllowed')
          ? '未授予麦克风权限，请在系统设置中允许录音'
          : `无法开启麦克风：${msg}`,
      );
      return false;
    }
  }

  private stopCapture(): void {
    const androidBridge = getAndroidMicBridge();
    if (this.nativeActive && androidBridge?.stopVoiceMic) {
      androidBridge.stopVoiceMic();
    }
    this.nativeActive = false;
    if (typeof window !== 'undefined') {
      const w = window as unknown as {
        __fengjingOnMicFrame?: (b64: string, rms: number) => void;
      };
      w.__fengjingOnMicFrame = undefined;
    }
    if (this.scriptNode) {
      this.scriptNode.onaudioprocess = null;
      try { this.scriptNode.disconnect(); } catch {}
      this.scriptNode = null;
    }
    if (this.sourceNode) {
      try { this.sourceNode.disconnect(); } catch {}
      this.sourceNode = null;
    }
    if (this.mediaStream) {
      for (const t of this.mediaStream.getTracks()) t.stop();
      this.mediaStream = null;
    }
    if (this.capCtx) {
      this.capCtx.close().catch(() => {});
      this.capCtx = null;
    }
    this.pcmAccum = [];
  }

  dispose(): void {
    this.mode = 'off';
    this.pttPressed = false;
    this.stopCapture();
    this.seatPlayCursor.clear();
    if (this.playCtx) {
      this.playCtx.close().catch(() => {});
      this.playCtx = null;
    }
  }
}
