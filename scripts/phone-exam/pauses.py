import json
import sys
import zlib
from pathlib import Path

import numpy as np
import soundfile
from phone_sound import over_the_phone
from pipecat.audio.turn.smart_turn.local_smart_turn_v3 import LocalSmartTurnAnalyzerV3
from pipecat.audio.vad.silero import SileroVADAnalyzer
from recordings import fetch

RATE = 16000
WINDOW = 512
SECONDS = WINDOW / RATE
QUIET_WINDOWS = 6
SILENCE_AFTER = 3
NOISE = {"quiet": None, "noisy": 10.0}
WAITS = (0.2, 0.4, 0.6, 0.7, 0.8, 0.9, 1.0, 1.2, 1.5)


def voiced(sound: np.ndarray) -> np.ndarray:
    ear = SileroVADAnalyzer(sample_rate=RATE)
    ear.set_sample_rate(RATE)
    pcm = (np.clip(sound, -1, 1) * 32767).astype("<i2")
    windows = range(0, len(pcm) - WINDOW, WINDOW)
    scores = [ear.voice_confidence(pcm[at : at + WINDOW].tobytes()) for at in windows]
    return np.array([float(np.ravel(score)[0]) for score in scores]) > 0.5


def pauses(sound: np.ndarray, judge: LocalSmartTurnAnalyzerV3) -> list[dict]:
    talking = np.flatnonzero(voiced(sound))
    found = []
    for this, following in zip(talking, [*talking[1:], None], strict=True):
        gap = None if following is None else following - this - 1
        if gap is not None and gap < QUIET_WINDOWS:
            continue
        heard = sound[: (this + 1 + QUIET_WINDOWS) * WINDOW].astype(np.float32)
        found.append(
            {
                "goesOnAfter": None if gap is None else round(gap * SECONDS, 2),
                "soundsFinished": judge._predict_endpoint(heard)["probability"] > 0.5,
            }
        )
    return found


def summary(clips: list[list[dict]]) -> dict:
    last = [pause for clip in clips for pause in clip if pause["goesOnAfter"] is None]
    return {
        "clips": len(clips),
        "realEndsHeardAsFinished": sum(pause["soundsFinished"] for pause in last),
        "talksOverTheShop": {
            str(wait): {
                "clips": sum(any((p["goesOnAfter"] or 0) >= wait for p in clip) for clip in clips),
                "pauses": len(
                    long := [p for c in clips for p in c if (p["goesOnAfter"] or 0) >= wait]
                ),
                "pausesHeardAsFinished": sum(pause["soundsFinished"] for pause in long),
            }
            for wait in WAITS
        },
    }


def main(folder: Path, out: Path) -> None:
    judge = LocalSmartTurnAnalyzerV3()
    judge.set_sample_rate(RATE)
    clips = []
    for clip in fetch(folder):
        raw, rate = soundfile.read(folder / f"{clip['id']}.wav")
        padded = np.concatenate([np.zeros(rate // 2), raw, np.zeros(rate * SILENCE_AFTER)])
        for noise in NOISE.values():
            seed = zlib.crc32(clip["id"].encode())
            clips.append(pauses(over_the_phone(padded, rate, noise, seed), judge))
    result = summary(clips)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2))
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
