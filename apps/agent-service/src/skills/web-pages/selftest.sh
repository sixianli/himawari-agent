#!/bin/sh
set -eu
skill="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"

cat > good.html <<'PAGE'
<!DOCTYPE html><meta charset="utf-8"><body>
<p id="needs-browser">这个页面要用浏览器打开</p><canvas></canvas>
<script>
document.getElementById("needs-browser").remove();
let audio = null;
function unlockSound() {
  if (navigator.audioSession) navigator.audioSession.type = "playback";
  audio ??= new (window.AudioContext || window.webkitAudioContext)();
  if (audio.state !== "running") audio.resume();
}
for (const type of ["pointerdown", "pointerup", "touchend", "click", "keydown"])
  window.addEventListener(type, unlockSound, { capture: true });
</script>
PAGE
node "$skill/check_page.mjs" good.html > good.json || { cat good.json; exit 1; }
grep -q '"sound":{"phone":"on","desktop":"on"}' good.json
node -e 'const { pictures } = JSON.parse(require("node:fs").readFileSync("good.json", "utf8")); for (const name of ["phone", "desktop"]) if (!require("node:fs").statSync(pictures[name]).size) process.exit(1)'

cat > bad.html <<'PAGE'
<!DOCTYPE html><meta charset="utf-8"><body><canvas></canvas><img src="cat.png">
<script>
let audio = null;
window.addEventListener("pointerdown", () => {
  audio ??= new AudioContext();
  if (audio.state === "suspended") audio.resume();
});
</script>
<script>nothing.here()</script>
PAGE
if node "$skill/check_page.mjs" bad.html > bad.json; then exit 1; fi
for expected in '"sound":{"phone":"blocked","desktop":"on"}' 'touchend' 'audioSession' 'cat.png' '脚本出错' 'needs-browser'; do
  grep -qF "$expected" bad.json || { echo "MISSING $expected"; cat bad.json; exit 1; }
done
echo "SKILL_SELFTEST_OK web-pages"
