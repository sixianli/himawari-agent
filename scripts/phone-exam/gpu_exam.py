import argparse
import json
from decimal import Decimal
from pathlib import Path

import modal
from credit import most_it_can_cost, refusal
from gpu_app import GPU, Ear, Mouth, app, fetch_ear, fetch_mouth
from listening import answer, phone_clips, summary
from readings import readable
from recordings import fetch

HERE = Path(__file__).resolve().parent


def stop_if_it_would_cost(kind: str, cpus: int, memory_gib: int, seconds: int) -> None:
    billing = modal.Workspace.from_context().billing
    month = billing.summary()
    planned = most_it_can_cost(dict(billing.rates()), kind, cpus, memory_gib, seconds)
    used, billed = Decimal(month.metered_cost), Decimal(month.billed_cost)
    print(f"本月已用 {used:.2f} 美元，自付 {billed:.2f}，这次最多 {planned:.2f}", flush=True)
    refused = refusal(used, planned, billed, Decimal(str(GPU["monthlyCapUsd"])))
    if refused:
        raise SystemExit(refused)


def save(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def keep_the_voice(said: dict, folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for index, sentence in enumerate(said["spoken"]):
        (folder / f"{index:02d}.wav").write_bytes(sentence["wave"])
    save(folder / "timings.json", [sentence["timing"] for sentence in said["spoken"]])
    save(folder / "machine.json", {**GPU, **{k: said[k] for k in ("loadSeconds", "gpuGiB")}})


def main() -> None:
    options = argparse.ArgumentParser()
    options.add_argument("--clips", type=Path, required=True)
    options.add_argument("--out", type=Path, required=True)
    chosen = options.parse_args()
    seconds = GPU["mouthSeconds"] + GPU["earSeconds"] + 2 * GPU["startupSeconds"]
    stop_if_it_would_cost(GPU["kind"], 2, 16, seconds)
    sentences = json.loads((HERE / "speaking.json").read_text(encoding="utf-8"))["sentences"]
    clips = list(phone_clips(chosen.clips, fetch(chosen.clips)))
    with modal.enable_output(), app.run():
        fetch_mouth.remote()
        fetch_ear.remote()
        said = Mouth().say.remote([readable(sentence["say"]) for sentence in sentences])
        keep_the_voice(said, chosen.out / "irodori-gpu")
        heard = Ear().hear.remote([sound.tobytes() for _, _, sound in clips])
    answers = [
        answer(clip, quality, one["words"], one["seconds"])
        for (clip, quality, _), one in zip(clips, heard["heard"], strict=True)
    ]
    machine = {**GPU, **{k: heard[k] for k in ("loadSeconds", "gpuGiB")}}
    result = {"candidate": "cohere-gpu", "machine": machine, "summary": summary(answers)}
    save(chosen.out / "cohere-gpu.json", {**result, "answers": answers})
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
