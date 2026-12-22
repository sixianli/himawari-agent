import asyncio
import contextlib
import json
import time

import numpy as np

MIC_RATE = 16000
FRAME = 1280
FRAME_SECONDS = FRAME / MIC_RATE
METER_SECONDS = 0.02


def loud_blocks(samples, rate, floor_dbfs):
    block = int(rate * METER_SECONDS)
    count = len(samples) // block
    if count == 0:
        return np.zeros(0, dtype=bool)
    power = np.square(samples[: count * block].astype(np.float32) / 32768.0)
    level = np.sqrt(power.reshape(count, block).mean(axis=1))
    return level > 10 ** (floor_dbfs / 20)


def loud_spans(samples, rate, floor_dbfs, bridge_seconds):
    spans = []
    for index in np.flatnonzero(loud_blocks(samples, rate, floor_dbfs)):
        start = index * METER_SECONDS
        end = start + METER_SECONDS
        if spans and start - spans[-1][1] <= bridge_seconds + 1e-6:
            spans[-1][1] = end
        else:
            spans.append([start, end])
    return [(round(start, 3), round(end, 3)) for start, end in spans]


class Player:
    def __init__(self, rate, prebuffer_seconds):
        self.rate = rate
        self.prebuffer = prebuffer_seconds
        self.chunks = []
        self.cursor = 0.0

    def add(self, now, samples):
        start = self.cursor if self.cursor > now else now + self.prebuffer
        self.chunks.append([start, samples])
        self.cursor = start + len(samples) / self.rate

    def cut(self, now):
        kept = []
        for start, samples in self.chunks:
            if start >= now:
                continue
            kept.append([start, samples[: int((now - start) * self.rate)]])
        self.chunks = kept
        self.cursor = min(self.cursor, now)

    def queued(self, now):
        return max(0.0, self.cursor - now)

    def render(self, seconds):
        track = np.zeros(int(seconds * self.rate) + 1, dtype=np.int16)
        for start, samples in self.chunks:
            at = int(start * self.rate)
            end = min(len(track), at + len(samples))
            if end > at:
                track[at:end] = samples[: end - at]
        return track


def downsample(samples, factor):
    count = len(samples) // factor
    return samples[: count * factor].reshape(count, factor).mean(axis=1).astype(np.int16)


class Microphone:
    def __init__(self, noise_dbfs, seed):
        self.noise = np.random.default_rng(seed)
        self.amplitude = 32768 * 10 ** (noise_dbfs / 20)
        self.pending = np.zeros(0, dtype=np.int16)
        self.track = []

    def say(self, samples):
        self.pending = np.concatenate([self.pending, samples])

    def frame(self):
        spoken = self.pending[:FRAME]
        self.pending = self.pending[FRAME:]
        frame = self.noise.normal(0, self.amplitude, FRAME)
        frame[: len(spoken)] += spoken
        frame = np.clip(frame, -32768, 32767).astype("<i2")
        self.track.append(frame)
        return frame.tobytes()


@contextlib.asynccontextmanager
async def open_call(url, session, patience):
    from websockets.asyncio.client import connect

    asked = time.monotonic()
    while True:
        async with connect(url, max_size=2**22) as socket:
            await socket.send(json.dumps({**session, "type": "session.start"}))
            ready = json.loads(await asyncio.wait_for(socket.recv(), patience))
            if ready["type"] == "session.ready":
                yield socket, ready, time.monotonic() - asked
                return
            full = ready.get("message") == "server full"
            if not full or time.monotonic() - asked > patience:
                raise RuntimeError(f"voice front refused the call: {ready}")
        await asyncio.sleep(0.2)


