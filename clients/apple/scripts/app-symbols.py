#!/usr/bin/env python3
import base64
import bisect
import gzip
import json
import os
import re
import struct
import subprocess
import sys

SCHEMA = "himawari-app-symbols.v1"
ARCH = "arm64"
LIMIT = 1 << 32
ROW = re.compile(r"^0x([0-9a-fA-F]+)\s+(\d+)\s+(\d+)\s+(\d+)\b(.*)$")
FILE_ENTRY = re.compile(r"^file_names\[\s*(\d+)\]:")
FILE_NAME = re.compile(r'^name:\s+"(.*)"$')
SYMBOL = re.compile(r"^([0-9a-fA-F]+)\s+([tT])\s+(\S.*)$")
UUID = re.compile(r"UUID: ([0-9A-Fa-f-]{36}) \((\w+)\)")
LOOKUP = re.compile(r"Line info: file '([^']*)', (?:function '.*?', )?line (\d+), column")
SAMPLES = 40


def uuids(text):
    return {arch: uuid.upper() for uuid, arch in UUID.findall(text)}


def text_address(otool_text):
    lines = [line.strip() for line in otool_text.splitlines()]
    for index, line in enumerate(lines):
        if line == "segname __TEXT":
            for following in lines[index + 1 : index + 6]:
                if following.startswith("vmaddr "):
                    return int(following.split()[1], 16)
    raise ValueError("no __TEXT segment")


def symbols(nm_text):
    found = []
    for line in nm_text.splitlines():
        match = SYMBOL.match(line.strip())
        if not match:
            continue
        name = match.group(3)
        if name.startswith("ltmp") or name.startswith("l_"):
            continue
        found.append((int(match.group(1), 16), name[1:] if name.startswith("_") else name))
    return found


def line_rows(dump_text):
    rows = []
    files = {}
    pending = None
    for raw in dump_text.splitlines():
        line = raw.strip()
        if line.startswith("debug_line["):
            files = {}
            pending = None
            continue
        entry = FILE_ENTRY.match(line)
        if entry:
            pending = int(entry.group(1))
            continue
        if pending is not None:
            name = FILE_NAME.match(line)
            if name:
                files[pending] = os.path.basename(name.group(1))
                pending = None
                continue
        row = ROW.match(line)
        if row:
            end = "end_sequence" in row.group(5)
            rows.append(
                (
                    int(row.group(1), 16),
                    None if end else files.get(int(row.group(4))),
                    0 if end else int(row.group(2)),
                )
            )
    return rows


def packed(values):
    deltas = []
    previous = 0
    for value in values:
        deltas.append(value - previous)
        previous = value
    return base64.b64encode(struct.pack(f"<{len(deltas)}I", *deltas)).decode()


def plain(values):
    return base64.b64encode(struct.pack(f"<{len(values)}I", *values)).decode()


def table(uuid, binary, text, named, rows):
    functions = sorted({(address - text, name) for address, name in named if 0 <= address - text < LIMIT})
    names = sorted({name for _, name in functions})
    name_index = {name: index for index, name in enumerate(names)}
    files = [""]
    file_index = {"": 0}
    kept = []
    for address, file, number in sorted(
        ((address - text, file, number) for address, file, number in rows if 0 <= address - text < LIMIT),
        key=lambda row: (row[0], row[1] is not None),
    ):
        key = file if file and number else ""
        if key not in file_index:
            file_index[key] = len(files)
            files.append(key)
        entry = (address, file_index[key], number if key else 0)
        if kept and kept[-1][1:] == entry[1:]:
            continue
        if kept and kept[-1][0] == address:
            kept[-1] = entry
            continue
        kept.append(entry)
    return {
        "schema": SCHEMA,
        "uuid": uuid,
        "binary": binary,
        "functions": {
            "start": packed([start for start, _ in functions]),
            "name": plain([name_index[name] for _, name in functions]),
        },
        "names": names,
        "files": files,
        "lines": {
            "address": packed([row[0] for row in kept]),
            "file": plain([row[1] for row in kept]),
            "line": plain([row[2] for row in kept]),
        },
    }


def words(text):
    data = base64.b64decode(text)
    return list(struct.unpack(f"<{len(data) // 4}I", data))


def unpacked(text):
    values = []
    total = 0
    for delta in words(text):
        total += delta
        values.append(total)
    return values


