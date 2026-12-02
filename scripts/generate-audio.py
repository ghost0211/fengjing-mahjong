#!/usr/bin/env python3
"""
枫泾麻将 · 原创配音与全套麻将拟真音效生成脚本
1. 使用 Microsoft Neural TTS (edge-tts) 和沪语模型生成 65 句麻将语音，可用 CosyVoice3 转换沪语男声
2. 使用物理建模 PCM DSP + ffmpeg 合成 15 种逼真麻将桌面音效（洗牌/翻百搭/摸牌/理牌/多变拍牌/碰/杠/听牌/倒计时/抢杠/胡牌/勒子/流局）
输出轻量 MP3（语音 36kbps，音效 64kbps），用于 Android、Windows 和 iOS 客户端。
"""

import argparse
import asyncio
import json
import math
import random
import shutil
import struct
import subprocess
import tempfile
import urllib.parse
import urllib.request
import wave
from pathlib import Path

import edge_tts

REPO_ROOT = Path(__file__).resolve().parent.parent
SOUND_ROOT = REPO_ROOT / "apps" / "client" / "public" / "sound"

# 麻将语音（34 张牌和局内动作、番型播报）
VOICE_LINES: dict[str, str] = {
    "1wan": "一万", "2wan": "二万", "3wan": "三万", "4wan": "四万", "5wan": "五万",
    "6wan": "六万", "7wan": "七万", "8wan": "八万", "9wan": "九万",
    "1tong": "一筒", "2tong": "二筒", "3tong": "三筒", "4tong": "四筒", "5tong": "五筒",
    "6tong": "六筒", "7tong": "七筒", "8tong": "八筒", "9tong": "九筒",
    "1tiao": "一条", "2tiao": "二条", "3tiao": "三条", "4tiao": "四条", "5tiao": "五条",
    "6tiao": "六条", "7tiao": "七条", "8tiao": "八条", "9tiao": "九条",
    "east": "东风", "south": "南风", "west": "西风", "north": "北风",
    "red": "红中", "green": "发财", "white": "白板",
    # 动作与高潮语音
    "peng": "碰！",
    "gang": "杠！",
    "angang": "暗杠！",
    "bugang": "补杠！",
    "hu": "胡啦！",
    "zimo": "自摸！",
    "qianggang": "抢杠胡！",
    "tianhu": "天胡！",
    "dihu": "地胡！",
    "lezi": "勒子！",
    "liuju": "流局",
    # 单番型胡牌配音
    "pengpenghu": "碰碰胡！",
    "qingyise": "清一色！",
    "dadiaoche": "大吊车！",
    "quanfengxiang": "全风向！",
    "gangkai": "杠上开花！",
    "sanbaida": "三百搭！",
    "wubaida": "无百搭自摸！",
    # 高频组合番型胡牌配音
    "qingyise_pengpenghu": "清一色碰碰胡！",
    "qingyise_dadiaoche": "清一色大吊车！",
    "qingyise_gangkai": "清一色杠开！",
    "qingyise_sanbaida": "清一色三百搭！",
    "pengpenghu_gangkai": "碰碰胡杠开！",
    "dadiaoche_gangkai": "大吊车杠开！",
    "quanfengxiang_gangkai": "全风向杠开！",
    "sanbaida_gangkai": "三百搭杠开！",
    "qingyise_pengpenghu_gangkai": "清一色碰碰胡杠开！",
    "qingyise_dadiaoche_gangkai": "清一色大吊车杠开！",
    "wubaida_qingyise": "无百搭清一色！",
    "wubaida_dadiaoche": "无百搭大吊车！",
    "wubaida_pengpenghu": "无百搭碰碰胡！",
}

