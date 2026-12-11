import re
import sys
from collections import Counter

LINE = re.compile(r"^(\s*[+!:| ]*?)(\d+)\s+(\S.*)$")


def frame_name(text):
    text = re.sub(r"\s+\[0x[0-9a-f,]+\].*$", "", text)
    text = re.sub(r"\s+\+\s+\d+\s*$", "", text)
    return text.strip()


def main_thread_nodes(lines):
    inside = False
    nodes = []
    thread_depth = None
    for line in lines:
        if line.startswith("Call graph:"):
            inside = True
            continue
        if not inside:
            continue
        if not line.strip() or line.startswith("Total number in stack"):
            break
        match = LINE.match(line)
        if not match:
            continue
        depth = len(match.group(1))
        count = int(match.group(2))
        name = frame_name(match.group(3))
        if name.startswith("Thread_"):
            thread_depth = depth if "Main Thread" in name or "com.apple.main-thread" in name else None
            continue
        if thread_depth is not None and depth > thread_depth:
            nodes.append((depth, count, name))
    return nodes


def summarize(lines):
    nodes = main_thread_nodes(lines)
    if not nodes:
        return 0, Counter(), Counter()
    top = min(depth for depth, _, _ in nodes)
    total = sum(count for depth, count, _ in nodes if depth == top)
    inclusive = Counter()
    own = Counter()
    stack = []
    for index, (depth, count, name) in enumerate(nodes):
        while stack and stack[-1][0] >= depth:
            stack.pop()
        if name not in {entry[1] for entry in stack}:
            inclusive[name] += count
        children = 0
        child_depth = None
        for later_depth, later_count, _ in nodes[index + 1 :]:
            if later_depth <= depth:
                break
            if child_depth is None:
                child_depth = later_depth
            if later_depth == child_depth:
                children += later_count
        own[name] += max(count - children, 0)
        stack.append((depth, name))
    return total, inclusive, own


def main(path):
    with open(path, encoding="utf-8", errors="replace") as handle:
        total, inclusive, own = summarize(handle.read().splitlines())
    print(f"SAMPLE_PROFILE main-thread samples={total}")
    print("SAMPLE_PROFILE top inclusive (share of main-thread samples):")
    for name, count in inclusive.most_common(80):
        print(f"  {count * 100 / max(total, 1):5.1f}%  {name[:160]}")
    print("SAMPLE_PROFILE top self:")
    for name, count in [entry for entry in own.most_common() if entry[1] > 0][:40]:
        print(f"  {count * 100 / max(total, 1):5.1f}%  {name[:160]}")


if __name__ == "__main__":
    main(sys.argv[1])