async def run_call(url, session, case, speech, pace):
    opening = open_call(url, session, pace["readySeconds"])
    async with opening as (socket, ready, ready_seconds):
        rate = ready["output_sample_rate"]
        player = Player(rate, ready.get("audio_prime_ms", 0) / 1000)
        mic = Microphone(pace["roomNoiseDbfs"], pace["seed"])
        start = time.monotonic()

        def clock():
            return time.monotonic() - start

        events = []
        spoken = []
        asked = {}
        answers = []
        reading = {"next": False, "since": None}

        async def listen():
            async for message in socket:
                now = clock()
                if isinstance(message, bytes):
                    player.add(now, np.frombuffer(message, dtype="<i2"))
                    continue
                event = json.loads(message)
                if event["type"] == "yield":
                    event["cut_seconds"] = round(player.queued(now), 3)
                    player.cut(now)
                if event["type"] == "input.read":
                    reading["next"] = True
                if event["type"] == "reply.started":
                    reading["since"] = now if reading["next"] else None
                    reading["next"] = False
                if event["type"] == "tool_call" and asked:
                    answers.append((now + case["brainSeconds"], asked.pop("result")))
                events.append({"t": round(now, 3), **event})

        listener = asyncio.create_task(listen())
        steps = list(case["steps"])
        speaking_until = 0.0
        last_sound = 0.0
        tick = 0
        while True:
            tick += 1
            due = tick * FRAME_SECONDS
            await asyncio.sleep(max(0.0, due - clock()))
            if listener.done():
                events.append({"t": round(clock(), 3), "type": "probe.front_hung_up"})
                break
            now = clock()
            sounding = player.queued(now) > 0
            if sounding:
                last_sound = now
            quiet_for = now - max(last_sound, speaking_until)
            talking = now < speaking_until
            if steps and not talking:
                step = steps[0]
                if step["when"] == "reading":
                    ready_to_speak = (
                        sounding
                        and reading["since"] is not None
                        and now - reading["since"] >= step["afterSeconds"]
                    )
                else:
                    answered = last_sound > speaking_until or not spoken
                    ready_to_speak = quiet_for >= (
                        step["afterSeconds"] if answered else pace["noReplySeconds"]
                    )
                expired = now - speaking_until > pace["stepSeconds"]
                if ready_to_speak:
                    steps.pop(0)
                    asked.clear()
                    if "result" in step:
                        asked["result"] = step["result"]
                    samples = np.frombuffer(speech[step["say"]], dtype="<i2")
                    spans = loud_spans(samples, MIC_RATE, pace["loudDbfs"], pace["bridgeSeconds"])
                    begins = (tick - 1) * FRAME_SECONDS
                    spoken.append(
                        {
                            "say": step["say"],
                            "when": step["when"],
                            "from": round(begins + spans[0][0], 3),
                            "to": round(begins + spans[-1][1], 3),
                        }
                    )
                    mic.say(samples)
                    speaking_until = begins + spans[-1][1]
                elif expired:
                    events.append({"t": round(now, 3), "type": "probe.step_expired", **step})
                    steps.pop(0)
            if answers and now >= answers[0][0] and not talking:
                answer = answers.pop(0)[1]
                await socket.send(
                    json.dumps(
                        {
                            "type": "input.text",
                            "role": "tool",
                            "text": f"result done\n{answer}",
                        },
                        ensure_ascii=False,
                    )
                )
                events.append({"t": round(now, 3), "type": "probe.result", "text": answer})
            await socket.send(mic.frame())
            if not steps and not answers and not talking:
                settled = (
                    pace["noReplySeconds"] if last_sound <= speaking_until else pace["tailSeconds"]
                )
                if quiet_for >= settled:
                    break
            if now > pace["callSeconds"]:
                events.append({"t": round(now, 3), "type": "probe.call_expired"})
                break
        ended = clock()
        if not listener.done():
            await socket.send(json.dumps({"type": "session.end"}))
        listener.cancel()
        try:
            await listener
        except asyncio.CancelledError:
            pass
        except Exception as error:
            events.append({"t": round(ended, 3), "type": "probe.dropped", "error": repr(error)})
        heard = downsample(player.render(ended), rate // MIC_RATE)
        user = np.concatenate(mic.track) if mic.track else np.zeros(0, dtype=np.int16)
        length = max(len(heard), len(user))
        stereo = np.zeros((length, 2), dtype="<i2")
        stereo[: len(user), 0] = user
        stereo[: len(heard), 1] = heard
        return {
            "case": case["id"],
            "readySeconds": round(ready_seconds, 3),
            "seconds": round(ended, 3),
            "model": ready.get("model"),
            "voice": ready.get("voice"),
            "utterances": spoken,
            "sound": loud_spans(heard, MIC_RATE, pace["loudDbfs"], pace["bridgeSeconds"]),
            "events": events,
            "stereo": stereo.tobytes(),
        }
