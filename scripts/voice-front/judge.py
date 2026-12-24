import json
import os
import urllib.request

from gates import delegated_text, heard_text

ANSWER_LENGTH = 100
CONFIDENCE = "confidence is how sure you are of the choice, a whole number from 0 to 100."


def ask(questions, name, data):
    question = questions[name]
    body = {
        "model": os.environ["EVAL_MODEL"],
        "max_tokens": ANSWER_LENGTH,
        "thinking": {"type": "disabled"},
        "system": f"{question['instructions']}\n\n{CONFIDENCE}",
        "messages": [{"role": "user", "content": json.dumps(data, ensure_ascii=False)}],
        "output_config": {
            "format": {
                "type": "json_schema",
                "schema": {
                    "type": "object",
                    "properties": {
                        "choice": {"type": "string", "enum": question["choices"]},
                        "confidence": {"type": "integer"},
                    },
                    "required": ["choice", "confidence"],
                    "additionalProperties": False,
                },
            }
        },
    }
    request = urllib.request.Request(
        os.environ.get("EVAL_BASE_URL", "https://api.anthropic.com/v1") + "/messages",
        data=json.dumps(body, ensure_ascii=False).encode(),
        headers={
            "x-api-key": os.environ["EVAL_API_KEY"],
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as reply:
        said = "".join(part.get("text", "") for part in json.load(reply)["content"])
    answer = json.loads(said)
    if answer.get("choice") not in question["choices"] or not 0 <= answer["confidence"] <= 100:
        raise RuntimeError(f"judge gave no usable answer: {answer}")
    return answer["choice"] == question["choices"][0], answer["confidence"] / 100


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
