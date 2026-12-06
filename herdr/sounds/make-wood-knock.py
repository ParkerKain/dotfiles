# /// script
# requires-python = ">=3.9"
# dependencies = ["numpy"]
# ///
"""Synthesize wood-knock.mp3, the Herdr notification sound: two short wooden knocks, the second higher.

    uv run herdr/sounds/make-wood-knock.py [out.mp3]

Needs ffmpeg. Change the pitches, gap or reverb in main() to make a variation. A run gives the same
recipe as the committed file with different noise in the strike and the room, so the bytes differ.
"""
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

SR = 48000
rng = np.random.default_rng(7)


def lowpass(x, fc, order=2):
    spectrum = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    return np.fft.irfft(spectrum / np.sqrt(1 + (f / fc) ** (2 * order)), len(x))


def knock(f0, decay=0.045, click=0.5, click_fc=1800, dur=0.3):
    """One knock: three fast-decaying partials of a wooden bar plus a soft noise click for the strike."""
    t = np.arange(int(dur * SR)) / SR
    y = np.zeros_like(t)
    for ratio, amp, d in [(1, 1, decay), (2.6, 0.4, decay * 0.45), (4.3, 0.15, decay * 0.27)]:
        y += amp * np.exp(-t / d) * np.sin(2 * np.pi * f0 * ratio * t + rng.uniform(0, 0.3))
    n = int(0.001 * SR)
    y[:n] *= 0.5 - 0.5 * np.cos(np.pi * np.arange(n) / n)
    return y + click * lowpass(rng.standard_normal(len(t)) * np.exp(-t / 0.006), click_fc)


def place(total, items):
    """items are (start seconds, mono samples, gain, pan from -1 to 1). Returns stereo."""
    out = np.zeros((int(total * SR), 2))
    for start, y, gain, pan in items:
        i = int(start * SR)
        y = y[: len(out) - i]
        out[i : i + len(y), 0] += gain * np.cos((pan + 1) * np.pi / 4) * y
        out[i : i + len(y), 1] += gain * np.sin((pan + 1) * np.pi / 4) * y
    return out


def reverb(x, mix, decay, fc=4500, pre=0.012):
    """A small room: convolve with low-passed noise that decays exponentially."""
    n = int(decay * 5 * SR)
    t = np.arange(n) / SR
    wet = np.zeros((len(x) + n - 1 + int(pre * SR), 2))
    for ch in range(2):
        ir = lowpass(rng.standard_normal(n) * np.exp(-t / decay), fc)
        ir /= np.sqrt((ir**2).sum())
        wet[int(pre * SR) :, ch] = np.convolve(x[:, ch], ir)
    dry = np.zeros_like(wet)
    dry[: len(x)] = x
    return dry + mix * wet


def save(path, x, seconds, peak=0.5):
    x = x[: int(seconds * SR)]
    x = np.stack([lowpass(x[:, 0], 9000), lowpass(x[:, 1], 9000)], 1)
    fade = int(0.06 * SR)
    x[-fade:] *= np.linspace(1, 0, fade)[:, None] ** 2
    pcm = (x / np.abs(x).max() * peak * 32767).astype("<i2")
    with tempfile.NamedTemporaryFile(suffix=".wav") as tmp:
        with wave.open(tmp.name, "wb") as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(SR)
            w.writeframes(pcm.tobytes())
        subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", tmp.name,
             "-codec:a", "libmp3lame", "-b:a", "192k", str(path)],
            check=True,
        )


def main():
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("wood-knock.mp3")
    knocks = place(0.5, [(0, knock(620), 0.8, -0.1), (0.11, knock(830), 1, 0.1)])
    save(out, reverb(knocks, mix=0.12, decay=0.15), seconds=0.6)


if __name__ == "__main__":
    main()
