import json
import os
import socket
import statistics
import subprocess
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
FRONT = json.loads((HERE / "front.json").read_text(encoding="utf-8"))
MACHINE = FRONT["machine"]
SERVER = FRONT["server"]
SOURCE = "/opt/amphionlive"
SERVING = f"{SOURCE}/model_serving"
PYTHON = "/opt/front-env/bin/python"
WEIGHTS = "/weights"
ADDRESS = f"127.0.0.1:{SERVER['port']}"

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("git", "build-essential", "libsndfile1", "sox")
    .run_commands(
        f"git clone --filter=blob:none {FRONT['upstream']['repository']} {SOURCE}",
        f"git -C {SOURCE} checkout --quiet {FRONT['upstream']['commit']}",
        "python -m venv /opt/front-env",
        f"cd {SERVING} && grep -v 'scripts/check_env.py \"' scripts/setup_env.sh > scripts/setup_front.sh"
        " && bash scripts/setup_front.sh /opt/front-env",
        f"cd {SERVING} && AMPHIONLIVE_DOTS_SRC=third_party/dots.tts/src {PYTHON} -c"
        " 'import torch, websockets, nemo.collections.asr.modules, amphionlive1.layout'",
        f"{PYTHON} -m pip freeze | grep -E '^(numpy|websockets|huggingface_hub|PyYAML)==' > /opt/probe.txt"
        " && python -m pip install -r /opt/probe.txt",
    )
    .env({"TORCHINDUCTOR_COMPILE_THREADS": "1"})
    .add_local_file(HERE / "front.json", "/root/front.json")
    .add_local_file(HERE / "call.py", "/root/call.py")
)
app = modal.App(FRONT["app"], image=image)
weights = modal.Volume.from_name(FRONT["volume"], create_if_missing=True)


def weight_folder(name):
    entry = FRONT["weights"][name]
    return Path(WEIGHTS) / name / entry["revision"]


def server_config():
    import yaml

    config = yaml.safe_load(Path(SERVING, "config/model.yaml").read_text())
    config["encoder_path"] = str(weight_folder("encoder") / FRONT["weights"]["encoder"]["file"])
    config["dots_path"] = str(weight_folder("talker"))
    path = Path("/tmp/front-model.yaml")
    path.write_text(yaml.safe_dump(config))
    return str(path)


def server_ready():
    try:
        with urllib.request.urlopen(f"http://{ADDRESS}/healthz", timeout=5) as reply:
            return reply.status == 200
    except (urllib.error.URLError, OSError):
        return False


def server_status():
    with urllib.request.urlopen(f"http://{ADDRESS}/status", timeout=10) as reply:
        return json.load(reply)


