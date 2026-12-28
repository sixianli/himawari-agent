import argparse
import json
import queue
import statistics
import time
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import budget
import gates
import plan

HERE = Path(__file__).resolve().parent


class Meter:
    def __init__(self, minutes):
        self.left = minutes * 60

    def run(self, work, *inputs, machines=1):
        if self.left <= 0:
            raise SystemExit("显卡时间到上限，停在这里")
        began = time.monotonic()
        try:
            return work(*inputs)
        finally:
            self.left -= (time.monotonic() - began) * machines

    def ask(self, method, *inputs):
        return self.run(self.answer, method, *inputs)

    def answer(self, method, *inputs):
        call = method.spawn(*inputs)
        try:
            return call.get(timeout=self.left)
        except BaseException:
            call.cancel(terminate_containers=True)
            raise


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def read(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None


def deployed(only=""):
    import modal

    front = plan.load("front.json")
    names = [place["className"] for place in front["machine"]["places"]]
    if only and only not in names:
        raise SystemExit(f"没有 {only} 这种显卡，只有 {names}")
    wanted = [only] if only else names
    return [modal.Cls.from_name(front["app"], name)() for name in wanted]


def spending(options):
    from modal import Workspace

    billing = Workspace.from_context().billing
    month = billing.summary()
    machine = plan.load("front.json")["machine"]
    planned = budget.most_it_can_cost(dict(billing.rates()), machine, options.gpu_minutes)
    return month, planned


def account(options):
    from modal.environments import list_environments
    from modal_proto import api_pb2

    for place in list_environments():
        print(place.name, api_pb2.EnvironmentRole.Name(place.effective_role), flush=True)
    month, planned = spending(options)
    facts = {
        "usedThisMonthUsd": month.metered_cost,
        "outOfPocketUsd": month.billed_cost,
        "creditsUsedUsd": month.adjustments.get("Credits"),
        "thisRunAtMostUsd": round(planned, 2),
    }
    print(json.dumps(facts, default=str), flush=True)
    refused = budget.refusal(
        month.metered_cost,
        planned,
        month.billed_cost,
        plan.load("front.json")["monthlyCapUsd"],
    )
    if options.gpu_minutes and refused:
        raise SystemExit(refused)


def prepare(options):
    import modal

    app = plan.load("front.json")["app"]
    for step in ("fetch_weights", "rehearse"):
        done = modal.Function.from_name(app, step).remote()
        print(step, json.dumps(done, ensure_ascii=False), flush=True)


def wait_until_off(method, patience=600):
    waited = time.monotonic()
    while method.get_current_stats().num_total_runners > 0:
        if time.monotonic() - waited > patience:
            raise SystemExit("上一台显卡一直没关，不能量冷启动")
        time.sleep(2)


def why_it_ended(call):
    try:
        call.get(timeout=0)
    except TimeoutError:
        return None
    except Exception as error:
        return repr(error)
    return None


def next_open(opened, seconds):
    try:
        return opened.get(timeout=seconds)["number"]
    except queue.Empty:
        return None


def hear_each_open(opened, calls, began, patience, after_the_first):
    machines = [{} for _ in calls]
    until = began + patience
    while (left := until - time.monotonic()) > 0 and not all(machines):
        number = next_open(opened, min(left, 5))
        now = time.monotonic()
        if number is not None:
            machines[number]["seconds"] = round(now - began, 3)
            until = min(until, now + after_the_first)
        elif now < until:
            for call, machine in zip(calls, machines, strict=True):
                if not machine and (error := why_it_ended(call)):
                    machine["error"] = error
    return machines


def one_trial(asked_at, machines, prefer_first):
    starts = [
        (machine["seconds"] if number == 0 else max(machine["seconds"], prefer_first), number)
        for number, machine in enumerate(machines)
        if "seconds" in machine
    ]
    trial = {"askedAt": asked_at, "machines": machines}
    if not starts:
        return {**trial, "error": "没接通"}
    seconds, number = min(starts)
    made_snapshot = machines[number]["snapshot"]["takenAt"] > asked_at
    return {
        **trial,
        "seconds": seconds,
        "talkedThrough": number,
        "madeSnapshot": made_snapshot,
    }


def connect_once(fronts, prefer_first, patience, after_the_first):
    import modal

    with modal.Queue.ephemeral() as opened:
        asked_at = time.time()
        began = time.monotonic()
        calls = [front.connect.spawn(opened, number) for number, front in enumerate(fronts)]
        try:
            machines = hear_each_open(opened, calls, began, patience, after_the_first)
            for call, machine in zip(calls, machines, strict=True):
                if "seconds" in machine:
                    machine.update(call.get(timeout=60))
                else:
                    call.cancel(terminate_containers=True)
        except BaseException:
            for call in calls:
                call.cancel(terminate_containers=True)
            raise
    return one_trial(asked_at, machines, prefer_first)


def let_go(front):
    front.leave.remote()
    wait_until_off(front.leave)


def connect(options):
    fronts = deployed(options.place)
    machine = plan.load("front.json")["machine"]
    after_the_first = plan.load("gates.json")["connect"]["withinSeconds"]
    path = options.out / "connect.json"
    trials = read(path) or []
    meter = Meter(options.gpu_minutes)
    for number, front in enumerate(fronts):
        facts = meter.ask(front.describe)
        let_go(front)
        save(options.out / ("front.json" if number == 0 else f"front-{number}.json"), facts)
        print(json.dumps(facts, ensure_ascii=False), flush=True)
    for index in range(options.trials):
        if index:
            time.sleep(options.gap_minutes * 60)
        for front in fronts:
            wait_until_off(front.connect)
        patience = min(machine["startupSeconds"], max(meter.left / len(fronts), 1))
        trial = meter.run(
            connect_once,
            fronts,
            machine["preferFirstSeconds"],
            patience,
            after_the_first,
            machines=len(fronts),
        )
        trials.append(trial)
        save(path, trials)
        print(json.dumps(trial, ensure_ascii=False), flush=True)
    for front in fronts:
        wait_until_off(front.connect)


SECONDS_BILLED_PER_ASK = 10


def too_many_asks(rounds, pools, gpu_minutes):
    asks = int(gpu_minutes * 60 // SECONDS_BILLED_PER_ASK)
    if rounds * pools <= asks:
        return None
    return f"{gpu_minutes} 分钟显卡最多问 {asks} 台机器，这次要问 {rounds * pools} 台"


def wait_for_one(function, patience):
    began = time.monotonic()
    call = function.spawn()
    try:
        place = call.get(timeout=patience)
    except Exception as error:
        call.cancel(terminate_containers=True)
        return {"error": repr(error)}
    return {"seconds": round(time.monotonic() - began, 3), "place": place}


def pools(options):
    import modal

    listed = plan.load("pools.json")
    asked = {
        pool["name"]: modal.Function.from_name(listed["app"], pool["name"])
        for pool in listed["pools"]
    }
    if refused := too_many_asks(options.trials, len(asked), options.gpu_minutes):
        raise SystemExit(refused)
    rounds = []
    with ThreadPoolExecutor(len(asked)) as together:
        for index in range(options.trials):
            if index:
                time.sleep(options.gap_minutes * 60)
            asked_at = time.time()
            waiting = {
                name: together.submit(wait_for_one, function, listed["patienceSeconds"])
                for name, function in asked.items()
            }
            waits = {name: wait.result() for name, wait in waiting.items()}
            rounds.append({"askedAt": asked_at, "waits": waits})
            save(options.out / "pools.json", rounds)
            print(json.dumps(rounds[-1], ensure_ascii=False), flush=True)
    told = {
        "alone": gates.pool_waits(rounds, listed["withinSeconds"]),
        "together": gates.pool_pairs(rounds, listed["withinSeconds"]),
    }
    save(options.out / "pools-told.json", told)
    print(json.dumps(told, ensure_ascii=False, indent=1), flush=True)


def store_call(folder, result):
    stereo = result.pop("stereo")
    save(folder / f"{result['case']}.json", result)
    with wave.open(str(folder / f"{result['case']}.wav"), "wb") as track:
        track.setnchannels(2)
        track.setsampwidth(2)
        track.setframerate(16000)
        track.writeframes(stereo)


def ring(options, calls, folder):
    from speech import synthesize

    cases = plan.load("cases.json")
    calls = plan.with_speech_keys(calls)
    needed = plan.speech_needed(calls)
    speech = synthesize(needed, options.cache, cases["tuning"]["pauseSeconds"])
    front, *_ = deployed(options.place)
    meter = Meter(options.gpu_minutes)
    save(options.out / "front.json", meter.ask(front.describe))
    for call in calls:
        words = {step["say"]: speech[step["say"]] for step in call["steps"]}
        result = meter.ask(front.talk, call, words, cases["pace"])
        store_call(options.out / folder, {**result, "kind": call["kind"]})
        print(call["id"], len(result["utterances"]), result["sound"][:2], flush=True)
    let_go(front)


def talk(options):
    calls = plan.build_calls(plan.load("cases.json"))
    wanted = set(options.only.split(",")) if options.only else None
    ring(options, [call for call in calls if wanted is None or call["id"] in wanted], "calls")


def tune(options):
    cases = plan.load("cases.json")
    calls = plan.build_tuning(cases)
    wanted = set(options.only.split(",")) if options.only else set()
    extra = [call for call in plan.build_calls(cases) if call["id"] in wanted]
    ring(options, [*calls, *extra], "tuning")
    compare(options)


def compare(options):
    taken = {read(path)["case"]: read(path) for path in (options.out / "tuning").glob("*.json")}
    table = {}
    for call in plan.build_tuning(plan.load("cases.json")):
        if call["id"] in taken:
            table.setdefault(call["setting"], []).append(taken[call["id"]])
    for name, calls in table.items():
        measured = [entry["seconds"] for call in calls for entry in gates.reply_seconds(call)[0]]
        cut = [entry["say"] for call in calls for entry in gates.cut_ins(call)]
        row = {
            "setting": name,
            "samples": len(measured),
            "median": statistics.median(measured) if measured else None,
            "slowest": max(measured, default=None),
            "cutIns": cut,
        }
        print(json.dumps(row, ensure_ascii=False), flush=True)


def judge(options):
    from judge import judge_call

    questions = plan.load("judge-questions.json")
    judged = [
        judge_call(questions, call, call["kind"])
        for call in saved_calls(options.out)
        if call["kind"] in ("task", "chat")
    ]
    save(options.out / "judged.json", judged)


def saved_calls(out):
    return [read(path) for path in sorted((out / "calls").glob("*.json"))]


def report(out):
    limits = plan.load("gates.json")
    calls = saved_calls(out)
    front = read(out / "front.json") or {}
    links = [target["seconds"] for target in front.get("links", [])]
    link = max(links, default=0.0)
    judged = read(out / "judged.json") or []
    near = plan.load("front.json")["machine"]["places"][0]["region"]
    return {
        "linkSecondsAdded": link,
        "frontHungUp": gates.hung_up(calls),
        "gates": [
            gates.score_connect(read(out / "connect.json") or [], limits["connect"]),
            gates.score_reply(calls, limits["reply"], link, gates.is_far(front, near)),
            gates.score_interrupt(calls, limits["interrupt"], link),
            gates.score_meaning(judged, limits["meaning"], read(out / "reviewed.json") or {}),
            gates.score_handoff(judged, limits["handoff"]),
        ],
    }


def score(options):
    result = report(options.out)
    print(json.dumps(result, ensure_ascii=False, indent=1))
    save(options.out / "report.json", result)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "work",
        choices=["account", "prepare", "pools", "connect", "talk", "tune", "judge", "score"],
    )
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--cache", default="/tmp/voice-front-speech")
    parser.add_argument("--gpu-minutes", type=float, default=0)
    parser.add_argument("--trials", type=int, default=1)
    parser.add_argument("--gap-minutes", type=float, default=0)
    parser.add_argument("--only", default="")
    parser.add_argument("--place", default="")
    options = parser.parse_args()
    globals()[options.work](options)


if __name__ == "__main__":
    main()
