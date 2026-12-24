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

mkdir -p "$work" "$out"
threads=$(nproc)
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
read -ra ear <<<"$(pick .ear.packages)"
python_with ear "${ear[@]}"
model ear .ear "$work/kana"
model ear .listening.haas "$work/haas"
"$work/ear/bin/python" "$here/speaking.py" listen "$work/kana" \
  "$work/haas/$(pick .listening.haas.folder)" "$out/$candidate" --threads "$threads"
