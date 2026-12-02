#!/usr/bin/env bash
set -euo pipefail
root="${1:-.ci-output/embedding-state}"
model=jina-embeddings-v5-text-small-retrieval-int8
if find "$root/models/$model" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended -regex '.*/[0-9a-f]{64}' 2>/dev/null | grep -q .; then
  echo "MEMORY_GATE_MODEL_READY $root/models/$model"
  exit 0
fi
builder=scripts/embedding-models/build-artifact.py
onnxruntime=$(sed -nE 's/^TOOLS = .*"onnxruntime": "([^"]+)".*/\1/p' "$builder")
onnx=$(sed -nE 's/^TOOLS = .*"onnx": "([^"]+)".*/\1/p' "$builder")
venv="$(mktemp -d)/venv"
python3 -m venv "$venv"
"$venv/bin/pip" install --quiet "onnxruntime==$onnxruntime" "onnx==$onnx"
"$venv/bin/python" "$builder" --model "$model" --output-root "$root"
echo "MEMORY_GATE_MODEL_BUILT $root/models/$model"
