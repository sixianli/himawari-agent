import json
import os
import socket
import statistics
import subprocess
import time
import traceback
import urllib.error
import urllib.request
import uuid
from pathlib import Path

import modal
import modal.experimental

HERE = Path(__file__).resolve().parent
FRONT = json.loads((HERE / "front.json").read_text(encoding="utf-8"))
MACHINE = FRONT["machine"]
PLACES = {place["className"]: place for place in MACHINE["places"]}
SERVER = FRONT["server"]
SOURCE = "/opt/amphionlive"
SERVING = f"{SOURCE}/model_serving"
PYTHON = "/opt/front-env/bin/python"
WEIGHTS = "/weights"
WARM_WORDS = "/opt/warm-words.pcm"
ADDRESS = f"127.0.0.1:{SERVER['port']}"
DOOR = "/tmp/front-door"

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("git", "build-essential", "libsndfile1", "sox")
    .add_local_file(HERE / "warm_words.py", "/opt/warm_words.py", copy=True)
    .run_commands(
        f"git clone --filter=blob:none {FRONT['upstream']['repository']} {SOURCE}",
        f"git -C {SOURCE} checkout --quiet {FRONT['upstream']['commit']}",
        "python -m venv /opt/front-env",
        f"cd {SERVING} && grep -v 'scripts/check_env.py \"' scripts/setup_env.sh > scripts/setup_front.sh"
        " && bash scripts/setup_front.sh /opt/front-env",
        f"cd {SERVING} && AMPHIONLIVE_DOTS_SRC=third_party/dots.tts/src {PYTHON} -c"
        " 'import torch, websockets, nemo.collections.asr.modules, amphionlive1.layout'",
        f"{PYTHON} /opt/warm_words.py {SERVING}/voices/ts004-reference.wav {WARM_WORDS}",
        f"{PYTHON} -m pip freeze | grep -E '^(numpy|websockets|huggingface_hub|PyYAML)==' > /opt/probe.txt"
        " && python -m pip install -r /opt/probe.txt",
    )
    .env({"TORCHINDUCTOR_COMPILE_THREADS": "1"})
    .add_local_file(HERE / "front.json", "/root/front.json")
    .add_local_file(HERE / "front_server.py", "/root/front_server.py")
    .add_local_file(HERE / "call.py", "/root/call.py")
    .add_local_file(HERE / "line.py", "/root/line.py")
)
WARM_PACE = {
    "seed": 0,
    "readySeconds": 120,
    "callSeconds": 60,
    "stepSeconds": 30,
    "noReplySeconds": 8,
    "tailSeconds": 1,
    "roomNoiseDbfs": -62,
    "loudDbfs": -45,
    "bridgeSeconds": 0.3,
}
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


def warm_words():
    return Path(WARM_WORDS).read_bytes()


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


@app.function(volumes={WEIGHTS: weights}, timeout=300, cpu=1, memory=2048)
def rehearse():
    import numpy as np
    from call import MIC_RATE, loud_spans

    words = np.frombuffer(warm_words(), dtype="<i2")
    spans = loud_spans(words, MIC_RATE, WARM_PACE["loudDbfs"], WARM_PACE["bridgeSeconds"])
    if not spans:
        raise RuntimeError("warm-up speech is silent")
    missing = [
        name for name in FRONT["weights"] if not (weight_folder(name) / ".complete").exists()
    ]
    if missing:
        raise RuntimeError(f"weights are not downloaded: {missing}")
    return {"warmWordsSeconds": round(len(words) / MIC_RATE, 1), "config": server_config()}