# 6 套神经网络普通话/东北/女声 + 1 套地道吴语上海话（shanghai）
VOICES: dict[str, tuple[str, str, str]] = {
    "male": ("zh-CN-YunjianNeural", "+10%", "-2Hz"),          # 云健 · 沉稳豪迈男
    "female": ("zh-CN-XiaoxiaoNeural", "+10%", "+2Hz"),       # 晓晓 · 温婉江南女
    "yunxi": ("zh-CN-YunxiNeural", "+10%", "+2Hz"),           # 云希 · 阳光青年男
    "yunyang": ("zh-CN-YunyangNeural", "+10%", "-3Hz"),       # 云扬 · 磁性播音男
    "xiaoyi": ("zh-CN-XiaoyiNeural", "+10%", "+3Hz"),         # 晓伊 · 灵动俏皮女
    "dongbei": ("zh-CN-liaoning-XiaobeiNeural", "+8%", "+0Hz"),  # 晓北 · 爽朗东北姐
}

SHANGHAI_TTS_BASE = "https://cjangcjengh-shanghainese-tts.hf.space"


def synth_one_shanghai_sync(tmp_dir: Path, key: str, text: str, skip_existing: bool = True) -> None:
    out_mp3 = SOUND_ROOT / "shanghai" / f"{key}.mp3"
    if skip_existing and out_mp3.exists() and out_mp3.stat().st_size > 400:
        return
    clean_text = text.replace("！", "").replace("!", "").strip()
    speed = 1.12 if len(clean_text) <= 3 else 1.06
    raw_wav = tmp_dir / f"shanghai_{key}.wav"
    for attempt in range(4):
        try:
            req = urllib.request.Request(
                f"{SHANGHAI_TTS_BASE}/api/predict",
                data=json.dumps({"fn_index": 1, "data": [clean_text, False, speed]}).encode("utf-8"),
                headers={"Content-Type": "application/json", "User-Agent": "Mozilla/5.0"},
            )
            with urllib.request.urlopen(req, timeout=30) as resp:
                res = json.loads(resp.read().decode("utf-8"))
            remote_name = res["data"][0]["name"]
            file_url = f"{SHANGHAI_TTS_BASE}/file={urllib.parse.quote(remote_name, safe='/')}"
            with urllib.request.urlopen(file_url, timeout=20) as fresp:
                raw_wav.write_bytes(fresp.read())
            ffmpeg_trim_to_mp3(raw_wav, out_mp3, bitrate="36k", trim_silence=True)
            return
        except Exception as err:
            if attempt == 3:
                raise RuntimeError(f"上海话合成失败 [{key}={clean_text}]: {err}") from err
            import time
            time.sleep(1.0 * (attempt + 1))


async def generate_shanghai_voice(tmp_dir: Path, skip_existing: bool = True) -> None:
    print(f"[Voice-SH] 开始合成地道沪语（上海话）语音包 ({len(VOICE_LINES)} 条，skip_existing={skip_existing})...")
    sem = asyncio.Semaphore(3)

    async def run_one(k: str, t: str) -> None:
        async with sem:
            await asyncio.to_thread(synth_one_shanghai_sync, tmp_dir, k, t, skip_existing)

    await asyncio.gather(*(run_one(k, t) for k, t in VOICE_LINES.items()))
    print(f"[Voice-SH] 沪语语音包就绪：{len(VOICE_LINES)} 条 MP3")


def ffmpeg_trim_to_mp3(src: Path, dst: Path, bitrate: str = "48k", trim_silence: bool = True) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    af = (
        "silenceremove=start_periods=1:start_duration=0.01:start_threshold=-42dB,"
        "areverse,silenceremove=start_periods=1:start_duration=0.02:start_threshold=-42dB,areverse,"
        "highpass=f=90,loudnorm=I=-15:TP=-1.5:LRA=8"
        if trim_silence
        else "loudnorm=I=-16:TP=-1.5:LRA=9"
    )
    subprocess.run(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(src),
            "-ac", "1", "-ar", "24000",
            "-af", af,
            "-b:a", bitrate,
            str(dst),
        ],
        check=True,
    )


