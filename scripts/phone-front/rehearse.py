import asyncio
import json
import statistics
import time

from ear import BYTES_PER_SECOND, Listener
from front import Mouth, carry_call
from websockets.asyncio.server import serve

FRAME_SECONDS = 0.02
FRAME_BYTES = int(FRAME_SECONDS * BYTES_PER_SECOND)
SILENCE_BETWEEN_SECONDS = 1.5
PATIENCE_SECONDS = 20


def spread(seconds: list[float]) -> dict:
    ordered = sorted(seconds)
    return {
        "median": round(statistics.median(ordered), 3),
        "slowestTenth": round(ordered[int(len(ordered) * 0.9)], 3),
        "slowest": round(ordered[-1], 3),
    }


class Rehearsal:
    def __init__(self, server, sentences: list[str]):
        self.server = server
        self.sentences = sentences
        self.quiet_at: list[float] = []
        self.words: list[dict] = []
        self.spoken: list[dict] = []
        self.asked: dict[int, float] = {}
        self.arriving = 0

    async def take_messages(self) -> None:
        async for frame in self.server:
            now = time.monotonic()
            if isinstance(frame, bytes):
                seconds = now - self.asked[self.arriving]
                sound_seconds = len(frame) / BYTES_PER_SECOND
                self.spoken.append({"seconds": seconds, "soundSeconds": sound_seconds})
                continue
            message = json.loads(frame)
            if message["type"] == "quiet":
                self.quiet_at.append(now)
            if message["type"] == "words":
                waited = now - self.quiet_at[len(self.words)]
                self.words.append({**message, "seconds": waited})
            if message["type"] == "speech":
                self.arriving = message["id"]

    async def play(self, pcm: bytes) -> None:
        silence = bytes(int(SILENCE_BETWEEN_SECONDS * BYTES_PER_SECOND))
        started = time.monotonic()
        sound = pcm + silence
        for index, place in enumerate(range(0, len(sound), FRAME_BYTES)):
            await asyncio.sleep(max(0, started + index * FRAME_SECONDS - time.monotonic()))
            await self.server.send(sound[place : place + FRAME_BYTES])

    async def run(self, clips: list[bytes]) -> dict:
        taking = asyncio.create_task(self.take_messages())
        heard = []
        for number, pcm in enumerate(clips):
            before = len(self.words)
            if number < len(self.sentences):
                self.asked[number] = time.monotonic()
                say = {"type": "say", "id": number, "words": self.sentences[number]}
                await self.server.send(json.dumps(say))
            await self.play(pcm)
            async with asyncio.timeout(PATIENCE_SECONDS):
                while len(self.words) < len(self.quiet_at):
                    await asyncio.sleep(FRAME_SECONDS)
            heard.append(self.words[before:])
        taking.cancel()
        return {
            "quietToWords": spread([one["seconds"] for one in self.words]),
            "sayToSound": spread([one["seconds"] for one in self.spoken]),
            "askedAgain": sum(not one["sure"] for one in self.words),
            "heard": heard,
            "spoken": self.spoken,
        }


async def rehearse(
    clips: list[bytes], sentences: list[str], listeners: list[Listener], mouth: Mouth
) -> dict:
    results: list[dict] = []

    async def on_call(server) -> None:
        results.append(await Rehearsal(server, sentences).run(clips))

    async with serve(on_call, "127.0.0.1", 0, max_size=2**22) as listening:
        port = listening.sockets[0].getsockname()[1]
        await carry_call(f"ws://127.0.0.1:{port}", "rehearsal", {}, listeners, mouth)
    if not results:
        raise RuntimeError("the rehearsal broke off")
    return results[0]
