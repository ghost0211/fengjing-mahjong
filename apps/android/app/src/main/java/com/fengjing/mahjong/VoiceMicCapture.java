package com.fengjing.mahjong;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.AutomaticGainControl;
import android.media.audiofx.NoiseSuppressor;
import android.util.Base64;

/**
 * 安卓原生 16kHz 单声道实时语音采集器（带硬件回声消除 AEC + 降噪 NS + 自动增益 AGC）：
 * - 直接输出 60ms 自包含 IMA-ADPCM 压缩帧（每帧 484 字节），通过 WebView 注入回调给前端转发；
 * - 彻底绕开安卓非 HTTPS 虚拟域名无法调用 getUserMedia 的限制，同时获得原生通话级回声消除效果。
 */
public final class VoiceMicCapture {
    public static final int SAMPLE_RATE = 16000;
    public static final int FRAME_SAMPLES = 960; // 60ms @ 16kHz

    private static final int[] INDEX_TABLE = {
        -1, -1, -1, -1, 2, 4, 6, 8,
        -1, -1, -1, -1, 2, 4, 6, 8
    };

    private static final int[] STEP_TABLE = {
        7, 8, 9, 10, 11, 12, 13, 14, 16, 17,
        19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
        50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
        130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
        337, 371, 408, 449, 494, 544, 598, 658, 724, 796,
        876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
        2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358,
        5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
        15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
    };

    public interface FrameListener {
        void onFrame(String base64Adpcm, float rms);
        void onError(String message);
    }

    private volatile boolean running = false;
    private Thread workerThread;
    private AudioRecord audioRecord;
    private AcousticEchoCanceler aec;
    private NoiseSuppressor ns;
    private AutomaticGainControl agc;

    public synchronized boolean isRunning() {
        return running;
    }

    public synchronized boolean start(FrameListener listener) {
        if (running) return true;
        int minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        );
        if (minBuf <= 0) minBuf = FRAME_SAMPLES * 4;
        int bufBytes = Math.max(minBuf * 2, FRAME_SAMPLES * 4);

        AudioRecord rec;
        try {
            rec = new AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufBytes
            );
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                rec.release();
                rec = new AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufBytes
                );
            }
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                rec.release();
                listener.onError("麦克风初始化失败");
                return false;
            }
        } catch (Throwable t) {
            listener.onError("无法打开麦克风：" + t.getMessage());
            return false;
        }

        int sessionId = rec.getAudioSessionId();
        try {
            if (AcousticEchoCanceler.isAvailable()) {
                aec = AcousticEchoCanceler.create(sessionId);
                if (aec != null) aec.setEnabled(true);
            }
            if (NoiseSuppressor.isAvailable()) {
                ns = NoiseSuppressor.create(sessionId);
                if (ns != null) ns.setEnabled(true);
            }
            if (AutomaticGainControl.isAvailable()) {
                agc = AutomaticGainControl.create(sessionId);
                if (agc != null) agc.setEnabled(true);
            }
        } catch (Throwable ignored) {
            // Optional hardware DSP effects
        }

        audioRecord = rec;
        running = true;
        try {
            rec.startRecording();
        } catch (Throwable t) {
            stop();
            listener.onError("启动录音失败：" + t.getMessage());
            return false;
        }

        final AudioRecord activeRec = rec;
        workerThread = new Thread(() -> {
            short[] pcm = new short[FRAME_SAMPLES];
            while (running) {
                int filled = 0;
                while (running && filled < FRAME_SAMPLES) {
                    int n = activeRec.read(pcm, filled, FRAME_SAMPLES - filled);
                    if (n <= 0) break;
                    filled += n;
                }
                if (!running || filled < FRAME_SAMPLES) break;

                double sumSq = 0.0;
                for (int i = 0; i < FRAME_SAMPLES; i++) {
                    double v = pcm[i] / 32768.0;
                    sumSq += v * v;
                }
                float rms = (float) Math.sqrt(sumSq / FRAME_SAMPLES);
                byte[] encoded = encodeImaAdpcm(pcm);
                String b64 = Base64.encodeToString(encoded, Base64.NO_WRAP);
                listener.onFrame(b64, rms);
            }
        }, "fjmj-voice-mic");
        workerThread.setPriority(Thread.NORM_PRIORITY + 1);
        workerThread.start();
        return true;
    }

    public synchronized void stop() {
        running = false;
        if (audioRecord != null) {
            try {
                audioRecord.stop();
            } catch (Throwable ignored) {}
            try {
                audioRecord.release();
            } catch (Throwable ignored) {}
            audioRecord = null;
        }
        if (aec != null) {
            try { aec.release(); } catch (Throwable ignored) {}
            aec = null;
        }
        if (ns != null) {
            try { ns.release(); } catch (Throwable ignored) {}
            ns = null;
        }
        if (agc != null) {
            try { agc.release(); } catch (Throwable ignored) {}
            agc = null;
        }
        if (workerThread != null) {
            try {
                workerThread.interrupt();
            } catch (Throwable ignored) {}
            workerThread = null;
        }
    }

    /** 自包含单帧 IMA-ADPCM 编码（4 字节头：初始 predictor + stepIndex + 保留，后接 4-bit nibbles） */
    public static byte[] encodeImaAdpcm(short[] samples) {
        int len = samples.length;
        int outLen = 4 + (len - 1 + 1) / 2;
        byte[] out = new byte[outLen];
        int predictor = samples[0];
        int stepIndex = 0;

        out[0] = (byte) (predictor & 0xff);
        out[1] = (byte) ((predictor >> 8) & 0xff);
        out[2] = 0;
        out[3] = 0;

        int outPos = 4;
        boolean lowNibble = true;
        int curByte = 0;

        for (int i = 1; i < len; i++) {
            int diff = samples[i] - predictor;
            int sign = 0;
            if (diff < 0) {
                sign = 8;
                diff = -diff;
            }
            int step = STEP_TABLE[stepIndex];
            int delta = 0;
            int vpdiff = step >> 3;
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

            if (sign != 0) predictor -= vpdiff;
            else predictor += vpdiff;
            if (predictor > 32767) predictor = 32767;
            else if (predictor < -32768) predictor = -32768;

            int nibble = (delta | sign) & 0x0f;
            stepIndex += INDEX_TABLE[nibble];
            if (stepIndex < 0) stepIndex = 0;
            else if (stepIndex > 88) stepIndex = 88;

            if (lowNibble) {
                curByte = nibble;
                lowNibble = false;
            } else {
                out[outPos++] = (byte) (curByte | (nibble << 4));
                lowNibble = true;
            }
        }
        if (!lowNibble && outPos < outLen) {
            out[outPos] = (byte) curByte;
        }
        return out;
    }
}
