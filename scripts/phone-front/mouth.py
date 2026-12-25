import json
import os
import sys
from pathlib import Path

import numpy as np
from irodori import irodori
from phone_sound import MODEL_RATE, as_pcm
from readings import readable
from scipy.signal import resample_poly

WARM_UP = "お電話ありがとうございます。"


def for_the_line(sound: np.ndarray, rate: int) -> bytes:
    at_line_rate = resample_poly(sound, MODEL_RATE, rate)
    return as_pcm(at_line_rate)


def main(model: Path, voice: str, device: str, threads: int) -> None:
    answers = os.fdopen(os.dup(1), "wb")
    os.dup2(2, 1)
    speak = irodori(voice, threads, model, device)
    speak(WARM_UP)
    answers.write(b'{"ready": true}\n')
    answers.flush()
    for line in sys.stdin:
        asked = json.loads(line)
        pcm = for_the_line(*speak(readable(asked["words"])))
        answers.write(json.dumps({"id": asked["id"], "bytes": len(pcm)}).encode() + b"\n" + pcm)
        answers.flush()


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2], sys.argv[3], int(sys.argv[4]))