def lookup(result, address):
    addresses = unpacked(result["lines"]["address"])
    index = bisect.bisect_right(addresses, address) - 1
    if index < 0:
        return ("", 0)
    return (result["files"][words(result["lines"]["file"])[index]], words(result["lines"]["line"])[index])


def looked_up(dump_text):
    found = LOOKUP.search(dump_text)
    if not found or int(found.group(2)) == 0:
        return ("", 0)
    return (os.path.basename(found.group(1)), int(found.group(2)))


def samples(result, count=SAMPLES):
    starts = unpacked(result["functions"]["start"])
    if not starts:
        return []
    return sorted({starts[index * len(starts) // count] + 4 for index in range(count)})


def run(*args, stdin=None, check=True):
    return subprocess.run(args, check=check, capture_output=True, text=True, input=stdin).stdout


def demangled(names):
    if not names:
        return []
    output = run("xcrun", "swift-demangle", "--simplified", "--compact", stdin="\n".join(names) + "\n").splitlines()
    if len(output) != len(names):
        raise ValueError(f"swift-demangle returned {len(output)} names for {len(names)}")
    return output


def dwarf_files(archive):
    root = os.path.join(archive, "dSYMs")
    for bundle in sorted(os.listdir(root)):
        if not bundle.endswith(".dSYM"):
            continue
        folder = os.path.join(root, bundle, "Contents", "Resources", "DWARF")
        for name in sorted(os.listdir(folder)):
            yield name, os.path.join(folder, name)


def main(archive, out):
    os.makedirs(out, exist_ok=True)
    written = 0
    for binary, path in dwarf_files(archive):
        uuid = uuids(run("xcrun", "dwarfdump", "--uuid", path)).get(ARCH)
        if not uuid:
            print(f"APP_SYMBOLS_SKIPPED binary={binary} reason=no-{ARCH}")
            continue
        text = text_address(run("otool", "-arch", ARCH, "-l", path))
        found = symbols(run("nm", "-arch", ARCH, "-n", "--defined-only", path))
        names = demangled([name for _, name in found])
        rows = line_rows(run("xcrun", "dwarfdump", "--debug-line", "--arch", ARCH, path))
        result = table(uuid, binary, text, [(address, name) for (address, _), name in zip(found, names)], rows)
        target = os.path.join(out, f"{uuid}.json.gz")
        with gzip.open(target, "wt", encoding="utf-8") as handle:
            json.dump(result, handle, separators=(",", ":"))
        written += 1
        print(
            f"APP_SYMBOLS binary={binary} uuid={uuid} functions={len(result['names'])} "
            f"lines={len(base64.b64decode(result['lines']['line'])) // 4} bytes={os.path.getsize(target)}"
        )
    if written == 0:
        raise SystemExit("APP_SYMBOLS_NONE no arm64 dSYM in the archive")


def check(archive, out):
    checked = 0
    wrong = []
    for binary, path in dwarf_files(archive):
        uuid = uuids(run("xcrun", "dwarfdump", "--uuid", path)).get(ARCH)
        target = os.path.join(out, f"{uuid}.json.gz")
        if not uuid or not os.path.exists(target):
            continue
        with gzip.open(target, "rt", encoding="utf-8") as handle:
            result = json.load(handle)
        text = text_address(run("otool", "-arch", ARCH, "-l", path))
        for address in samples(result):
            mine = lookup(result, address)
            theirs = looked_up(
                run("xcrun", "dwarfdump", "--arch", ARCH, "--lookup", hex(text + address), path, check=False)
            )
            checked += 1
            if mine != theirs:
                wrong.append(f"{binary}+{address:#x} table={mine[0]}:{mine[1]} dwarfdump={theirs[0]}:{theirs[1]}")
    for line in wrong:
        print(f"APP_SYMBOLS_MISMATCH {line}")
    print(f"APP_SYMBOLS_CHECK checked={checked} mismatched={len(wrong)}")
    if checked == 0 or wrong:
        raise SystemExit(1)


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "check":
        check(sys.argv[2], sys.argv[3])
    elif len(sys.argv) == 3:
        main(sys.argv[1], sys.argv[2])
    else:
        raise SystemExit("usage: app-symbols.py ARCHIVE OUT_DIR | app-symbols.py check ARCHIVE OUT_DIR")