def generate_shanghai_male_voice(tmp_dir: Path, model_path: str, skip_existing: bool) -> None:
    import mlx.core as mx
    import numpy as np
    import soundfile as sf
    from mlx_audio.tts.utils import load_model

    # 以游戏已有的合成男声为音色参考，沿用沪语语音包的台词和发音。
    reference_keys = ("qingyise_dadiaoche_gangkai", "wubaida_pengpenghu", "quanfengxiang_gangkai")
    reference_clips = [
        sf.read(SOUND_ROOT / "male" / f"{key}.mp3", dtype="float32")[0] for key in reference_keys
    ]
    pause = np.zeros(round(24000 * 0.18), dtype=np.float32)
    reference_audio = mx.array(np.concatenate(
        (reference_clips[0], pause, reference_clips[1], pause, reference_clips[2]),
    ))
    model = load_model(model_path)

    for key, line in VOICE_LINES.items():
        out_mp3 = SOUND_ROOT / "shanghai-male" / f"{key}.mp3"
        if skip_existing and out_mp3.exists() and out_mp3.stat().st_size > 400:
            continue
        source_audio, _ = sf.read(SOUND_ROOT / "shanghai" / f"{key}.mp3", dtype="float32")
        mx.random.seed(42)
        (result,) = model.generate(
            line, ref_audio=reference_audio, source_audio=mx.array(source_audio), stt_model=None,
        )
        wav_path = tmp_dir / f"shanghai-male_{key}.wav"
        sf.write(wav_path, np.array(result.audio), result.sample_rate)
        ffmpeg_trim_to_mp3(wav_path, out_mp3, bitrate="36k")
        print(f"[Voice-SH] 男声 {key}", flush=True)


async def synth_one_voice(
    sem: asyncio.Semaphore,
    tmp_dir: Path,
    pack_id: str,
    voice_id: str,
    rate: str,
    pitch: str,
    key: str,
    text: str,
    skip_existing: bool = True,
) -> None:
    out_mp3 = SOUND_ROOT / pack_id / f"{key}.mp3"
    if skip_existing and out_mp3.exists() and out_mp3.stat().st_size > 400:
        return
    async with sem:
        raw_mp3 = tmp_dir / f"{pack_id}_{key}.raw.mp3"
        # 动作词与番型播报节奏更干脆有力
        use_rate = (
            "+16%"
            if key in {"peng", "gang", "angang", "bugang", "hu", "zimo", "qianggang", "lezi"}
            else "+12%"
            if key
            in {
                "tianhu",
                "dihu",
                "pengpenghu",
                "qingyise",
                "dadiaoche",
                "quanfengxiang",
                "gangkai",
                "sanbaida",
                "wubaida",
                "qingyise_pengpenghu",
                "qingyise_dadiaoche",
                "qingyise_gangkai",
                "qingyise_sanbaida",
                "pengpenghu_gangkai",
                "dadiaoche_gangkai",
                "quanfengxiang_gangkai",
                "sanbaida_gangkai",
                "qingyise_pengpenghu_gangkai",
                "qingyise_dadiaoche_gangkai",
                "wubaida_qingyise",
                "wubaida_dadiaoche",
                "wubaida_pengpenghu",
            }
            else rate
        )
        for attempt in range(3):
            try:
                comm = edge_tts.Communicate(text=text, voice=voice_id, rate=use_rate, pitch=pitch)
                await comm.save(str(raw_mp3))
                ffmpeg_trim_to_mp3(raw_mp3, out_mp3, bitrate="36k", trim_silence=True)
                return
            except Exception:
                if attempt == 2:
                    raise
                await asyncio.sleep(0.8 * (attempt + 1))


async def generate_all_voices(tmp_dir: Path, skip_existing: bool = True) -> None:
    print(f"[Voice] 开始合成 6 套原创神经语音 ({len(VOICE_LINES) * len(VOICES)} 条，skip_existing={skip_existing})...")
    sem = asyncio.Semaphore(8)
    tasks = []
    for pack_id, (voice_id, rate, pitch) in VOICES.items():
        for key, text in VOICE_LINES.items():
            tasks.append(
                synth_one_voice(sem, tmp_dir, pack_id, voice_id, rate, pitch, key, text, skip_existing)
            )
    await asyncio.gather(*tasks)
    print(f"[Voice] 6 套原创语音就绪：{len(tasks)} 条 MP3")


# ===================== 物理建模麻将拟真音效合成器 =====================
SR = 44100


