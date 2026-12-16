import os
import sys
import tempfile
import time

log_path, stop_path = sys.argv[1], sys.argv[2]
resident = bytearray(os.urandom(32 * 1024 * 1024))
scratch = tempfile.NamedTemporaryFile(prefix="canary-", delete=True)
block = os.urandom(4096)


def cpu_ms():
    started = time.perf_counter()
    total = 0
    for index in range(1_000_000):
        total += index
    return (time.perf_counter() - started) * 1000


def touch_ms():
    started = time.perf_counter()
    total = 0
    for offset in range(0, len(resident), 16384):
        total += resident[offset]
    return (time.perf_counter() - started) * 1000


def fsync_ms():
    started = time.perf_counter()
    scratch.seek(0)
    scratch.write(block)
    scratch.flush()
    os.fsync(scratch.fileno())
    return (time.perf_counter() - started) * 1000


with open(log_path, "w", buffering=1) as log:
    while not os.path.exists(stop_path):
        stamp = time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime())
        log.write(
            f"{stamp}.{int(time.time() * 1000) % 1000:03d} cpu_ms={cpu_ms():.0f} touch_ms={touch_ms():.0f} fsync_ms={fsync_ms():.0f}\n"
        )
        time.sleep(2)
