import ctypes
import gc
import json
import os
import runpy
import socket
import subprocess
import sys
import threading
from collections import Counter

MIB = 1024 * 1024


def host_memory():
    fields = {}
    with open("/proc/self/status", encoding="utf-8") as status:
        for line in status:
            name, _, value = line.partition(":")
            if name in ("RssAnon", "RssFile", "RssShmem"):
                fields[name] = int(value.split()[0]) // 1024
    return fields


def gpu_memory(torch):
    torch.cuda.synchronize()
    used = subprocess.run(
        ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
        capture_output=True,
        text=True,
        check=True,
    )
    return {
        "used": int(used.stdout.split()[0]),
        "reserved": torch.cuda.memory_reserved() // MIB,
        "allocated": torch.cuda.memory_allocated() // MIB,
    }


def memory():
    torch = sys.modules.get("torch")
    on_gpu = torch is not None and torch.cuda.is_available()
    return {"host": host_memory(), **({"gpu": gpu_memory(torch)} if on_gpu else {})}


def largest_blocks(segments, top):
    counts = Counter(
        block["requested_size"]
        for segment in segments
        for block in segment["blocks"]
        if block["state"] == "active_allocated"
    )
    by_total = sorted(counts.items(), key=lambda item: item[0] * item[1], reverse=True)
    return [{"mib": round(size / MIB, 2), "count": count} for size, count in by_total[:top]]


def give_back():
    before = memory()
    gc.collect()
    torch = sys.modules.get("torch")
    on_gpu = torch is not None and torch.cuda.is_available()
    if on_gpu:
        torch.cuda.empty_cache()
    ctypes.CDLL(None).malloc_trim(0)
    segments = torch.cuda.memory_snapshot() if on_gpu else []
    return {"before": before, "after": memory(), "largestOnGpu": largest_blocks(segments, 40)}


def answer_once(door):
    with door, door.accept()[0] as caller:
        try:
            answer = give_back()
        except Exception as error:
            answer = {"error": repr(error)}
        caller.sendall(json.dumps(answer).encode())


def ask_to_give_back(path, seconds):
    with socket.socket(socket.AF_UNIX) as caller:
        caller.settimeout(seconds)
        caller.connect(path)
        parts = []
        while part := caller.recv(65536):
            parts.append(part)
    answer = json.loads(b"".join(parts))
    if "error" in answer:
        raise RuntimeError(answer["error"])
    return answer


def main(path, module, *flags):
    door = socket.socket(socket.AF_UNIX)
    door.bind(path)
    door.listen(1)
    threading.Thread(target=answer_once, args=(door,), daemon=True).start()
    sys.path[0] = os.getcwd()
    sys.argv = [module, *flags]
    runpy.run_module(module, run_name="__main__", alter_sys=True)


if __name__ == "__main__":
    main(*sys.argv[1:])