def gpu_facts():
    fields = "name,driver_version,memory.used,memory.total"
    line = subprocess.run(
        ["nvidia-smi", f"--query-gpu={fields}", "--format=csv,noheader"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    return dict(zip(fields.split(","), (part.strip() for part in line.split(",")), strict=True))


def link_seconds(target, times=7):
    taken = []
    address = socket.getaddrinfo(target["host"], target["port"], type=socket.SOCK_STREAM)[0]
    for _ in range(times):
        with socket.socket(address[0], socket.SOCK_STREAM) as link:
            link.settimeout(5)
            began = time.monotonic()
            link.connect(address[4])
            taken.append(time.monotonic() - began)
    return round(statistics.median(taken), 4)


@app.function(volumes={WEIGHTS: weights}, timeout=3600, cpu=2, memory=4096)
def fetch_weights():
    from huggingface_hub import hf_hub_download, snapshot_download

    for name, entry in FRONT["weights"].items():
        folder = weight_folder(name)
        if (folder / ".complete").exists():
            continue
        if "file" in entry:
            hf_hub_download(
                entry["repository"], entry["file"], revision=entry["revision"], local_dir=folder
            )
        else:
            snapshot_download(entry["repository"], revision=entry["revision"], local_dir=folder)
        (folder / ".complete").touch()
        weights.commit()
    return {name: str(weight_folder(name)) for name in FRONT["weights"]}


@app.cls(
    gpu=MACHINE["gpu"],
    cpu=MACHINE["cpu"],
    memory=MACHINE["memoryMiB"],
    region=MACHINE["region"],
    volumes={WEIGHTS: weights},
    max_containers=1,
    scaledown_window=MACHINE["scaledownSeconds"],
    startup_timeout=MACHINE["startupSeconds"],
    timeout=MACHINE["callSeconds"],
    enable_memory_snapshot=True,
    experimental_options={"enable_gpu_snapshot": True},
)
class VoiceFront:
    @modal.enter(snap=True)
    def load(self):
        began = time.time()
        self.server = subprocess.Popen(
            [
                PYTHON,
                "-W",
                "ignore",
                "-m",
                "amphionlive1.batched_server",
                "--checkpoint",
                str(weight_folder("checkpoint")),
                "--config",
                server_config(),
                "--port",
                str(SERVER["port"]),
                *SERVER["flags"],
            ],
            cwd=SERVING,
        )
        while not server_ready():
            if self.server.poll() is not None:
                raise RuntimeError(f"voice front exited while loading: {self.server.returncode}")
            time.sleep(0.5)
        loaded = time.time()
        self.speak_once()
        self.snapshot = {
            "id": uuid.uuid4().hex,
            "takenAt": time.time(),
            "loadSeconds": round(loaded - began, 1),
            "warmSeconds": round(time.time() - loaded, 1),
        }

    def speak_once(self):
        import asyncio
        import wave

        from call import run_call

        with wave.open(f"{SERVING}/voices/ts004-reference.wav") as clip:
            words = clip.readframes(clip.getnframes())
        case = {"id": "warm", "steps": [{"say": "warm", "when": "quiet", "afterSeconds": 0.5}]}
        pace = {
            "seed": 0,
            "readySeconds": 120,
            "callSeconds": 60,
            "stepSeconds": 30,
            "noReplySeconds": 8,
            "tailSeconds": 1,
            "pauseInsideReplySeconds": 0.8,
            "playerPrebufferSeconds": 0,
            "roomNoiseDbfs": -62,
            "loudDbfs": -45,
            "bridgeSeconds": 0.3,
        }
        asyncio.run(run_call(f"ws://{ADDRESS}", FRONT["session"], case, {"warm": words}, pace))

    @modal.enter(snap=False)
    def wake(self):
        while not server_ready():
            if self.server.poll() is not None:
                raise RuntimeError(
                    f"voice front did not survive the snapshot: {self.server.returncode}"
                )
            time.sleep(0.05)
        self.awake_at = time.time()

    def facts(self):
        return {
            "snapshot": self.snapshot,
            "awakeAt": self.awake_at,
            "place": {
                name: os.environ.get(name) for name in ("MODAL_REGION", "MODAL_CLOUD_PROVIDER")
            },
            "gpu": gpu_facts(),
        }

    @modal.method()
    def connect(self, opened):
        import asyncio

        import modal.experimental

        from call import open_call

        async def open_once():
            line = open_call(f"ws://{ADDRESS}", FRONT["session"], MACHINE["callSeconds"])
            async with line as (socket, ready, _):
                await opened.put.aio(ready["model"])
                await socket.send(json.dumps({"type": "session.end"}))

        asyncio.run(open_once())
        facts = self.facts()
        modal.experimental.stop_fetching_inputs()
        return facts

    @modal.method()
    def talk(self, case, speech, pace):
        import asyncio

        from call import run_call

        return asyncio.run(run_call(f"ws://{ADDRESS}", FRONT["session"], case, speech, pace))

    @modal.method()
    def describe(self):
        links = [{**target, "seconds": link_seconds(target)} for target in FRONT["link"]]
        return {**self.facts(), "links": links, "status": server_status()}

    @modal.method()
    def leave(self):
        import modal.experimental

        modal.experimental.stop_fetching_inputs()

    @modal.exit()
    def stop(self):
        self.server.terminate()
