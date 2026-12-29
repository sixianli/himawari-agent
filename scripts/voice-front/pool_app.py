import json
import os
from pathlib import Path

import modal
import modal.experimental

HERE = Path(__file__).resolve().parent
LISTED = json.loads((HERE / "pools.json").read_text(encoding="utf-8"))
image = modal.Image.debian_slim(python_version="3.12").add_local_file(
    HERE / "pools.json", "/root/pools.json"
)
app = modal.App(LISTED["app"], image=image)


def place():
    return {name: os.environ.get(name) for name in ("MODAL_REGION", "MODAL_CLOUD_PROVIDER")}


for pool in LISTED["pools"]:
    placed = modal.experimental.localized(**pool["near"])(place) if "near" in pool else place
    app.function(
        name=pool["name"],
        gpu=pool["gpu"],
        region=pool.get("region"),
        max_containers=1,
        scaledown_window=2,
        timeout=60,
    )(placed)
