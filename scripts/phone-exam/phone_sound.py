import numpy as np
from scipy.signal import butter, resample_poly, sosfilt

LINE_RATE = 8000
MODEL_RATE = 16_000
BAND = (300, 3400)
MU = 255
PEAK = 0.6


def as_pcm(sound: np.ndarray) -> bytes:
    return (np.clip(sound, -1, 1) * 32767).astype("<i2").tobytes()


def over_the_phone(sound: np.ndarray, rate: int, noise_db: float | None, seed: int) -> np.ndarray:
    line = resample_poly(sound.astype(np.float64), LINE_RATE, rate)
    line = sosfilt(butter(4, BAND, "band", fs=LINE_RATE, output="sos"), line)
    line = line / max(np.abs(line).max(), 1e-9) * PEAK
    if noise_db is not None:
        noise = np.random.default_rng(seed).standard_normal(len(line))
        noise = sosfilt(butter(2, 1200, "low", fs=LINE_RATE, output="sos"), noise)
        power = (line**2).mean() / (noise**2).mean() / 10 ** (noise_db / 10)
        line = line + noise * np.sqrt(power)
    squeezed = np.sign(line) * np.log1p(MU * np.clip(np.abs(line), 0, 1)) / np.log1p(MU)
    squeezed = np.round(squeezed * 127) / 127
    line = np.sign(squeezed) * ((1 + MU) ** np.abs(squeezed) - 1) / MU
    return resample_poly(line, MODEL_RATE // LINE_RATE, 1).astype(np.float32)
