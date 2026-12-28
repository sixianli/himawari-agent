import sys
from pathlib import Path

import numpy as np
import soundfile
import soxr

RATE = 16000


def main(source, target):
    samples, rate = soundfile.read(source, dtype="float32", always_2d=True)
    mono = soxr.resample(samples.mean(axis=1), rate, RATE)
    Path(target).write_bytes((np.clip(mono, -1, 1) * 32767).astype("<i2").tobytes())


if __name__ == "__main__":
    main(*sys.argv[1:])
