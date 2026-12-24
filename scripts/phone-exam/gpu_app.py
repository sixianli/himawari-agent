import io
import json
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
CANDIDATES = json.loads((HERE / "candidates.json").read_text(encoding="utf-8"))
MOUTH = CANDIDATES["speaking"]["irodori"]
EAR = CANDIDATES["listening"]["cohere"]
GPU = CANDIDATES["gpu"]
MODELS = "/models"

models = modal.Volume.from_name(GPU["volume"], create_if_missing=True)
app = modal.App(GPU["app"])


def image_for(candidate: dict, engine: str) -> modal.Image:
    torch = candidate.get("torch", CANDIDATES["torch"]).split(" --")[0].split()
    return (
        modal.Image.debian_slim(python_version="3.12")
        .apt_install("libsndfile1", "ffmpeg", "git")
        .pip_install(*torch)
        .pip_install(*CANDIDATES["tools"].split())
        .pip_install(*candidate["packages"].split())
        .pip_install(GPU["clientNeeds"])
        .run_commands(f"python -c 'import google.protobuf.internal.builder, {engine}'")
        .env({"HF_HOME": f"{MODELS}/hub"})
        .add_local_dir(HERE, "/root", ignore=["**/__pycache__", "**/*.sh"])
    )


mouth_image = image_for(MOUTH, "irodori_tts.inference_runtime")
ear_image = image_for(EAR, "transformers")


def folder_of(candidate: dict) -> Path:
    return Path(MODELS, candidate["repository"], candidate["revision"])


def download(candidate: dict) -> None:
    from huggingface_hub import snapshot_download

    snapshot_download(
        candidate["repository"], revision=candidate["revision"], local_dir=folder_of(candidate)
    )


def machine(started: float) -> dict:
    import torch

    return {
        "gpuUsed": torch.cuda.get_device_name(0),
        "loadSeconds": round(time.perf_counter() - started, 1),
    }


def load_mouth(device: str):
    from irodori import irodori

    return irodori(MOUTH["voice"], 2, folder_of(MOUTH), device)


@app.function(image=mouth_image, volumes={MODELS: models}, cpu=4, memory=16384, timeout=1200)
def fetch_mouth() -> None:
    download(MOUTH)
    load_mouth("cpu")("はい。")
    models.commit()


@app.function(image=ear_image, volumes={MODELS: models}, cpu=2, memory=4096, timeout=1200)
def fetch_ear() -> None:
    download(EAR)
    models.commit()


@app.cls(
    image=mouth_image,
    gpu=list(GPU["kinds"]),
    cpu=2,
    memory=16384,
    volumes={MODELS: models},
    timeout=GPU["mouthSeconds"],
    startup_timeout=GPU["startupSeconds"],
    scaledown_window=2,
    max_containers=1,
)
class Mouth:
    @modal.enter()
    def load(self) -> None:
        started = time.perf_counter()
        self.speak = load_mouth("cuda")
        self.speak("お電話ありがとうございます。")
        self.machine = machine(started)

    @modal.method()
    def say(self, sentences: list[str]) -> dict:
        import soundfile
        import torch

        spoken = []
        for sentence in sentences:
            started = time.perf_counter()
            sound, rate = self.speak(sentence)
            seconds = round(time.perf_counter() - started, 3)
            wave = io.BytesIO()
            soundfile.write(wave, sound, rate, format="WAV")
            timing = {"seconds": seconds, "soundSeconds": round(len(sound) / rate, 3)}
            spoken.append({"timing": timing, "wave": wave.getvalue()})
        memory = round(torch.cuda.max_memory_allocated() / 2**30, 2)
        return {**self.machine, "gpuGiB": memory, "spoken": spoken}


@app.cls(
    image=ear_image,
    gpu=list(GPU["kinds"]),
    cpu=2,
    memory=16384,
    volumes={MODELS: models},
    timeout=GPU["earSeconds"],
    startup_timeout=GPU["startupSeconds"],
    scaledown_window=2,
    max_containers=1,
)
class Ear:
    @modal.enter()
    def load(self) -> None:
        import numpy
        from listening import cohere
        from phone_sound import MODEL_RATE

        started = time.perf_counter()
        self.transcribe = cohere(folder_of(EAR), 2, "cuda")
        self.transcribe(numpy.zeros(MODEL_RATE, numpy.float32))
        self.machine = machine(started)

    @modal.method()
    def hear(self, sounds: list[bytes]) -> dict:
        import numpy
        import torch

        heard = []
        for sound in sounds:
            samples = numpy.frombuffer(sound, numpy.float32)
            started = time.perf_counter()
            words = self.transcribe(samples)
            heard.append({"words": words, "seconds": time.perf_counter() - started})
        memory = round(torch.cuda.max_memory_allocated() / 2**30, 2)
        return {**self.machine, "gpuGiB": memory, "heard": heard}
