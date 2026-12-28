import argparse
import json
from pathlib import Path

from speech import synthesize

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--task", required=True)
    parser.add_argument("--cache", required=True)
    parser.add_argument("--out", type=Path, required=True)
    options = parser.parse_args()
    cases = json.loads((Path(__file__).parent / "cases.json").read_text())
    words = next(task["say"] for task in cases["tasks"] if task["id"] == options.task)
    key = f"{cases['speakers'][0]}|{words}"
    options.out.parent.mkdir(parents=True, exist_ok=True)
    options.out.write_bytes(synthesize([key], options.cache)[key])
    options.out.with_suffix(".txt").write_text(words)
