import json
import os
import urllib.request

from gates import delegated_text, heard_text


def ask(questions, name, data):
    question = questions[name]
    body = {
        "model": questions["model"],
        "questions": [
            {
                "type": "choice",
                "name": name,
                "instructions": question["instructions"],
                "choices": [{"value": value} for value in question["choices"]],
            }
        ],
        "input": [{"role": "user", "content": [{"type": "input_json", "data": data}]}],
        "providerOptions": {"gateway": {"zeroDataRetention": True}},
    }
    request = urllib.request.Request(
        questions["url"],
        data=json.dumps(body, ensure_ascii=False).encode(),
        headers={
            "authorization": f"Bearer {os.environ['AI_GATEWAY_API_KEY']}",
            "content-type": "application/json",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as reply:
        answer = json.load(reply)["answers"][0]
    if answer.get("name") != name or answer.get("choice") not in question["choices"]:
        raise RuntimeError(f"judge gave no usable answer: {answer}")
    return answer["choice"] == question["choices"][0], answer["confidence"]


def judge_call(questions, call, kind):
    delegated = delegated_text(call)
    heard = heard_text(call)
    said = [utterance["say"].split("|", 1)[1] for utterance in call["utterances"]]
    caught = [text for text in heard if ask(questions, "handOff", {"heard": text})[0]]
    entry = {
        "case": call["case"],
        "kind": kind,
        "said": said,
        "delegatedText": delegated,
        "heardText": heard,
        "delegated": bool(delegated),
        "caught": bool(caught),
    }
    if kind == "task":
        received = delegated + heard
        same, confidence = (
            ask(questions, "sameMeaning", {"said": said, "received": received})
            if received
            else (False, 1.0)
        )
        sure = confidence >= questions["sameMeaning"]["sureAt"]
        entry |= {"sameMeaning": same if sure else None, "judgeConfidence": confidence}
    return entry
