import itertools
import math
import statistics

NEVER = math.inf


def share_within(values, limit):
    return sum(value <= limit for value in values) / len(values) if values else 0.0


def nearest_rank(values, share):
    ordered = sorted(values)
    return ordered[max(0, math.ceil(share * len(ordered)) - 1)] if ordered else None


def hung_up(calls):
    return [
        call["case"]
        for call in calls
        if any(event["type"] == "probe.front_hung_up" for event in call["events"])
    ]


def names_of(measured):
    return [
        {"case": entry["case"], "say": entry["say"]}
        for entry in measured
        if entry["seconds"] == NEVER
    ]


def reply_seconds(call):
    measured, spoke_over = [], []
    utterances = call["utterances"]
    for index, utterance in enumerate(utterances):
        if utterance["when"] != "quiet":
            continue
        limit = utterances[index + 1]["from"] if index + 1 < len(utterances) else call["seconds"]
        started = [
            begin
            for begin, _ in call["sound"]
            if utterance["from"] <= begin < max(limit, utterance["to"])
        ]
        if started and started[0] < utterance["to"]:
            spoke_over.append({"say": utterance["say"], "case": call["case"]})
            continue
        measured.append(
            {
                "case": call["case"],
                "say": utterance["say"],
                "seconds": round(started[0] - utterance["to"], 3) if started else NEVER,
            }
        )
    return measured, spoke_over


def cut_ins(call):
    return [
        {"case": call["case"], "say": utterance["say"]}
        for utterance in call["utterances"]
        if utterance["when"] == "quiet"
        and any(
            event["type"] == "reply.started" and utterance["from"] < event["t"] < utterance["to"]
            for event in call["events"]
        )
    ]


def interrupt_seconds(call, limit):
    measured, finished_anyway = [], []
    for index, utterance in enumerate(call["utterances"]):
        if utterance["when"] != "reading":
            continue
        begin = utterance["from"]
        following = call["utterances"][index + 1 :]
        until = following[0]["from"] if following else call["seconds"]
        next_reply = min(
            (
                event["t"]
                for event in call["events"]
                if event["type"] == "reply.started" and begin < event["t"]
            ),
            default=until,
        )
        stops = [
            event["t"]
            for event in call["events"]
            if event["type"] == "yield" and begin <= event["t"] < until
        ]
        entry = {"case": call["case"], "say": utterance["say"]}
        if stops:
            again = any(stops[0] < start < utterance["to"] for start, _ in call["sound"])
            measured.append({**entry, "seconds": round(stops[0] - begin, 3), "startedAgain": again})
        elif any(
            end > begin + limit and start < min(until, next_reply) for start, end in call["sound"]
        ):
            measured.append({**entry, "seconds": NEVER})
        else:
            finished_anyway.append(entry)
    return measured, finished_anyway


def delegated_text(call):
    return [
        event["arguments"].get("text", "")
        for event in call["events"]
        if event["type"] == "tool_call" and event.get("name") == "delegate"
    ]


def heard_text(call):
    return [
        event["text"]
        for event in call["events"]
        if event["type"] == "user.text" and event.get("final") and event.get("text")
    ]


def readable(shown):
    return {key: "一直没有" if value == NEVER else value for key, value in shown.items()}


def verdict(name, samples, minimum, passed, shown):
    state = "样本不够" if samples < minimum else ("过" if passed else "不过")
    return {
        "gate": name,
        "state": state,
        "samples": samples,
        "minimumSamples": minimum,
        **readable(shown),
    }


def score_connect(trials, gate):
    restored = [trial for trial in trials if not trial.get("madeSnapshot")]
    seconds = [NEVER if trial.get("error") else trial["seconds"] for trial in restored]
    machines = [machine for trial in trials for machine in trial.get("machines", [])]
    share = share_within(seconds, gate["withinSeconds"])
    return verdict(
        "接通",
        len(seconds),
        gate["minimumSamples"],
        share >= gate["share"],
        {
            "share": round(share, 3),
            "median": statistics.median(seconds) if seconds else None,
            "atShare": nearest_rank(seconds, gate["share"]),
            "slowest": max(seconds, default=None),
            "eachMachineAlone": sorted(
                machine["seconds"] for machine in machines if "seconds" in machine
            ),
            "machinesNotOpenInTime": sum("seconds" not in machine for machine in machines),
            "madeSnapshot": [trial.get("seconds") for trial in trials if trial.get("madeSnapshot")],
        },
    )


