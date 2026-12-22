import json
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(name):
    return json.loads((HERE / name).read_text(encoding="utf-8"))


def quiet(say, after=1.0):
    return {"say": say, "when": "quiet", "afterSeconds": after}


def request(say, result):
    return {**quiet(say), "result": result}


def build_calls(cases):
    speakers = cases["speakers"]
    calls = []
    for index, task in enumerate(cases["tasks"]):
        calls.append(
            {
                "id": task["id"],
                "kind": "task",
                "speaker": speakers[index % len(speakers)],
                "steps": [request(task["say"], cases["taskResult"])],
                "brainSeconds": cases["brainSeconds"],
            }
        )
    for index, chat in enumerate(cases["chats"]):
        calls.append(
            {
                "id": chat["id"],
                "kind": "chat",
                "speaker": speakers[index % len(speakers)],
                "steps": [quiet(say) for say in chat["says"]],
            }
        )
    talk = cases["interruptions"]
    for index in range(talk["calls"]):
        asks = [talk["asks"][(index + offset) % len(talk["asks"])] for offset in range(2)]
        cuts = [talk["cuts"][(2 * index + offset) % len(talk["cuts"])] for offset in range(2)]
        waits = [
            talk["afterSeconds"][(index + offset) % len(talk["afterSeconds"])]
            for offset in range(2)
        ]
        call = {
            "id": f"i{index + 1:02d}",
            "kind": "interrupt",
            "speaker": speakers[index % len(speakers)],
            "steps": [
                request(**asks[0]),
                {"say": cuts[0], "when": "reading", "afterSeconds": waits[0]},
                request(**asks[1]),
                {"say": cuts[1], "when": "reading", "afterSeconds": waits[1]},
            ],
            "brainSeconds": cases["brainSeconds"],
        }
        calls.append(call)
    return calls


def build_tuning(cases):
    tuning = cases["tuning"]
    return [
        {
            "id": f"{name}-{speaker}",
            "kind": "tuning",
            "setting": name,
            "decode": decode,
            "speaker": speaker,
            "steps": [quiet(say) for say in tuning["says"]],
        }
        for speaker in tuning["speakers"]
        for name, decode in tuning["settings"].items()
    ]


def speech_key(speaker, text):
    return f"{speaker}|{text}"


def with_speech_keys(calls):
    keyed = []
    for call in calls:
        steps = [
            {**step, "say": speech_key(call["speaker"], step["say"])} for step in call["steps"]
        ]
        keyed.append({**call, "steps": steps})
    return keyed


def speech_needed(calls):
    return sorted({step["say"] for call in calls for step in call["steps"]})
