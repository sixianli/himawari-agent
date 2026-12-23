import asyncio
import contextlib
import json

from call import open_call

PING_SECONDS = 5
PING_PATIENCE_SECONDS = 10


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
