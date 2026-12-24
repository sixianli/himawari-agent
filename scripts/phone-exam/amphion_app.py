import json
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
FRONT_FOLDER = HERE.parent / "voice-front"
if FRONT_FOLDER.is_dir():
    sys.path.insert(0, str(FRONT_FOLDER))

import front_app
import modal

FRONT = front_app.FRONT
MACHINE = FRONT["machine"]
SESSION = {**FRONT["session"], "prompt_language": "en"}
IN_JAPANESE = {"--asr-language": "ja-JP", "--prompt-language": "en"}
WEIGHTS = modal.Volume.from_name(FRONT["volume"])
STARTUP_SECONDS = 900
CALLS_SECONDS = 900

image = front_app.image.add_local_file(front_app.__file__, "/root/front_app.py")
app = modal.App("himawari-phone-exam-amphion", image=image)


def flags() -> list[str]:
    chosen = list(FRONT["server"]["flags"])
    for name, value in IN_JAPANESE.items():
        chosen[chosen.index(name) + 1] = value
    return chosen


@app.function(cpu=1, memory=2048, timeout=300)
def languages() -> str:
    found = subprocess.run(
        ["grep", "-rnE", "asr.language|prompt.language|PROMPT_LANG|ja-JP", "--include=*.py", "."],
        cwd=front_app.SERVING,
        capture_output=True,
        text=True,
        check=False,
    )
    return "\n".join(line[:220] for line in found.stdout.splitlines()[:120])


async def read_out(address: str, turns: list[dict]) -> dict:
    import asyncio

    import numpy as np
    from call import FRAME_SECONDS, MIC_RATE, Microphone, downsample, open_call

    async with open_call(address, SESSION, 120) as (socket, ready, _):
        rate = ready["output_sample_rate"]
        mic = Microphone(-62, 402)
        state = {"said": [], "events": [], "until": 0.0, "speaking": 0.0}

        async def talk():
            began = time.monotonic()
            for tick in range(1, 100_000):
                await asyncio.sleep(max(0.0, began + tick * FRAME_SECONDS - time.monotonic()))
                await socket.send(mic.frame())

        async def listen():
            async for message in socket:
                now = time.monotonic()
                if isinstance(message, bytes):
                    sound = np.frombuffer(message, dtype="<i2")
                    state["said"].append(sound)
                    state["until"] = max(state["until"], now) + len(sound) / rate
                else:
                    state["events"].append({"t": now, **json.loads(message)})

        async def settle(since: float, no_answer: float, quiet: float, patience: float):
            while (now := time.monotonic()) - since < patience:
                answered = state["until"] > since
                last = state["until"] if answered else since
                if now - last > (quiet if answered else no_answer):
                    return
                await asyncio.sleep(0.04)

        tasks = [asyncio.create_task(talk()), asyncio.create_task(listen())]
        answers = []
        for turn in turns:
            state["events"].clear()
            clip = np.frombuffer(turn["clip"], dtype="<i2")
            mic.say(clip)
            await asyncio.sleep(len(clip) / MIC_RATE)
            await settle(time.monotonic(), 3.0, 1.0, 12.0)
            heard = list(state["events"])
            state["events"].clear()
            state["said"].clear()
            asked = time.monotonic()
            words = f"result done\n{turn['say']}"
            message = {"type": "input.text", "role": "tool", "text": words}
            await socket.send(json.dumps(message, ensure_ascii=False))
            await settle(asked, 6.0, 1.5, 25.0)
            sound = np.concatenate([np.zeros(1, "<i2"), *state["said"]])
            answers.append(
                {
                    "id": turn["id"],
                    "heard": "".join(
                        e["text"] for e in heard if e["type"] == "user.text" and e["final"]
                    ),
                    "answered": "".join(e["delta"] for e in heard if e["type"] == "reply.text"),
                    "read": "".join(
                        e["delta"] for e in state["events"] if e["type"] == "reply.text"
                    ),
                    "sound": downsample(sound, rate // MIC_RATE).tobytes(),
                }
            )
        for task in tasks:
            task.cancel()
        await socket.send(json.dumps({"type": "session.end"}))
        return {"voice": ready.get("voice"), "answers": answers}


@app.cls(
    gpu=MACHINE["gpu"],
    cpu=MACHINE["cpu"],
    memory=MACHINE["memoryMiB"],
    volumes={front_app.WEIGHTS: WEIGHTS.with_mount_options(read_only=True)},
    max_containers=1,
    scaledown_window=2,
    startup_timeout=STARTUP_SECONDS,
    timeout=CALLS_SECONDS,
)
class JapaneseFront:
    @modal.enter()
    def load(self) -> None:
        self.server = subprocess.Popen(
            [
                front_app.PYTHON,
                "-W",
                "ignore",
                "-m",
                "amphionlive1.batched_server",
                "--checkpoint",
                str(front_app.weight_folder("checkpoint")),
                "--config",
                front_app.server_config(),
                "--port",
                str(FRONT["server"]["port"]),
                *flags(),
            ],
            cwd=front_app.SERVING,
        )
        while not front_app.server_ready():
            if self.server.poll() is not None:
                raise RuntimeError(f"AmphionLive exited while loading: {self.server.returncode}")
            time.sleep(0.5)

    @modal.method()
    def calls(self, calls: list[list[dict]]) -> list[dict]:
        import asyncio

        return [asyncio.run(read_out(f"ws://{front_app.ADDRESS}", turns)) for turns in calls]

    @modal.exit()
    def stop(self) -> None:
        self.server.terminate()
