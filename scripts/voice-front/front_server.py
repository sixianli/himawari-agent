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


def largest_on_gpu(top):
    torch = sys.modules.get("torch")
    if torch is None:
        return []
    seen, sizes, counts = set(), Counter(), Counter()
    for thing in gc.get_objects():
        if not issubclass(type(thing), torch.Tensor) or thing.device.type != "cuda":
            continue
        storage = thing.untyped_storage()
        if storage.data_ptr() in seen:
            continue
        seen.add(storage.data_ptr())
        kind = f"{str(thing.dtype).removeprefix('torch.')} {list(thing.shape)}"
        sizes[kind] += storage.nbytes()
        counts[kind] += 1
    return [
        {"tensor": kind, "count": counts[kind], "mib": round(size / MIB, 1)}
        for kind, size in sizes.most_common(top)
    ]


def give_back():
    before = memory()
    gc.collect()
    torch = sys.modules.get("torch")
    if torch is not None and torch.cuda.is_available():
        torch.cuda.empty_cache()
    ctypes.CDLL(None).malloc_trim(0)
    return {"before": before, "after": memory(), "largestOnGpu": largest_on_gpu(40)}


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