def pool_seconds(wait):
    return wait.get("seconds", NEVER)


def pool_waits(rounds, within):
    told = {}
    for name in rounds[0]["waits"] if rounds else []:
        waits = [one["waits"][name] for one in rounds]
        seconds = [pool_seconds(wait) for wait in waits]
        places = [wait["place"]["MODAL_REGION"] for wait in waits if "place" in wait]
        told[name] = readable(
            {
                "asked": len(seconds),
                "within": sum(taken <= within for taken in seconds),
                "median": statistics.median(seconds),
                "slowest": max(seconds),
                "places": {place: places.count(place) for place in sorted(set(places))},
            }
        )
    return told


def pool_pairs(rounds, within):
    names = list(rounds[0]["waits"]) if rounds else []
    return {
        f"{one} + {other}": sum(
            min(pool_seconds(asked["waits"][one]), pool_seconds(asked["waits"][other])) <= within
            for asked in rounds
        )
        for one, other in itertools.combinations(names, 2)
    }


def is_far(front, near):
    region = (front.get("place") or {}).get("MODAL_REGION")
    return bool(region) and not region.startswith(near)


def score_reply(calls, gate, link_seconds, far=False):
    measured, spoke_over = [], []
    for call in calls:
        found, over = reply_seconds(call)
        measured += found
        spoke_over += over
    seconds = [entry["seconds"] + link_seconds for entry in measured]
    middle = statistics.median(seconds) if seconds else NEVER
    cut = [entry for call in calls for entry in cut_ins(call)]
    return verdict(
        "接话",
        len(seconds),
        gate["minimumSamples"],
        middle <= gate["farMedianSeconds" if far else "medianSeconds"] and len(cut) <= gate["cutInsAtMost"],
        {
            "median": round(middle, 3),
            "slowest": max(seconds, default=None),
            "neverAnswered": names_of(measured),
            "spokeOverOwner": spoke_over,
            "cutIns": cut,
        },
    )


def score_interrupt(calls, gate, link_seconds):
    measured, finished_anyway = [], []
    for call in calls:
        found, finished = interrupt_seconds(call, gate["withinSeconds"])
        measured += found
        finished_anyway += finished
    seconds = [entry["seconds"] + link_seconds for entry in measured]
    share = share_within(seconds, gate["withinSeconds"])
    return verdict(
        "打断",
        len(seconds),
        gate["minimumSamples"],
        share >= gate["share"],
        {
            "share": round(share, 3),
            "median": round(statistics.median(seconds), 3) if seconds else None,
            "atShare": nearest_rank(seconds, gate["share"]),
            "neverStopped": names_of(measured),
            "startedAgainOverOwner": [
                {"case": entry["case"], "say": entry["say"]}
                for entry in measured
                if entry.get("startedAgain")
            ],
            "finishedBeforeOwnerSpoke": len(finished_anyway),
        },
    )


def score_meaning(judged, gate, reviewed):
    tasks = [
        {**entry, "sameMeaning": reviewed.get(entry["case"], entry)["sameMeaning"]}
        for entry in judged
        if entry["kind"] == "task"
    ]
    unsure = [entry["case"] for entry in tasks if entry["sameMeaning"] is None]
    right = [entry for entry in tasks if entry["sameMeaning"]]
    share = len(right) / len(tasks) if tasks else 0.0
    return verdict(
        "中文",
        len(tasks) - len(unsure),
        gate["minimumSamples"],
        share >= gate["share"],
        {
            "share": round(share, 3),
            "wrong": [entry["case"] for entry in tasks if entry["sameMeaning"] is False],
            "needsReading": unsure,
        },
    )


def score_handoff(judged, gate):
    tasks = [entry for entry in judged if entry["kind"] == "task"]
    dropped = [entry["case"] for entry in tasks if not entry["delegated"]]
    missed = [entry["case"] for entry in tasks if not entry["delegated"] and not entry["caught"]]
    return verdict(
        "办事",
        len(tasks),
        gate["minimumSamples"],
        len(missed) <= gate["missedAtMost"],
        {
            "droppedByFront": dropped,
            "missedAfterCheck": missed,
            "chatsHandedOver": [
                entry["case"]
                for entry in judged
                if entry["kind"] == "chat" and (entry["delegated"] or entry["caught"])
            ],
        },
    )
