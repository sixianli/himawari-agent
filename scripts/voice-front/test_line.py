import asyncio
import json
import sys
import threading
import unittest
from pathlib import Path

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed, InvalidStatus

sys.path.insert(0, str(Path(__file__).resolve().parent))

from line import Stay, carry_call

MACHINE = {"gpu": "L40S", "cpu": 4, "memoryMiB": 32768, "regionMultiplier": 1.15, "idleSeconds": 120}
START = {"type": "session.start", "voice": "serena"}


def address(server):
    return f"ws://127.0.0.1:{next(iter(server.sockets)).getsockname()[1]}"


class CarryCall(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.front_heard = []
        self.front_left = asyncio.Event()
        self.refusals = 0
        self.hang_up_after = None

    async def front(self, socket):
        start = json.loads(await socket.recv())
        if self.refusals > 0:
            self.refusals -= 1
            await socket.send(json.dumps({"type": "error", "message": "server full"}))
            return
        self.front_heard.append(start)
        await socket.send(json.dumps({"type": "session.ready", "output_sample_rate": 48000}))
        try:
            async for frame in socket:
                self.front_heard.append(frame)
                await socket.send(b"voice" if isinstance(frame, bytes) else frame)
                if frame == self.hang_up_after:
                    return
        except ConnectionClosed:
            pass
        finally:
            self.front_left.set()

    async def call(self, talk):
        async with serve(self.front, "127.0.0.1", 0) as front, serve(talk, "127.0.0.1", 0) as server:
            await asyncio.wait_for(
                carry_call(f"{address(server)}/front", "ticket-1", address(front), MACHINE, 5), 10
            )

    async def test_says_which_machine_it_is_then_carries_sound_and_messages_both_ways(self):
        seen = []

        async def talk(socket):
            seen.append(socket.request.path)
            seen.append(socket.request.headers["Authorization"])
            seen.append(json.loads(await socket.recv()))
            await socket.send(json.dumps(START))
            seen.append(json.loads(await socket.recv())["type"])
            await socket.send(b"\x01\x02")
            seen.append(await socket.recv())
            await socket.send('{"type":"input.text"}')
            seen.append(await socket.recv())

        await self.call(talk)
        self.assertEqual(
            seen,
            [
                "/front",
                "Bearer ticket-1",
                {"type": "machine", **MACHINE},
                "session.ready",
                b"voice",
                '{"type":"input.text"}',
            ],
        )
        self.assertEqual(self.front_heard, [START, b"\x01\x02", '{"type":"input.text"}'])
        await asyncio.wait_for(self.front_left.wait(), 5)

    async def test_waits_for_the_last_call_to_leave_the_front(self):
        self.refusals = 2

        async def talk(socket):
            await socket.recv()
            await socket.send(json.dumps(START))
            self.assertEqual(json.loads(await socket.recv())["type"], "session.ready")

        await self.call(talk)
        self.assertEqual(self.front_heard, [START])

    async def test_hangs_up_on_the_server_when_the_front_goes_away(self):
        self.hang_up_after = "stop"
        closed = asyncio.Event()

        async def talk(socket):
            await socket.recv()
            await socket.send(json.dumps(START))
            await socket.recv()
            await socket.send("stop")
            self.assertEqual(await socket.recv(), "stop")
            await socket.wait_closed()
            closed.set()

        await self.call(talk)
        await asyncio.wait_for(closed.wait(), 5)

    async def test_refuses_a_server_that_does_not_start_a_session(self):
        async def talk(socket):
            await socket.recv()
            await socket.send('{"type":"session.end"}')
            await socket.wait_closed()

        with self.assertRaisesRegex(RuntimeError, "session.end"):
            await self.call(talk)

    async def test_fails_when_the_server_no_longer_wants_this_machine(self):
        async def not_wanted(connection, request):
            return connection.respond(401, "")

        async def talk(socket):
            self.fail("the call went through")

        async with serve(talk, "127.0.0.1", 0, process_request=not_wanted) as server:
            with self.assertRaisesRegex(InvalidStatus, "401"):
                await carry_call(f"{address(server)}/front", "ticket-1", "ws://x", MACHINE, 5)


class StayForTheNextCall(unittest.TestCase):
    def setUp(self):
        self.left = threading.Event()
        self.stay = Stay(0.2, self.left.set)

    def turned_away(self):
        raise ConnectionError("not wanted")

    def test_a_machine_nobody_wanted_leaves_soon(self):
        with self.assertRaisesRegex(ConnectionError, "not wanted"):
            self.stay.carry(self.turned_away)
        self.assertFalse(self.left.is_set())
        self.assertTrue(self.left.wait(2))

    def test_a_call_that_comes_right_after_keeps_the_machine(self):
        with self.assertRaises(ConnectionError):
            self.stay.carry(self.turned_away)
        self.stay.carry(lambda: None)
        self.assertFalse(self.left.wait(0.6))

    def test_a_call_that_went_well_leaves_the_machine_ready_for_the_next(self):
        self.stay.carry(lambda: None)
        self.assertFalse(self.left.wait(0.6))


if __name__ == "__main__":
    unittest.main()
