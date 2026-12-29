import tarfile
import urllib.request
from pathlib import Path

import numpy as np

VOICES = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_1.tar.bz2"
VOICE_FOLDER = "kokoro-multi-lang-v1_1"
MIC_RATE = 16000
PAUSE = "……"


def fetch_voices(cache):
    folder = Path(cache) / VOICE_FOLDER
    if not (folder / "model.onnx").is_file():
        Path(cache).mkdir(parents=True, exist_ok=True)
        with (
            urllib.request.urlopen(VOICES) as reply,
            tarfile.open(fileobj=reply, mode="r|bz2") as pack,
        ):
            pack.extractall(cache, filter="data")
    return folder


def speaker_engine(cache, threads):
    import sherpa_onnx

    folder = fetch_voices(cache)
    config = sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(
            kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
                model=str(folder / "model.onnx"),
                voices=str(folder / "voices.bin"),
                tokens=str(folder / "tokens.txt"),
                data_dir=str(folder / "espeak-ng-data"),
                dict_dir=str(folder / "dict"),
                lexicon=f"{folder / 'lexicon-us-en.txt'},{folder / 'lexicon-zh.txt'}",
            ),
            num_threads=threads,
        ),
        rule_fsts=",".join(str(folder / f"{name}-zh.fst") for name in ("phone", "date", "number")),
    )
    return sherpa_onnx.OfflineTts(config)


def to_microphone(samples, rate):
    count = int(len(samples) * MIC_RATE / rate)
    at = np.arange(count) * rate / MIC_RATE
    spectrum = np.fft.rfft(samples)
    kept = np.fft.rfftfreq(len(samples), 1 / rate) < MIC_RATE / 2
    smooth = np.fft.irfft(spectrum * kept, len(samples))
    resampled = np.interp(at, np.arange(len(smooth)), smooth)
    peak = np.abs(resampled).max() or 1.0
    return (resampled / peak * 0.5 * 32767).astype("<i2")


def with_pauses(parts, pause_seconds):
    gap = np.zeros(int(pause_seconds * MIC_RATE), dtype="<i2")
    joined = [parts[0]]
    for part in parts[1:]:
        joined += [gap, part]
    return np.concatenate(joined)


def without_edges(samples, quiet=200):
    loud = np.flatnonzero(np.abs(samples.astype(np.int32)) > quiet)
    return samples[loud[0] : loud[-1] + 1]


def synthesize(keys, cache, pause_seconds=0.0, threads=4):
    engine = speaker_engine(cache, threads)
    spoken = {}
    for key in keys:
        speaker, text = key.split("|", 1)
        parts = []
        for piece in text.split(PAUSE):
            audio = engine.generate(piece, sid=int(speaker), speed=1.0)
            parts.append(to_microphone(np.asarray(audio.samples), audio.sample_rate))
        if len(parts) > 1:
            parts = [without_edges(part) for part in parts]
        spoken[key] = with_pauses(parts, pause_seconds).tobytes()
    return spoken
