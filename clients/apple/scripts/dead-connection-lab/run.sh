set -euo pipefail
cp "$(dirname "$0")"/{relay.mjs,lab.swift} "$1"; cd "$1"
openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 2 -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1" 2>/dev/null
node relay.mjs & relay=$!
trap 'kill $relay; sudo pfctl -d' EXIT
mv lab.swift main.swift
xcrun swiftc -O main.swift -o lab
sleep 1; ./lab