def write_wav(path: Path, samples: list[float]) -> None:
    peak = max((abs(s) for s in samples), default=1.0)
    scale = 0.92 / peak if peak > 0.92 else 1.0
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        raw = bytearray()
        for s in samples:
            v = max(-1.0, min(1.0, s * scale))
            raw.extend(struct.pack("<h", int(v * 32767)))
        wf.writeframes(bytes(raw))


def add_tile_clack(
    buf: list[float],
    start_sec: float,
    amp: float = 1.0,
    pitch_mult: float = 1.0,
    felt_thud: float = 0.55,
    rng: random.Random | None = None,
) -> None:
    """叠加单次逼真骨牌/密胺麻将牌敲击声（多模态高频瓷响 + 呢绒桌面闷响）"""
    r = rng or random.Random(42)
    start = int(start_sec * SR)
    dur_samples = int(0.085 * SR)
    # 密胺/象牙骨牌典型共振峰（1.4kHz, 2.7kHz, 4.3kHz, 6.2kHz）
    modes = [
        (1420 * pitch_mult, 0.42, 72.0),
        (2680 * pitch_mult, 0.55, 105.0),
        (4310 * pitch_mult, 0.36, 150.0),
        (6150 * pitch_mult, 0.18, 210.0),
    ]
    noise_lp = 0.0
    for i in range(dur_samples):
        idx = start + i
        if idx >= len(buf):
            break
        t = i / SR
        # 瞬态硬碰撞脉冲
        wn = r.uniform(-1.0, 1.0)
        noise_lp = noise_lp * 0.45 + wn * 0.55
        click = noise_lp * math.exp(-t * 320.0) * 0.72

        # 骨牌高频共振
        ring = 0.0
        for freq, gain, decay in modes:
            ring += math.sin(2.0 * math.pi * freq * t) * gain * math.exp(-t * decay)

        # 桌布与实木底板低频闷响
        thud = (
            math.sin(2.0 * math.pi * (165.0 * pitch_mult * math.exp(-t * 14.0)) * t)
            * math.exp(-t * 48.0)
            * felt_thud
        )

        buf[idx] += (click + ring * 0.58 + thud) * amp


def add_table_contact(
    buf: list[float],
    start_sec: float,
    amp: float = 1.0,
    pitch_mult: float = 1.0,
    rng: random.Random | None = None,
) -> None:
    """物理建模：沉实麻将牌拍落到绒面实木机麻桌上的接触声（绒布闷拍 + 木腔共振 + 落平微弹）"""
    r = rng or random.Random(73)
    start = int(start_sec * SR)
    dur_samples = int(0.115 * SR)
    # 实木桌面空腔低中频阻尼共振 + 极短密胺底面触碰
    wood_modes = [
        (118.0 * pitch_mult, 0.52, 54.0),
        (236.0 * pitch_mult, 0.44, 78.0),
        (415.0 * pitch_mult, 0.26, 115.0),
        (1180.0 * pitch_mult, 0.16, 175.0),
        (2180.0 * pitch_mult, 0.10, 240.0),
    ]
    lp1 = 0.0
    lp2 = 0.0
    for i in range(dur_samples):
        idx = start + i
        if idx >= len(buf):
            break
        t = i / SR
        # 绒布拍击中频带通瞬态（~350Hz..1600Hz，区别于高频瓷碰）
        wn = r.uniform(-1.0, 1.0)
        lp1 = lp1 * 0.78 + wn * 0.22
        lp2 = lp2 * 0.94 + lp1 * 0.06
        felt_slap = (lp1 - lp2) * math.exp(-t * 175.0) * 1.45

        # 实木桌板闷实共振（轻微下弯音高增加拍击分量）
        bend = 1.0 + 0.16 * math.exp(-t * 62.0)
        body = 0.0
        for freq, gain, decay in wood_modes:
            body += math.sin(2.0 * math.pi * freq * bend * t) * gain * math.exp(-t * decay)

        buf[idx] += (felt_slap + body * 0.68) * amp


