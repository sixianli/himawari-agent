import argparse
import json
import time
import zlib
from pathlib import Path

import numpy as np
import soundfile
from facts import compare
from haas import Haas
from phone_sound import MODEL_RATE, over_the_phone
from recordings import fetch

QUALITIES = {"quiet": None, "noisy": 10.0}
TURN_EDGE_SECONDS = 0.5


def haas(folder: Path, threads: int):
    model = Haas(folder, threads)
    return model.transcribe


def qwen(folder: Path, threads: int):
    import torch
    from qwen_asr import Qwen3ASRModel

    torch.set_num_threads(threads)
    model = Qwen3ASRModel.from_pretrained(
        str(folder), dtype=torch.float32, device_map="cpu", max_new_tokens=200
    )
    return lambda sound: model.transcribe(audio=(sound, MODEL_RATE), language="Japanese")[0].text


def kotoba(folder: Path, threads: int):
    import torch
    from transformers import pipeline

    torch.set_num_threads(threads)
    model = pipeline("automatic-speech-recognition", model=str(folder), dtype=torch.float32)
    ask = {"language": "japanese", "task": "transcribe"}
    return lambda sound: model({"raw": sound, "sampling_rate": MODEL_RATE}, generate_kwargs=ask)[
        "text"
    ]


def cohere(folder: Path, threads: int, device: str = "cpu"):
    import torch
    from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

    torch.set_num_threads(threads)
    processor = AutoProcessor.from_pretrained(folder)
    dtype = torch.float32 if device == "cpu" else torch.bfloat16
    model = AutoModelForSpeechSeq2Seq.from_pretrained(folder, dtype=dtype).to(device)

    def transcribe(sound: np.ndarray) -> str:
        asked = processor.apply_transcription_request(sound, language="ja")
        asked = asked.to(device, dtype=model.dtype)
        said = model.generate(**asked)
        parts = asked["audio_chunk_index"]
        return processor.decode(said, skip_special_tokens=True, audio_chunk_index=parts)[0]

    return transcribe


CANDIDATES = {"haas": haas, "qwen": qwen, "kotoba": kotoba, "cohere": cohere}


def phone_clips(folder: Path, clips: list[dict]):
    for clip in clips:
        sound, rate = soundfile.read(folder / f"{clip['id']}.wav")
        sound = np.pad(sound, int(rate * TURN_EDGE_SECONDS))
        for quality, noise in QUALITIES.items():
            yield clip, quality, over_the_phone(sound, rate, noise, zlib.crc32(clip["id"].encode()))


def answer(clip: dict, quality: str, heard: str, seconds: float) -> dict:
    return {
        "id": clip["id"],
        "source": clip["source"],
        "quality": quality,
        "expected": clip["expected"],
        "heard": heard,
        "seconds": round(seconds, 3),
        **compare(clip["expected"], heard),
    }


def summary(answers: list[dict]) -> list[dict]:
    rows = []
    for quality in QUALITIES:
        for source in sorted({answer["source"] for answer in answers}):
            mine = [
                answer
                for answer in answers
                if answer["quality"] == quality and answer["source"] == source
            ]
            facts = sum(len(answer["expected"]) for answer in mine)
            missing = sum(len(answer["missing"]) for answer in mine)
            waits = sorted(answer["seconds"] for answer in mine)
            rows.append(
                {
                    "quality": quality,
                    "source": source,
                    "clips": len(mine),
                    "clipsRight": sum(not (a["missing"] or a["invented"]) for a in mine),
                    "facts": facts,
                    "factsHeard": facts - missing,
                    "clipsWithWrongNumber": sum(bool(a["invented"]) for a in mine),
                    "medianSeconds": waits[len(waits) // 2],
                    "slowestTenthSeconds": waits[int(len(waits) * 0.9)],
                }
            )
    return rows


def main() -> None:
    options = argparse.ArgumentParser()
    options.add_argument("candidate", choices=CANDIDATES)
    options.add_argument("model", type=Path)
    options.add_argument("--clips", type=Path, required=True)
    options.add_argument("--out", type=Path, required=True)
    options.add_argument("--threads", type=int, default=2)
    chosen = options.parse_args()
    clips = fetch(chosen.clips)
    transcribe = CANDIDATES[chosen.candidate](chosen.model, chosen.threads)
    answers = []
    for clip, quality, sound in phone_clips(chosen.clips, clips):
        started = time.perf_counter()
        heard = transcribe(sound)
        answers.append(answer(clip, quality, heard, time.perf_counter() - started))
    result = {"candidate": chosen.candidate, "summary": summary(answers), "answers": answers}
    chosen.out.parent.mkdir(parents=True, exist_ok=True)
    chosen.out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(result["summary"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
