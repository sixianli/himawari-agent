import json, re
tests = open("clients/apple/Tests/HimawariChatTests/AnswerLayoutTests.swift").read()
block = tests.split("private static let mixed = [\n")[1].split("\n    ]")[0]
lines = [json.loads(l.strip().rstrip(",")) for l in block.split("\n")][:4]
text = "先说店里的事：\n\n" + "\n".join(lines[:3]) + "\n\n" + lines[3]
p = "clients/apple/Sources/HimawariChat/DemoChat.swift"
s = open(p).read()
n = s.replace('("agent", mixedTrip),', '("agent", ' + json.dumps(text, ensure_ascii=False) + '),')
assert n != s
open(p, "w").write(n)