def add_tile_on_tile(
    buf: list[float],
    start_sec: float,
    amp: float = 1.0,
    pitch_mult: float = 1.0,
    chatter_ms: float = 16.0,
    rng: random.Random | None = None,
) -> None:
    """物理建模：两块密胺/玉瓷麻将牌硬碰清脆声（五阶高频刚体共振 + 极短瓷面冲击 + 微颤双磕，无桌闷低频）"""
    r = rng or random.Random(137)

    def strike(t0_sec: float, strike_amp: float, pm: float) -> None:
        start = int(t0_sec * SR)
        dur_samples = int(0.062 * SR)
        # 密胺块刚体高频非谐波共振峰（清亮脆响，无 400Hz 以下桌闷）
        modes = [
            (1780.0 * pm, 0.34, 118.0),
            (2940.0 * pm, 0.56, 148.0),
            (4420.0 * pm, 0.44, 195.0),
            (6280.0 * pm, 0.28, 255.0),
            (8450.0 * pm, 0.14, 330.0),
        ]
        prev = 0.0
        for i in range(dur_samples):
            idx = start + i
            if idx >= len(buf):
                break
            t = i / SR
            # 2.5ms 极短硬瓷面高通冲击脉冲
            wn = r.uniform(-1.0, 1.0)
            hp = wn - prev * 0.82
            prev = wn
            click = hp * math.exp(-t * 620.0) * 0.58

            ring = 0.0
            for freq, gain, decay in modes:
                ring += math.sin(2.0 * math.pi * freq * t) * gain * math.exp(-t * decay)

            buf[idx] += (click + ring * 0.62) * strike_amp

    strike(start_sec, amp, pitch_mult)
    if chatter_ms > 0:
        # 牌面贴合时典型的二次极短微磕（咔-哒质感）
        strike(start_sec + chatter_ms / 1000.0, amp * 0.38, pitch_mult * 1.045)


def add_pluck_note(
    buf: list[float],
    start_sec: float,
    freq: float,
    dur_sec: float,
    amp: float = 0.45,
    bright: float = 1.0,
) -> None:
    """古筝/玉磬五声拨弦音色（谐波衰减）"""
    start = int(start_sec * SR)
    n = int(dur_sec * SR)
    harmonics = [
        (1.0, 1.0, 3.2),
        (2.0, 0.48 * bright, 5.8),
        (3.0, 0.24 * bright, 9.5),
        (4.0, 0.12 * bright, 14.0),
    ]
    for i in range(n):
        idx = start + i
        if idx >= len(buf):
            break
        t = i / SR
        atk = min(1.0, t / 0.005)
        val = 0.0
        for mult, g, dec in harmonics:
            val += math.sin(2.0 * math.pi * freq * mult * t) * g * math.exp(-t * dec)
        buf[idx] += val * atk * amp


def add_drum_hit(buf: list[float], start_sec: float, amp: float = 0.7) -> None:
    """低沉中式堂鼓一击"""
    start = int(start_sec * SR)
    n = int(0.35 * SR)
    rng = random.Random(101)
    for i in range(n):
        idx = start + i
        if idx >= len(buf):
            break
        t = i / SR
        f = 92.0 + 75.0 * math.exp(-t * 28.0)
        body = math.sin(2.0 * math.pi * f * t) * math.exp(-t * 10.5)
        slap = rng.uniform(-1.0, 1.0) * math.exp(-t * 140.0) * 0.22
        buf[idx] += (body + slap) * amp


