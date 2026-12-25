import argparse
import json
from decimal import Decimal
from pathlib import Path

import modal
from credit import most_it_can_cost, refusal
from listening import phone_clips
from phone_app import EXAM, FRONT, PhoneFront, app, fetch_models
from phone_sound import as_pcm
from recordings import fetch


def stop_if_it_would_cost() -> None:
    billing = modal.Workspace.from_context().billing
    month = billing.summary()
    seconds = FRONT["startupSeconds"] + FRONT["rehearseSeconds"]
    machine = {"cpu": FRONT["cpu"], "gib": FRONT["memoryMiB"] // 1024}
    rates = dict(billing.rates())
    planned = most_it_can_cost(rates, list(FRONT["gpu"].values()), seconds, **machine)
    used, billed = Decimal(month.metered_cost), Decimal(month.billed_cost)
    print(f"本月已用 {used:.2f} 美元，自付 {billed:.2f}，这次最多 {planned:.2f}", flush=True)
    refused = refusal(used, planned, billed, Decimal(str(FRONT["monthlyCapUsd"])))
    if refused:
        raise SystemExit(refused)


def main() -> None:
    options = argparse.ArgumentParser()
    options.add_argument("--clips", type=Path, required=True)
    options.add_argument("--out", type=Path, required=True)
    chosen = options.parse_args()
    stop_if_it_would_cost()
    rehearsal = FRONT["rehearsal"]
    wanted = fetch(chosen.clips)
    every = max(1, len(wanted) // rehearsal["clips"])
    clips = [
        (clip, sound)
        for clip, quality, sound in phone_clips(chosen.clips, wanted[::every])
        if quality == rehearsal["noise"]
    ][: rehearsal["clips"]]
    speaking = EXAM / "speaking.json"
    sentences = [one["say"] for one in json.loads(speaking.read_text())["sentences"]]
    longest = sum(FRONT[wait] for wait in ("waitForGpuSeconds", "startupSeconds"))
    with modal.enable_output(), app.run():
        fetch_models.remote()
        print("模型都放好了，开始等显卡", flush=True)
        work = PhoneFront().rehearse.spawn([as_pcm(sound) for _, sound in clips], sentences)
        try:
            result = work.get(timeout=longest + FRONT["rehearseSeconds"])
        except TimeoutError:
            raise SystemExit("等不到显卡，这次不排练了") from None
    result["expected"] = [clip["expected"] for clip, _ in clips]
    chosen.out.mkdir(parents=True, exist_ok=True)
    written = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    (chosen.out / "phone-front.json").write_text(written, encoding="utf-8")
    kept = ("gpuUsed", "gpuMiB", "loadSeconds", "quietToWords", "sayToSound", "askedAgain")
    print(json.dumps({name: result[name] for name in kept}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
