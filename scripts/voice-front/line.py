import asyncio
import contextlib
import json
import threading

from call import open_call

PING_SECONDS = 5
PING_PATIENCE_SECONDS = 10


class Stay:
    def __init__(self, patience, leave):
        self.patience = patience
        self.leave = leave
        self.calls = 0

    def carry(self, call):
        self.calls += 1
        try:
            call()
        except Exception:
            threading.Timer(self.patience, self.leave_unless_called_since, [self.calls]).start()
            raise

    def leave_unless_called_since(self, calls):
        if self.calls == calls:
            self.leave()


async def carry_frames(source, target):
    from websockets.exceptions import ConnectionClosed

    with contextlib.suppress(ConnectionClosed):
        async for frame in source:
            await target.send(frame)


async def carry_call(url, ticket, front, machine, patience):
    from websockets.asyncio.client import connect

    calling = connect(
        url,
        additional_headers={"Authorization": f"Bearer {ticket}"},
        max_size=2**22,
        ping_interval=PING_SECONDS,
        ping_timeout=PING_PATIENCE_SECONDS,
    )
    async with calling as server:
        await server.send(json.dumps({"type": "machine", **machine}))
        session = json.loads(await asyncio.wait_for(server.recv(), patience))
        if session.get("type") != "session.start":
            raise RuntimeError(f"server did not start a session: {session.get('type')}")
        async with open_call(front, session, patience) as (voice, ready, _):
            await server.send(json.dumps(ready))
            ways = [
                asyncio.create_task(carry_frames(server, voice)),
                asyncio.create_task(carry_frames(voice, server)),
            ]
            _, waiting = await asyncio.wait(ways, return_when=asyncio.FIRST_COMPLETED)
            for way in waiting:
                way.cancel()
            await asyncio.gather(*ways, return_exceptions=True)
