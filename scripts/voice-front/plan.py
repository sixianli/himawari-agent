import json
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(name):
    return json.loads((HERE / name).read_text(encoding="utf-8"))


def quiet(say, after=1.0):
    return {"say": say, "when": "quiet", "afterSeconds": after}


def build_calls(cases):
    speakers = cases["speakers"]
    calls = []
    for index, task in enumerate(cases["tasks"]):
        calls.append(
            {
                "id": task["id"],
                "kind": "task",
                "speaker": speakers[index % len(speakers)],
                "steps": [quiet(task["say"])],
                "brain": cases["brainForTasks"],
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
        reads_result = index % 2 == 1
        opening = (
            talk["askForLongResult"]
            if reads_result
            else talk["questions"][index // 2 % len(talk["questions"])]
        )
        cuts = [talk["cuts"][(2 * index + offset) % len(talk["cuts"])] for offset in range(2)]
        waits = [
            talk["afterSeconds"][(index + offset) % len(talk["afterSeconds"])]
            for offset in range(2)
        ]
        again = talk["questions"][(index + 1) % len(talk["questions"])]
        call = {
            "id": f"i{index + 1:02d}",
            "kind": "interrupt",
            "speaker": speakers[index % len(speakers)],
            "steps": [
                quiet(opening),
                {"say": cuts[0], "when": "sounding", "afterSeconds": waits[0]},
                quiet(again),
                {"say": cuts[1], "when": "sounding", "afterSeconds": waits[1]},
            ],
        }
        if reads_result:
            call["brain"] = {"afterSeconds": 2, "result": talk["longResult"]}
        calls.append(call)
    return calls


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