def generate_all_sfx(tmp_dir: Path) -> None:
    print("[SFX] 开始物理建模合成 22 组麻将拟真音效（含牌落绒桌 & 摸牌碰牌）...")
    sfx_dir = SOUND_ROOT / "sfx"
    sfx_dir.mkdir(parents=True, exist_ok=True)
    rng = random.Random(2026)

    def save_sfx(name: str, samples: list[float]) -> None:
        w = tmp_dir / f"sfx_{name}.wav"
        write_wav(w, samples)
        ffmpeg_trim_to_mp3(w, sfx_dir / f"{name}.mp3", bitrate="64k", trim_silence=False)

    # 1. 出牌脱手轻响（3 组基础拍牌音，兼容既有调用）
    for idx, (pm, thud) in enumerate([(0.96, 0.62), (1.03, 0.54), (1.09, 0.58)], start=1):
        buf = [0.0] * int(0.14 * SR)
        add_tile_clack(buf, 0.006, amp=1.0, pitch_mult=pm, felt_thud=thud, rng=random.Random(idx * 31))
        save_sfx(f"discard_{idx}", buf)

    # 1B. 出牌时「牌与绒面牌桌接触」专属落桌声（3 组自然变化：实木绒面主拍 + 30ms 落平微弹）
    for idx, (pm, settle_ms, settle_amp) in enumerate(
        [(0.95, 31.0, 0.27), (1.02, 27.0, 0.24), (1.08, 34.0, 0.29)], start=1
    ):
        buf = [0.0] * int(0.175 * SR)
        srng = random.Random(idx * 503)
        add_table_contact(buf, 0.005, amp=1.0, pitch_mult=pm, rng=srng)
        add_table_contact(
            buf,
            0.005 + settle_ms / 1000.0,
            amp=settle_amp,
            pitch_mult=pm * 1.12,
            rng=srng,
        )
        save_sfx(f"table_land_{idx}", buf)

    # 1C. 摸牌时「牌与牌接触」专属清脆碰撞声（3 组自然变化：离墙轻触 -> 顺滑轻擦 -> 靠入手牌清脆双磕）
    for idx, (pm, touch_ms, chatter_ms) in enumerate(
        [(0.96, 66.0, 15.0), (1.03, 58.0, 18.0), (1.10, 72.0, 14.0)], start=1
    ):
        buf = [0.0] * int(0.195 * SR)
        srng = random.Random(idx * 709)
        # 起手离牌墙时与下层/相邻牌的极轻剥离触碰
        add_tile_on_tile(buf, 0.006, amp=0.38, pitch_mult=pm * 1.14, chatter_ms=0.0, rng=srng)
        # 牌壁顺滑轻擦（高频细微沙沙感）
        prev = 0.0
        slide_start = int(0.012 * SR)
        slide_len = int(0.048 * SR)
        for i in range(slide_len):
            t = i / SR
            wn = srng.uniform(-1.0, 1.0)
            hp = wn - prev * 0.76
            prev = wn
            env = math.sin(math.pi * t / 0.048)
            buf[slide_start + i] += hp * env * 0.065
        # 摸入牌位靠拢手牌时，牌壁与牌壁清脆硬碰（咔-哒）
        add_tile_on_tile(
            buf,
            touch_ms / 1000.0,
            amp=0.96,
            pitch_mult=pm,
            chatter_ms=chatter_ms,
            rng=srng,
        )
        save_sfx(f"tile_touch_{idx}", buf)

    # 2. 选牌/理牌轻触声
    buf = [0.0] * int(0.09 * SR)
    add_tile_clack(buf, 0.004, amp=0.52, pitch_mult=1.32, felt_thud=0.14, rng=rng)
    save_sfx("select", buf)

    # 3. 摸牌轻滑声（微弱摩挲 + 轻扣）
    buf = [0.0] * int(0.18 * SR)
    lp = 0.0
    for i in range(int(0.09 * SR)):
        t = i / SR
        wn = rng.uniform(-1.0, 1.0)
        lp = lp * 0.72 + wn * 0.28
        env = math.sin(math.pi * t / 0.09)
        buf[i] += lp * env * 0.16
    add_tile_clack(buf, 0.075, amp=0.45, pitch_mult=1.22, felt_thud=0.18, rng=rng)
    save_sfx("draw", buf)

    # 4. 开局洗牌/码牌哗啦声（密集骨牌连锁碰撞）
    buf = [0.0] * int(1.05 * SR)
    for k in range(38):
        # 前密后疏、两波推进码齐
        t0 = 0.02 + (k / 38.0) * 0.78 + rng.uniform(-0.012, 0.012)
        t0 = max(0.005, min(0.92, t0))
        env = math.sin(math.pi * (k / 38.0)) * 0.75 + 0.25
        add_tile_clack(
            buf,
            t0,
            amp=rng.uniform(0.24, 0.58) * env,
            pitch_mult=rng.uniform(0.84, 1.24),
            felt_thud=0.22,
            rng=rng,
        )
    # 末尾清脆码齐两声
    add_tile_clack(buf, 0.86, amp=0.72, pitch_mult=1.02, felt_thud=0.45, rng=rng)
    add_tile_clack(buf, 0.91, amp=0.82, pitch_mult=0.98, felt_thud=0.52, rng=rng)
    save_sfx("shuffle", buf)

    # 5. 翻百搭/亮财神（翻牌扣桌 + 鎏金玉磬泛音）
    buf = [0.0] * int(0.68 * SR)
    add_tile_clack(buf, 0.02, amp=0.85, pitch_mult=1.08, felt_thud=0.42, rng=rng)
    add_pluck_note(buf, 0.06, 783.99, 0.52, amp=0.38, bright=1.2)   # G5
    add_pluck_note(buf, 0.14, 1046.50, 0.50, amp=0.42, bright=1.3)  # C6
    save_sfx("baida_reveal", buf)

    # 6. 碰牌重拍声（3 牌齐落 + 闷响）
    buf = [0.0] * int(0.36 * SR)
    add_tile_clack(buf, 0.01, amp=0.78, pitch_mult=0.94, felt_thud=0.55, rng=rng)
    add_tile_clack(buf, 0.055, amp=0.92, pitch_mult=0.99, felt_thud=0.68, rng=rng)
    add_tile_clack(buf, 0.10, amp=1.0, pitch_mult=0.90, felt_thud=0.78, rng=rng)
    save_sfx("pong", buf)

    # 7. 杠牌重击声（4 牌重拍 + 堂鼓低音）
    buf = [0.0] * int(0.46 * SR)
    add_drum_hit(buf, 0.02, amp=0.68)
    for k, dt in enumerate([0.01, 0.05, 0.09, 0.135]):
        add_tile_clack(buf, dt, amp=0.75 + k * 0.08, pitch_mult=0.88 + k * 0.04, felt_thud=0.72, rng=rng)
    save_sfx("kong", buf)

    # 8. 听牌清越玉磬提示音
    buf = [0.0] * int(0.55 * SR)
    add_pluck_note(buf, 0.01, 659.25, 0.40, amp=0.36, bright=1.15)  # E5
    add_pluck_note(buf, 0.11, 987.77, 0.42, amp=0.42, bright=1.25)  # B5
    save_sfx("ting", buf)

    # 9. 倒计时轻促木鱼滴答
    buf = [0.0] * int(0.14 * SR)
    for i in range(int(0.09 * SR)):
        t = i / SR
        buf[i] = (
            math.sin(2.0 * math.pi * 880.0 * t) * math.exp(-t * 52.0) * 0.65
            + math.sin(2.0 * math.pi * 1760.0 * t) * math.exp(-t * 95.0) * 0.25
        )
    save_sfx("countdown", buf)

    # 10. 抢杠惊雷铜锣音效
    buf = [0.0] * int(0.82 * SR)
    add_drum_hit(buf, 0.01, amp=0.9)
    # 铜锣非谐波泛音
    gong_partials = [(240, 0.55, 3.2), (358, 0.42, 4.0), (512, 0.35, 5.2), (795, 0.26, 6.8), (1180, 0.18, 9.0)]
    for i in range(len(buf)):
        t = i / SR
        if t < 0.02:
            continue
        dt = t - 0.02
        atk = min(1.0, dt / 0.008)
        g = sum(math.sin(2.0 * math.pi * f * dt) * a * math.exp(-dt * d) for f, a, d in gong_partials)
        buf[i] += g * atk * 0.52
    add_pluck_note(buf, 0.18, 1046.5, 0.5, amp=0.35, bright=1.3)
    save_sfx("rob_kong", buf)

    # 11. 普通自摸胡牌：江南五声古筝喜庆琶音 (C5-D5-E5-G5-A5-C6)
    buf = [0.0] * int(1.35 * SR)
    add_drum_hit(buf, 0.01, amp=0.52)
    win_notes = [
        (0.02, 523.25), (0.09, 587.33), (0.16, 659.25),
        (0.24, 783.99), (0.33, 880.00), (0.43, 1046.50),
    ]
    for st, fr in win_notes:
        add_pluck_note(buf, st, fr, 0.85, amp=0.38, bright=1.15)
    save_sfx("win", buf)

    # 12. 勒子（×16 封顶大胡）盛大庆贺锣鼓丝竹
    buf = [0.0] * int(1.85 * SR)
    add_drum_hit(buf, 0.01, amp=0.82)
    add_drum_hit(buf, 0.28, amp=0.72)
    add_drum_hit(buf, 0.56, amp=0.88)
    lezi_notes = [
        (0.02, 523.25), (0.08, 659.25), (0.14, 783.99), (0.21, 1046.50),
        (0.32, 880.00), (0.40, 1046.50), (0.49, 1174.66), (0.58, 1318.51),
        (0.72, 1567.98),
    ]
    for st, fr in lezi_notes:
        add_pluck_note(buf, st, fr, 1.0, amp=0.38, bright=1.28)
    # 末尾和弦齐鸣
    add_pluck_note(buf, 0.72, 1046.50, 1.05, amp=0.30, bright=1.1)
    add_pluck_note(buf, 0.72, 523.25, 1.05, amp=0.28, bright=0.9)
    save_sfx("lezi", buf)

    # 13. 流局淡雅古筝余韵（下行五声叹息）
    buf = [0.0] * int(0.95 * SR)
    for st, fr in [(0.02, 587.33), (0.18, 523.25), (0.36, 440.00), (0.55, 392.00)]:
        add_pluck_note(buf, st, fr, 0.55, amp=0.34, bright=0.8)
    save_sfx("draw_game", buf)

    # 14. 庄家掷双骰子（两颗象牙骰子落盘弹跳滚动渐停声）
    buf = [0.0] * int(0.82 * SR)
    bounces = [
        (0.02, 0.78, 1.55), (0.075, 0.65, 1.72),
        (0.16, 0.72, 1.62), (0.21, 0.58, 1.80),
        (0.31, 0.54, 1.68), (0.36, 0.45, 1.85),
        (0.45, 0.40, 1.74), (0.51, 0.30, 1.90),
        (0.58, 0.24, 1.78), (0.65, 0.16, 1.95),
        (0.71, 0.10, 1.86),
    ]
    for st, amp, pm in bounces:
        add_tile_clack(buf, st, amp=amp, pitch_mult=pm, felt_thud=0.12, rng=rng)
    save_sfx("dice_roll", buf)

    print("[SFX] 22 组拟真麻将音效生成完毕！")


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true", help="重新生成已有音频")
    packs = parser.add_mutually_exclusive_group()
    packs.add_argument("--shanghai-only", action="store_true", help="仅生成沪语女声")
    packs.add_argument("--shanghai-male-model", metavar="MODEL", help="用 MLX CosyVoice3 模型生成沪语男声")
    args = parser.parse_args()
    if args.shanghai_male_model:
        with tempfile.TemporaryDirectory(prefix="fengjing_audio_") as td:
            generate_shanghai_male_voice(Path(td), args.shanghai_male_model, skip_existing=not args.force)
        return

    force = args.force
    shanghai_only = args.shanghai_only
    for sub in (*VOICES.keys(), "shanghai", "sfx"):
        target = SOUND_ROOT / sub
        if force and (not shanghai_only or sub == "shanghai") and target.exists():
            shutil.rmtree(target)
        target.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="fengjing_audio_") as td:
        tmp = Path(td)
        if not shanghai_only:
            await generate_all_voices(tmp, skip_existing=not force)
        await generate_shanghai_voice(tmp, skip_existing=not force)
        sfx_dir = SOUND_ROOT / "sfx"
        if not shanghai_only and (force or len(list(sfx_dir.glob("*.mp3"))) < 22):
            generate_all_sfx(tmp)
        else:
            print("[SFX] 已有 22 组拟真麻将音效，跳过重生成（传 --force 可全量重做）")

    # 统计体积
    total_files = 0
    total_bytes = 0
    for p in SOUND_ROOT.rglob("*.mp3"):
        total_files += 1
        total_bytes += p.stat().st_size
    print(f"\n✅ 全部原创音频生成完成：共 {total_files} 个 MP3 文件，总计 {total_bytes / 1024:.1f} KB")


if __name__ == "__main__":
    asyncio.run(main())
