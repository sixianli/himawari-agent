import json
import os
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
EXAM = HERE.parent / "phone-exam" if (HERE.parent / "phone-exam").exists() else HERE
sys.path.insert(0, str(EXAM))
CANDIDATES = json.loads((EXAM / "candidates.json").read_text(encoding="utf-8"))
FRONT = json.loads((HERE / "phone-front.json").read_text(encoding="utf-8"))
MOUTH = CANDIDATES["speaking"]["irodori"]
EAR = CANDIDATES["listening"]["cohere"]
SECOND_EAR = CANDIDATES["listening"]["haas"]
MODELS = "/models"
MOUTH_PYTHON = "/mouth/bin/python"

models = modal.Volume.from_name(FRONT["volume"], create_if_missing=True)
app = modal.App(FRONT["app"])


def torch_of(candidate: dict) -> list[str]:
    return candidate.get("torch", CANDIDATES["torch"]).split(" --")[0].split()


def mouth_installs() -> list[str]:
    steps = (torch_of(MOUTH), CANDIDATES["tools"].split(), MOUTH["packages"].split())
    return [
        " ".join(["/mouth/bin/pip install --no-cache-dir", *(f"'{need}'" for need in needs)])
        for needs in steps
    ]


image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("libsndfile1", "ffmpeg", "git")
    .run_commands(
        "python -m venv /mouth",
        *mouth_installs(),
        f"{MOUTH_PYTHON} -c 'import irodori_tts.inference_runtime'",
    )
    .pip_install(*torch_of(EAR))
    .pip_install(
        "numpy==2.5.5",
        "scipy==1.18.1",
        "soundfile",
        "onnxruntime==1.32.0",
        *EAR["packages"].split(),
        FRONT["packages"],
    )
    .run_commands(
        "python -c 'import google.protobuf.internal.builder, transformers, pipecat.audio.vad.silero'"
    )
    .env({"HF_HOME": f"{MODELS}/hub"})
    .add_local_dir(EXAM, "/root", ignore=["**/__pycache__", "**/*.sh"])
    .add_local_dir(HERE, "/root", ignore=["**/__pycache__"])
)


def folder_of(candidate: dict) -> Path:
    return Path(MODELS, candidate["repository"], candidate["revision"])


def machine_with(card: str) -> dict:
    prices = [price for name, price in FRONT["gpu"].items() if name in card]
    if len(prices) != 1:
        raise RuntimeError(f"no price for {card}")
    return {
        "gpu": prices[0].removeprefix("gpu_hour_cost_").upper(),
        "cpu": FRONT["cpu"],
        "memoryMiB": FRONT["memoryMiB"],
        "regionMultiplier": 1,
        "idleSeconds": FRONT["scaledownSeconds"],
    }


async def open_mouth(device: str):
    from front import Mouth

    here = str(Path(__file__).resolve().parent)
    arguments = (f"{here}/mouth.py", str(folder_of(MOUTH)), MOUTH["voice"], device, "2")
    return await Mouth.open(MOUTH_PYTHON, *arguments, env={**os.environ, "PYTHONPATH": here})


@app.function(image=image, volumes={MODELS: models}, cpu=4, memory=16384, timeout=1800)
async def fetch_models() -> None:
    from huggingface_hub import snapshot_download

    for candidate in (MOUTH, EAR, SECOND_EAR):
        snapshot_download(
            candidate["repository"], revision=candidate["revision"], local_dir=folder_of(candidate)
        )
    mouth = await open_mouth("cpu")
    await mouth.close()
    models.commit()


@app.cls(
    image=image,
    gpu=list(FRONT["gpu"]),
    cpu=FRONT["cpu"],
    memory=FRONT["memoryMiB"],
    volumes={MODELS: models},
    timeout=FRONT["callSeconds"],
    startup_timeout=FRONT["startupSeconds"],
    scaledown_window=FRONT["scaledownSeconds"],
    max_containers=1,
)
class PhoneFront:
    @modal.enter()
    async def load(self) -> None:
        import asyncio

        started = time.perf_counter()
        opening = asyncio.create_task(open_mouth("cuda"))
        self.listeners = await asyncio.to_thread(self.load_ears)
        self.mouth = await opening
        self.load_seconds = round(time.perf_counter() - started, 1)

    def load_ears(self) -> list:
        import numpy
        from haas import Haas
        from listening import cohere
        from phone_sound import MODEL_RATE

        listeners = [
            cohere(folder_of(EAR), 2, "cuda"),
            Haas(folder_of(SECOND_EAR) / SECOND_EAR["folder"], 2).transcribe,
        ]
        for listen in listeners:
            listen(numpy.zeros(MODEL_RATE, numpy.float32))
        return listeners

    @modal.method()
    async def rehearse(self, clips: list[bytes], sentences: list[str]) -> dict:
        import torch
        from rehearse import rehearse

        result = await rehearse(clips, sentences, self.listeners, self.mouth)
        free, total = torch.cuda.mem_get_info()
        return {
            "gpuUsed": torch.cuda.get_device_name(0),
            "gpuMiB": (total - free) // 2**20,
            "loadSeconds": self.load_seconds,
            **result,
        }

    @modal.method()
    async def serve(self, url: str, ticket: str) -> None:
        import torch
        from front import carry_call

        machine = machine_with(torch.cuda.get_device_name(0))
        await carry_call(url, ticket, machine, self.listeners, self.mouth)

    @modal.exit()
    async def leave(self) -> None:
        await self.mouth.close()
