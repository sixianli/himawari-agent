import asyncio
import contextlib
import json

from ear import Ear, Listener
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

PING_SECONDS = 5
PING_PATIENCE_SECONDS = 10


class Mouth:
    def __init__(self, process: asyncio.subprocess.Process):
        self.process = process

    @classmethod
    async def open(cls, *command: str, env: dict[str, str] | None = None) -> "Mouth":
        pipe = asyncio.subprocess.PIPE
        process = await asyncio.create_subprocess_exec(*command, stdin=pipe, stdout=pipe, env=env)
        mouth = cls(process)
        await mouth.answer()
        return mouth

    async def answer(self) -> dict:
        line = await self.process.stdout.readline()
        if not line:
            raise RuntimeError(f"voice exited: {await self.process.wait()}")
        return json.loads(line)

    async def say(self, number: int, words: str) -> bytes:
        self.process.stdin.write(json.dumps({"id": number, "words": words}).encode() + b"\n")
        await self.process.stdin.drain()
        answer = await self.answer()
        return await self.process.stdout.readexactly(answer["bytes"])

    async def close(self) -> None:
        self.process.stdin.close()
        await self.process.wait()


async def carry_call(
    url: str, ticket: str, machine: dict, listeners: list[Listener], mouth: Mouth
) -> None:
    calling = connect(
        url,
        additional_headers={"Authorization": f"Bearer {ticket}"},
        max_size=2**22,
        ping_interval=PING_SECONDS,
        ping_timeout=PING_PATIENCE_SECONDS,
    )
    async with calling as server:
        asked: asyncio.Queue[dict] = asyncio.Queue()

        async def tell(message: dict) -> None:
            await server.send(json.dumps(message, ensure_ascii=False))

        async def listen() -> None:
            with contextlib.suppress(ConnectionClosed):
                async for frame in server:
                    if isinstance(frame, bytes):
                        await ear.hear(frame)
                        continue
                    message = json.loads(frame)
                    if message["type"] == "finish":
                        await ear.finish()
                    else:
                        asked.put_nowait(message)

        async def speak() -> None:
            while True:
                message = await asked.get()
                pcm = await mouth.say(message["id"], message["words"])
                await tell({"type": "speech", "id": message["id"]})
                await server.send(pcm)

        ear = Ear(listeners, tell)
        await tell({"type": "machine", **machine})
        jobs = (listen(), speak(), ear.write_down(), ear.fill_silence())
        ways = [asyncio.create_task(job) for job in jobs]
        try:
            done, _ = await asyncio.wait(ways, return_when=asyncio.FIRST_COMPLETED)
            for way in done:
                if not isinstance(way.exception(), (ConnectionClosed, type(None))):
                    way.result()
        finally:
            for way in ways:
                way.cancel()
            await asyncio.gather(*ways, return_exceptions=True)
            await ear.close()
