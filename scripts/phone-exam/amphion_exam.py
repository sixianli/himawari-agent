import argparse
import json
from pathlib import Path

import modal
import numpy as np
import soundfile
from amphion_app import (
    CALLS_SECONDS,
    MACHINE,
    STARTUP_SECONDS,
    JapaneseFront,
    app,
    languages,
)
from facts import compare, facts
from gpu_exam import save, stop_if_it_would_cost
from haas import Haas
from listening import phone_clips
from phone_sound import MODEL_RATE, over_the_phone
from recordings import fetch

HERE = Path(__file__).resolve().parent
TURNS = 30
TURNS_PER_CALL = 5


def turns_for(folder: Path, sentences: list[dict]) -> list[dict]:
    quiet = [one for one in phone_clips(folder, fetch(folder)) if one[1] == "quiet"]
    chosen = quiet[:: len(quiet) // TURNS][:TURNS]
    return [
        {
            "id": clip["id"],
            "expected": clip["expected"],
            "clip": (sound * 32767).astype("<i2").tobytes(),
            "say": sentence["say"],
        }
        for (clip, _, sound), sentence in zip(chosen, sentences, strict=True)
    ]


def clean(lost: dict) -> bool:
    return not (lost["missing"] or lost["invented"])


def main() -> None:
    options = argparse.ArgumentParser()
    options.add_argument("--clips", type=Path, required=True)
    options.add_argument("--haas", type=Path, required=True)
    options.add_argument("--out", type=Path, required=True)
    chosen = options.parse_args()
    stop_if_it_would_cost(MACHINE["gpu"], MACHINE["cpu"], 32, STARTUP_SECONDS + CALLS_SECONDS)
    sentences = json.loads((HERE / "speaking.json").read_text(encoding="utf-8"))["sentences"]
    turns = turns_for(chosen.clips, sentences)
    calls = [turns[at : at + TURNS_PER_CALL] for at in range(0, TURNS, TURNS_PER_CALL)]
    with modal.enable_output(), app.run():
        print(languages.remote(), flush=True)
        results = JapaneseFront().calls.remote(calls)
    ear = Haas(chosen.haas, 4)
    rows = []
    folder = chosen.out / "amphion"
    folder.mkdir(parents=True, exist_ok=True)
    said = [one for call in results for one in call["answers"]]
    for index, (turn, one) in enumerate(zip(turns, said, strict=True)):
        sound = np.frombuffer(one["sound"], "<i2")
        soundfile.write(folder / f"{index:02d}.wav", sound, MODEL_RATE)
        loud = len(sound) > MODEL_RATE // 2
        phone = (
            ear.transcribe(over_the_phone(sound / 32768, MODEL_RATE, None, index)) if loud else ""
        )
        wanted = facts(turn["say"])
        rows.append(
            {
                **{name: turn[name] for name in ("id", "expected", "say")},
                **{name: one[name] for name in ("heard", "answered", "read")},
                "onThePhone": phone,
                "heardRight": clean(compare(turn["expected"], one["heard"])),
                "readRight": bool(one["read"]) and clean(compare(wanted, one["read"])),
                "soundRight": bool(phone) and clean(compare(wanted, phone)),
            }
        )
    totals = {
        name: sum(row[name] for row in rows) for name in ("heardRight", "readRight", "soundRight")
    }
    save(folder / "result.json", {"turns": TURNS, **totals, "rows": rows})
    print(json.dumps({"turns": TURNS, **totals}, ensure_ascii=False))
    for row in rows:
        print(json.dumps(row, ensure_ascii=False))


if __name__ == "__main__":
    main()
