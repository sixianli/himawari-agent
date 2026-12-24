import argparse
import json
import time
from pathlib import Path

import numpy as np
import soundfile
from facts import compare, facts
from haas import Haas
from phone_sound import MODEL_RATE, over_the_phone
from readings import readable
from scipy.signal import resample_poly
from sounds import misread

HERE = Path(__file__).resolve().parent


def supertonic(voice: str, threads: int, model: Path):
    from supertonic import TTS

    engine = TTS(model_dir=model, auto_download=False, intra_op_num_threads=threads)
    style = engine.get_voice_style(voice_name=voice)

    def speak(text: str):
        sound, _ = engine.synthesize(text=text, voice_style=style, lang="ja", speed=1.0)
        return np.asarray(sound, np.float32).reshape(-1), engine.sample_rate

    return speak


def qwen(voice: str, threads: int, model: Path):
    import torch
    from qwen_tts import Qwen3TTSModel

    torch.set_num_threads(threads)
    engine = Qwen3TTSModel.from_pretrained(str(model), device_map="cpu", dtype=torch.float32)

    def speak(text: str):
        sounds, rate = engine.generate_custom_voice(text=text, language="Japanese", speaker=voice)
        return np.asarray(sounds[0], np.float32), rate

    return speak


def irodori(voice: str, threads: int, model: Path):
    from irodori import irodori as load

    return load(voice, threads, model)


def voxcpm(voice: str, threads: int, model: Path):
    import torch
    from voxcpm import VoxCPM

    torch.set_num_threads(threads)
    engine = VoxCPM.from_pretrained(str(model), load_denoiser=False)

    def speak(text: str):
        said = engine.generate(text=f"({voice}){text}", cfg_value=2.0, inference_timesteps=10)
        return np.asarray(said, np.float32).reshape(-1), engine.tts_model.sample_rate

    return speak


CANDIDATES = {"supertonic": supertonic, "qwen": qwen, "irodori": irodori, "voxcpm": voxcpm}


def say(chosen: argparse.Namespace) -> None:
    speak = CANDIDATES[chosen.candidate](chosen.voice, chosen.threads, chosen.model)
    speak("お電話ありがとうございます。")
    chosen.out.mkdir(parents=True, exist_ok=True)
    timings = []
    for index, sentence in enumerate(json.loads((HERE / "speaking.json").read_text())["sentences"]):
        words = readable(sentence["say"]) if chosen.readings else sentence["say"]
        started = time.perf_counter()
        sound, rate = speak(words)
        seconds = round(time.perf_counter() - started, 3)
        soundfile.write(chosen.out / f"{index:02d}.wav", sound, rate)
        timings.append({"seconds": seconds, "soundSeconds": round(len(sound) / rate, 3)})
    (chosen.out / "timings.json").write_text(json.dumps(timings) + "\n")


def listen(chosen: argparse.Namespace) -> None:
    import torch
    from transformers import pipeline

    torch.set_num_threads(chosen.threads)
    ear = pipeline("automatic-speech-recognition", model=str(chosen.model), dtype=torch.float32)
    phone_ear = Haas(chosen.phone_ear, chosen.threads)
    sentences = json.loads((HERE / "speaking.json").read_text())["sentences"]
    for folder in chosen.folders:
        answers = []
        timings = json.loads((folder / "timings.json").read_text())
        for index, (sentence, timing) in enumerate(zip(sentences, timings, strict=True)):
            sound, rate = soundfile.read(folder / f"{index:02d}.wav")
            clean = resample_poly(sound, MODEL_RATE, rate).astype(np.float32)
            heard = ear(
                {"raw": clean, "sampling_rate": MODEL_RATE},
                generate_kwargs={"language": "ja", "task": "transcribe"},
            )["text"]
            on_the_phone = phone_ear.transcribe(over_the_phone(sound, rate, None, index))
            lost = compare(facts(sentence["say"]), on_the_phone)
            wrong = misread(sentence["mustSound"], heard)
            answers.append(
                {
                    "say": sentence["say"],
                    "heard": heard,
                    "wrong": wrong,
                    "onThePhone": on_the_phone,
                    "lostOnThePhone": lost["missing"] + lost["invented"],
                    **timing,
                }
            )
        waits = sorted(answer["seconds"] for answer in answers)
        summary = {
            "voice": folder.name,
            "sentences": len(answers),
            "readRight": sum(not answer["wrong"] for answer in answers),
            "factsClearOnThePhone": sum(not answer["lostOnThePhone"] for answer in answers),
            "medianSeconds": waits[len(waits) // 2],
            "slowestTenthSeconds": waits[int(len(waits) * 0.9)],
            "secondsPerSoundSecond": round(
                sum(waits) / sum(answer["soundSeconds"] for answer in answers), 3
            ),
        }
        result = {"summary": summary, "answers": answers}
        (folder / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
        print(json.dumps(summary, ensure_ascii=False), flush=True)
        for answer in answers:
            if answer["wrong"] or answer["lostOnThePhone"]:
                print(*list(answer.values())[:5], flush=True)


def main() -> None:
    options = argparse.ArgumentParser()
    steps = options.add_subparsers(required=True)
    saying = steps.add_parser("say")
    saying.add_argument("candidate", choices=CANDIDATES)
    saying.add_argument("voice")
    saying.add_argument("--model", type=Path, required=True)
    saying.add_argument("--out", type=Path, required=True)
    saying.add_argument("--readings", action="store_true")
    saying.add_argument("--threads", type=int, default=2)
    saying.set_defaults(run=say)
    listening = steps.add_parser("listen")
    listening.add_argument("model", type=Path)
    listening.add_argument("phone_ear", type=Path)
    listening.add_argument("folders", type=Path, nargs="+")
    listening.add_argument("--threads", type=int, default=2)
    listening.set_defaults(run=listen)
    chosen = options.parse_args()
    chosen.run(chosen)


if __name__ == "__main__":
    main()
