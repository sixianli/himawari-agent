#!/usr/bin/env bash
set -euo pipefail
exam=$1 candidate=$2 work=$3 out=$4
here=$(cd "$(dirname "$0")" && pwd)
pick() { jq -er "$1" "$here/candidates.json"; }

python_with() {
  local name=$1
  shift
  python3 -m venv "$work/$name"
  local pip="$work/$name/bin/pip"
  read -ra torch <<<"$(pick "([.speaking, .listening][] | .\"$name\"?.torch // empty) // .torch")"
  read -ra tools <<<"$(pick .tools)"
  "$pip" install --quiet "${torch[@]}"
  "$pip" install --quiet "${tools[@]}"
  [ $# -eq 0 ] || "$pip" install --quiet "$@"
}

model() {
  "$work/$1/bin/hf" download "$(pick "$2.repository")" --revision "$(pick "$2.revision")" \
    --local-dir "$3" >/dev/null
}

listen_back() {
  read -ra ear <<<"$(pick .ear.packages)"
  python_with ear "${ear[@]}"
  model ear .ear "$work/kana"
  model ear .listening.haas "$work/haas"
  "$work/ear/bin/python" "$here/speaking.py" listen "$work/kana" \
    "$work/haas/$(pick .listening.haas.folder)" "$1" --threads "$threads"
}

mkdir -p "$work" "$out"
threads=$(nproc)

if [ "$exam" = gpu ]; then
  python3 -m venv "$work/gpu"
  read -ra packages <<<"$(pick '.tools + " " + .gpu.packages')"
  "$work/gpu/bin/pip" install --quiet "${packages[@]}"
  "$work/gpu/bin/python" "$here/gpu_exam.py" --clips "$work/clips" --out "$out"
  listen_back "$out/irodori-gpu"
  exit
fi

front="$here/../phone-front"

if [ "$exam" = deploy ]; then
  python3 -m venv "$work/front"
  "$work/front/bin/pip" install --quiet "$(pick .gpu.packages)"
  "$work/front/bin/modal" run "$front/phone_app.py::fetch_models"
  "$work/front/bin/modal" deploy "$front/phone_app.py"
  exit
fi

if [ "$exam" = front ]; then
  python3 -m venv "$work/front"
  read -ra packages <<<"$(pick '.tools + " " + .gpu.packages') websockets"
  "$work/front/bin/pip" install --quiet "${packages[@]/#soundfile==*/soundfile}" "$(jq -er .packages "$front/phone-front.json")"
  PYTHONPATH="$here" "$work/front/bin/python" "$front/measure.py" --clips "$work/clips" --out "$out"
  exit
fi

read -ra packages <<<"$(pick ".$exam.\"$candidate\".packages")"
python_with "$candidate" "${packages[@]}"
model "$candidate" ".$exam.\"$candidate\"" "$work/model"

if [ "$exam" = listening ]; then
  "$work/$candidate/bin/python" "$here/listening.py" "$candidate" \
    "$work/model/$(jq -r ".listening.\"$candidate\".folder" "$here/candidates.json")" \
    --clips "$work/clips" --out "$out/$candidate.json" --threads "$threads"
  exit
fi

"$work/$candidate/bin/python" "$here/speaking.py" say "$candidate" "$(pick ".speaking.\"$candidate\".voice")" \
  --model "$work/model" --readings --out "$out/$candidate" --threads "$threads"
listen_back "$out/$candidate"
