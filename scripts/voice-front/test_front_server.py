import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from front_server import MIB, ask_to_give_back, largest_blocks

HOARD = """
import http.server, sys
kept = [bytes(3000) for _ in range(100_000)]
last = kept[-1]
kept.clear()
http.server.test(http.server.SimpleHTTPRequestHandler, port=int(sys.argv[1]), bind="127.0.0.1")
"""


class GivingMemoryBack(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (self.folder / "hoard.py").write_text(HOARD, encoding="utf-8")
        held = self.enterContext(socket.socket())
        held.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        held.bind(("127.0.0.1", 0))
        self.port = held.getsockname()[1]
        self.door = str(self.folder / "door")
        self.server = subprocess.Popen(
            [sys.executable, str(HERE / "front_server.py"), self.door, "hoard", str(self.port)],
            cwd=self.folder,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.addCleanup(self.server.wait)
        self.addCleanup(self.server.kill)
        self.wait_until_it_answers()

    def wait_until_it_answers(self):
        until = time.monotonic() + 20
        while True:
            try:
                return self.fetch()
            except OSError:
                if time.monotonic() > until:
                    raise
                time.sleep(0.05)

    def fetch(self):
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/hoard.py", timeout=5) as reply:
            return reply.status

    def test_frees_what_the_server_no_longer_uses_and_keeps_it_serving(self):
        answer = ask_to_give_back(self.door, 20)
        before, after = answer["before"]["host"]["RssAnon"], answer["after"]["host"]["RssAnon"]
        self.assertLess(after, before - 100)
        self.assertEqual(self.fetch(), 200)

    def test_the_door_opens_once(self):
        ask_to_give_back(self.door, 20)
        with self.assertRaises(ConnectionRefusedError):
            ask_to_give_back(self.door, 2)


class WhatIsLeftOnTheCard(unittest.TestCase):
    def test_same_sized_pieces_count_together_and_free_ones_do_not(self):
        def piece(mib, state="active_allocated"):
            return {"requested_size": int(mib * MIB), "size": int(mib * MIB) + 512, "state": state}

        segments = [
            {"blocks": [piece(32), piece(32), piece(900, "inactive")]},
            {"blocks": [piece(32), piece(80), piece(0.5)]},
        ]
        self.assertEqual(
            largest_blocks(segments, 2),
            [{"mib": 32.0, "count": 3}, {"mib": 80.0, "count": 1}],
        )


if __name__ == "__main__":
    unittest.main()
