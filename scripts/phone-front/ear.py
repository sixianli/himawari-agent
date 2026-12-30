import asyncio
import time
from collections.abc import Awaitable, Callable

import numpy as np
from facts import heard_clearly
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams, VADState

RATE = 16000
BYTES_PER_SECOND = RATE * 2
WINDOW_BYTES = 512 * 2
QUIET_SECONDS = 0.2
BEFORE_SECONDS = 0.5
AFTER_SECONDS = 0.3
LINE_IS_SILENT_AFTER_SECONDS = 0.15
SILENCE_STEP_SECONDS = 0.05

Listener = Callable[[np.ndarray], str]
Tell = Callable[[dict], Awaitable[None]]


class Ear:
    def __init__(self, listeners: list[Listener], tell: Tell):
        self.listeners = listeners
        self.tell = tell
        self.detector = SileroVADAnalyzer(
            sample_rate=RATE,
            params=VADParams(
                confidence=0.5, start_secs=0.1, stop_secs=QUIET_SECONDS, min_volume=0.0
            ),
        )
        self.detector.set_sample_rate(RATE)
        self.unread = b""
        self.recent = b""
        self.talking = False
        self.last_sound = time.monotonic()
        self.said: asyncio.Queue[bytes] = asyncio.Queue()

    async def hear(self, pcm: bytes) -> None:
        self.last_sound = time.monotonic()
        await self.take_in(pcm)

    async def fill_silence(self) -> None:
        silence = bytes(int(SILENCE_STEP_SECONDS * RATE) * 2)
        while True:
            await asyncio.sleep(SILENCE_STEP_SECONDS)
            if time.monotonic() - self.last_sound > LINE_IS_SILENT_AFTER_SECONDS:
                await self.take_in(silence)

    async def take_in(self, pcm: bytes) -> None:
        self.unread += pcm
        while len(self.unread) >= WINDOW_BYTES:
            window, self.unread = self.unread[:WINDOW_BYTES], self.unread[WINDOW_BYTES:]
            await self.hear_window(window)

    async def hear_window(self, window: bytes) -> None:
        self.recent += window
        state = await self.detector.analyze_audio(window)
        if state == VADState.SPEAKING and not self.talking:
            self.talking = True
            await self.tell({"type": "talking"})
        elif state == VADState.QUIET and self.talking:
            self.talking = False
            await self.tell({"type": "quiet"})
            self.said.put_nowait(self.recent)
            self.recent = b""
        elif not self.talking and state == VADState.QUIET:
            self.recent = self.recent[-int(BEFORE_SECONDS * BYTES_PER_SECOND) :]

    async def write_down(self) -> None:
        while True:
            pcm = await self.said.get()
            sound = np.frombuffer(pcm, "<i2").astype(np.float32) / 32768
            padded = np.pad(sound, (0, int(AFTER_SECONDS * RATE)))
            words, *others = await asyncio.gather(
                *(asyncio.to_thread(listen, padded) for listen in self.listeners)
            )
            seconds = len(pcm) / BYTES_PER_SECOND - BEFORE_SECONDS - QUIET_SECONDS
            sure = heard_clearly(seconds, words, *others)
            await self.tell({"type": "words", "words": words, "sure": sure})
            self.said.task_done()

    async def finish(self) -> None:
        await self.take_in(bytes(BYTES_PER_SECOND))
        await self.said.join()
        await self.tell({"type": "finished"})

    async def close(self) -> None:
        await self.detector.cleanup()