class Front:
    @modal.enter(snap=True)
    def load(self):
        self.failure = None
        try:
            self.start_server()
        except Exception:
            self.failure = traceback.format_exc()
            print(self.failure, flush=True)

    def start_server(self):
        from front_server import ask_to_give_back

        began = time.time()
        self.server = subprocess.Popen(
            [
                PYTHON,
                "-W",
                "ignore",
                str(HERE / "front_server.py"),
                DOOR,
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
        self.wait_for_server(0.5)
        loaded = time.time()
        self.speak_once()
        self.memory = ask_to_give_back(DOOR, MACHINE["readySeconds"])
        self.snapshot = {
            "id": uuid.uuid4().hex,
            "takenAt": time.time(),
            "loadSeconds": round(loaded - began, 1),
            "warmSeconds": round(time.time() - loaded, 1),
        }

    def wait_for_server(self, every):
        while not server_ready():
            if self.server.poll() is not None:
                raise RuntimeError(f"voice front exited: {self.server.returncode}")
            time.sleep(every)

    def speak_once(self):
        import asyncio

        from call import run_call

        case = {"id": "warm", "steps": [{"say": "warm", "when": "quiet", "afterSeconds": 0.5}]}
        speech = {"warm": warm_words()}
        asyncio.run(run_call(f"ws://{ADDRESS}", FRONT["session"], case, speech, WARM_PACE))

    @modal.enter(snap=False)
    def wake(self):
        from line import Stay

        self.stay = Stay(MACHINE["unwantedSeconds"], modal.experimental.stop_fetching_inputs)
        if self.failure:
            return
        try:
            self.wait_for_server(0.05)
        except Exception:
            self.failure = traceback.format_exc()
        self.awake_at = time.time()

    def must_be_up(self):
        if self.failure:
            raise RuntimeError(self.failure)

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
    def connect(self, opened, number):
        import asyncio

        from call import open_call

        self.must_be_up()

        async def open_once():
            line = open_call(f"ws://{ADDRESS}", FRONT["session"], MACHINE["readySeconds"])
            async with line as (socket, ready, _):
                await opened.put.aio({"number": number, "model": ready["model"]})
                await socket.send(json.dumps({"type": "session.end"}))

        asyncio.run(open_once())
        facts = self.facts()
        modal.experimental.stop_fetching_inputs()
        return facts

    @modal.method()
    def serve(self, url, ticket):
        self.stay.carry(lambda: self.carry(url, ticket))

    def carry(self, url, ticket):
        import asyncio

        from line import carry_call

        self.must_be_up()
        machine = {
            "gpu": MACHINE["gpu"],
            "cpu": MACHINE["cpu"],
            "memoryMiB": MACHINE["memoryMiB"],
            "regionMultiplier": PLACES[type(self).__name__]["regionMultiplier"],
            "idleSeconds": MACHINE["scaledownSeconds"],
        }
        asyncio.run(carry_call(url, ticket, f"ws://{ADDRESS}", machine, MACHINE["readySeconds"]))

    @modal.method()
    def talk(self, case, speech, pace):
        import asyncio

        from call import run_call

        self.must_be_up()
        session = FRONT["session"]
        session = {**session, "decode": {**session["decode"], **case.get("decode", {})}}
        return asyncio.run(run_call(f"ws://{ADDRESS}", session, case, speech, pace))

    @modal.method()
    def describe(self):
        self.must_be_up()
        links = [{**target, "seconds": link_seconds(target)} for target in FRONT["link"]]
        return {
            **self.facts(),
            "memory": self.memory,
            "links": links,
            "status": server_status(),
        }

    @modal.method()
    def leave(self):
        modal.experimental.stop_fetching_inputs()

    @modal.exit()
    def stop(self):
        self.server.terminate()


def rented(front):
    place = PLACES[front.__name__]
    if "near" in place:
        front = modal.experimental.localized(**place["near"])(front)
    return app.cls(
        gpu=MACHINE["gpu"],
        cpu=MACHINE["cpu"],
        memory=MACHINE["memoryMiB"],
        region=place.get("region"),
        volumes={WEIGHTS: weights},
        max_containers=1,
        scaledown_window=MACHINE["scaledownSeconds"],
        startup_timeout=MACHINE["startupSeconds"],
        timeout=MACHINE["callSeconds"],
        enable_memory_snapshot=True,
        experimental_options={"enable_gpu_snapshot": True},
    )(front)


@rented
class VoiceFront(Front):
    pass


@rented
class VoiceFrontFar(Front):
    pass
