#!/usr/bin/env bash
set -euo pipefail

[ "$#" = 1 ] || { echo "usage: task-tree-live.sh <eval file>" >&2; exit 64; }
for tool in bwrap socat rg; do
  command -v "$tool" >/dev/null || {
    echo "TASK_TREE_EVAL_SANDBOX_TOOLS_MISSING $tool: run sudo bash scripts/ci/prepare-hosted.sh <node> first" >&2
    exit 69
  }
done
root=$PWD
tools=$root/.ci-output/tools
[ -x "$tools/bin/node" ] || node scripts/ci/install-tools.mjs --directory "$tools"
commit=$(git rev-parse HEAD)
matrix=$("$tools/bin/node" -p '`${process.platform}-${process.arch}`')
check=$root/.ci-output/task-tree-eval/$commit
find_artifact() { find "$check" -name "$matrix-abi*-$commit-*.tar.gz" 2>/dev/null | head -n 1 || true; }
artifact=$(find_artifact)
if [ -z "$artifact" ]; then
  "$tools/bin/node" scripts/ci/run.mjs --check build --matrix "$matrix" --base "$commit" --tools "$tools" --output "$check"
  artifact=$(find_artifact)
fi
[ -f "$artifact" ] && [ -f "$check/context.json" ] || { echo "TASK_TREE_EVAL_ARTIFACT_MISSING $commit" >&2; exit 70; }
export HIMAWARI_TEST_ARTIFACT=$artifact
export HIMAWARI_TEST_CONTEXT=$check/context.json
export HIMAWARI_CI_TOOLS=$tools
export HIMAWARI_CI_PYTHON=$tools/python/python/bin/python3
export PATH=$tools/bin:$PATH
exec npx vitest run --config scripts/evals/vitest.config.mts "$1"
