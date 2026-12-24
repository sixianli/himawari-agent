import hashlib
import io
import json
import tarfile
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import URLError

import numpy as np
import soundfile

HERE = Path(__file__).parent
RECORDINGS = json.loads((HERE / "recordings.json").read_text())
PCM_BYTES = 2
PARALLEL = 6
ATTEMPTS = 4


def address(source: dict, path: str) -> str:
    return (
        f"https://huggingface.co/datasets/{source['dataset']}/resolve/{source['revision']}/{path}"
    )


def read(url: str, first: int | None = None, last: int | None = None):
    headers = {} if first is None else {"Range": f"bytes={first}-{last}"}
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=20)


def piece(url: str, first: int, last: int) -> bytes:
    for attempt in range(ATTEMPTS):
        try:
            with read(url, first, last) as answer:
                return answer.read()
        except (TimeoutError, URLError):
            if attempt == ATTEMPTS - 1:
                raise
            time.sleep(attempt + 1)
    raise AssertionError


def data_offset(url: str) -> int:
    head = piece(url, 0, 4095)
    place = 12
    while head[place : place + 4] != b"data":
        place += 8 + int.from_bytes(head[place + 4 : place + 8], "little")
    return place + 8


def travel_calls(source: dict, clips: list[dict], folder: Path) -> None:
    urls = {clip["file"]: address(source, clip["file"]) for clip in clips}
    per_second = source["rate"] * PCM_BYTES
    with ThreadPoolExecutor(PARALLEL) as crew:
        offsets = dict(zip(urls, crew.map(data_offset, urls.values()), strict=True))

        def cut(clip: dict) -> None:
            first, last = (
                offsets[clip["file"]] + clip[edge] * per_second // 1000
                for edge in ("startMs", "endMs")
            )
            sound = np.frombuffer(piece(urls[clip["file"]], first, last - 1), dtype="<i2")
            soundfile.write(folder / f"{clip['id']}.wav", sound, source["rate"])

        list(crew.map(cut, clips))


def short_sentences(source: dict, clips: list[dict], folder: Path) -> None:
    for archive in sorted({clip["archive"] for clip in clips}):
        wanted = {clip["file"]: clip["id"] for clip in clips if clip["archive"] == archive}
        with (
            read(address(source, archive)) as answer,
            tarfile.open(fileobj=answer, mode="r|") as packed,
        ):
            for member in packed:
                clip = wanted.pop(Path(member.name).name, None)
                if clip:
                    sound, rate = soundfile.read(io.BytesIO(packed.extractfile(member).read()))
                    soundfile.write(folder / f"{clip}.wav", sound, rate)
                if not wanted:
                    break
        if wanted:
            raise SystemExit(f"PHONE_EXAM_RECORDING_MISSING {archive} {sorted(wanted)}")


FETCH = {"travel": travel_calls, "short": short_sentences}


def digest(path: Path) -> str:
    sound, _ = soundfile.read(path, dtype="int16")
    return hashlib.sha256(sound.tobytes()).hexdigest()[:16]


def fetch(folder: Path) -> list[dict]:
    folder.mkdir(parents=True, exist_ok=True)
    clips = RECORDINGS["clips"]
    for name, source in RECORDINGS["sources"].items():
        missing = [
            clip
            for clip in clips
            if clip["source"] == name and not (folder / f"{clip['id']}.wav").exists()
        ]
        if missing:
            FETCH[name](source, missing, folder)
    changed = [
        clip["id"] for clip in clips if digest(folder / f"{clip['id']}.wav") != clip["sound"]
    ]
    if changed:
        raise SystemExit(f"PHONE_EXAM_RECORDING_CHANGED {changed}")
    return clips
