#!/usr/bin/python3
import argparse
import datetime
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

REPOSITORY = "sixianli/himawari-agent"
WORKFLOW = "testflight.yml"
DAILY = {"daily": "true"}
AT_NIGHT = {
    "nightly": (
        ("main-iphone.yml", {"nightly": "true"}),
        ("mac-release.yml", {"mode": "nightly"}),
    ),
    "audit": (("main-iphone.yml", {"audit": "true"}),),
}
REF = "main"
API = "https://api.github.com"
TOKEN_PATTERN = re.compile(r"(github_pat_[A-Za-z0-9_]{20,255}|gh[pousr]_[A-Za-z0-9]{20,255})")
WINDOW_MINUTES = 170
FOLLOW_UP_HOURS = 16
DISPATCH_ATTEMPTS = 4


class DailyError(Exception):
    pass


def read_token(path):
    try:
        with open(path, encoding="utf-8") as handle:
            text = handle.read(400).strip()
    except OSError as error:
        raise DailyError("TESTFLIGHT_DAILY_TOKEN_UNREADABLE") from error
    if not TOKEN_PATTERN.fullmatch(text):
        raise DailyError("TESTFLIGHT_DAILY_TOKEN_INVALID")
    return text


def call(method, url, token, body=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method)
    request.add_header("Authorization", "Bearer " + token)
    request.add_header("Accept", "application/vnd.github+json")
    request.add_header("X-GitHub-Api-Version", "2022-11-28")
    request.add_header("User-Agent", "himawari-testflight-daily")
    if data is not None:
        request.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            text = response.read().decode("utf-8")
            return response.status, (json.loads(text) if text else None)
    except urllib.error.HTTPError as error:
        return error.code, None
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
        raise DailyError("TESTFLIGHT_DAILY_GITHUB_UNREACHABLE") from error


def dispatch(token, api, retry_seconds, workflow=WORKFLOW, inputs=DAILY):
    url = f"{api}/repos/{REPOSITORY}/actions/workflows/{workflow}/dispatches"
    body = {"ref": REF, "inputs": inputs}
    last = "TESTFLIGHT_DAILY_DISPATCH_FAILED"
    for attempt in range(DISPATCH_ATTEMPTS):
        try:
            status, _ = call("POST", url, token, body)
        except DailyError as error:
            last = str(error)
        else:
            if status == 204:
                return
            last = "TESTFLIGHT_DAILY_DISPATCH_REFUSED_" + str(status)
            if status in (401, 403, 404, 422):
                break
        if attempt + 1 < DISPATCH_ATTEMPTS:
            time.sleep(retry_seconds * (attempt + 1))
    raise DailyError(last)


def parse_time(text):
    return datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))


def recent_runs(token, api, since):
    url = f"{api}/repos/{REPOSITORY}/actions/workflows/{WORKFLOW}/runs?event=workflow_dispatch&branch={REF}&per_page=20"
    status, body = call("GET", url, token)
    if status != 200 or not isinstance(body, dict):
        raise DailyError("TESTFLIGHT_DAILY_RUNS_UNREADABLE")
    return [run for run in body.get("workflow_runs", []) if parse_time(run["created_at"]) >= since]


def judge(runs):
    if not runs:
        return "TESTFLIGHT_DAILY_NOT_TRIGGERED"
    if any(run["status"] != "completed" for run in runs):
        return "TESTFLIGHT_DAILY_STILL_RUNNING"
    if any(run["conclusion"] == "success" for run in runs):
        return None
    return "TESTFLIGHT_DAILY_RUN_FAILED"


def start_at_night(mode, token, api, retry_seconds, out, errors):
    failed = 0
    for workflow, inputs in AT_NIGHT[mode]:
        try:
            dispatch(token, api, retry_seconds, workflow, inputs)
            print(f"TESTFLIGHT_DAILY_STARTED {mode} {workflow}", file=out)
        except DailyError as error:
            failed = 1
            print(f"{error} {workflow}", file=errors)
    return failed


def alert_path(state_dir):
    return os.path.join(state_dir, "alert.json")


def write_alert(state_dir, now, **what):
    if not state_dir:
        return
    os.makedirs(state_dir, exist_ok=True)
    event = {"schemaVersion": 1, "at": now.strftime("%Y-%m-%dT%H:%M:%S.000Z"), **what}
    target = alert_path(state_dir)
    staged = target + ".new"
    with open(staged, "w", encoding="utf-8") as handle:
        json.dump(event, handle, sort_keys=True)
        handle.write("\n")
    os.replace(staged, target)


def told_not_ready_at(state_dir, now):
    try:
        with open(alert_path(state_dir), encoding="utf-8") as handle:
            told = json.load(handle)
    except FileNotFoundError:
        return None
    at = parse_time(told["at"])
    return at if told["state"] == "failed" and now - at < datetime.timedelta(hours=FOLLOW_UP_HOURS) else None


def follow_up(token, api, state_dir, now, out):
    told_at = told_not_ready_at(state_dir, now)
    if told_at is None:
        return
    runs = recent_runs(token, api, told_at - datetime.timedelta(minutes=WINDOW_MINUTES))
    if any(run["conclusion"] == "success" for run in runs):
        write_alert(state_dir, now, state="ready")
        print("TESTFLIGHT_DAILY_READY_AFTER_ALL", file=out)


def main(argv, clock=None, out=sys.stdout, errors=sys.stderr):
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("trigger", "verify", "follow-up", *AT_NIGHT, "check-token"))
    parser.add_argument("--token-file", required=True)
    parser.add_argument("--state-dir")
    parser.add_argument("--api", default=API)
    parser.add_argument("--retry-seconds", type=int, default=30)
    arguments = parser.parse_args(argv)
    now = (clock or (lambda: datetime.datetime.now(datetime.timezone.utc)))()
    try:
        token = read_token(arguments.token_file)
        if arguments.mode == "check-token":
            print("TESTFLIGHT_DAILY_TOKEN_OK", file=out)
            return 0
        if arguments.mode == "trigger":
            dispatch(token, arguments.api, arguments.retry_seconds)
            print("TESTFLIGHT_DAILY_TRIGGERED", file=out)
            return 0
        if arguments.mode in AT_NIGHT:
            return start_at_night(arguments.mode, token, arguments.api, arguments.retry_seconds, out, errors)
        if arguments.mode == "follow-up":
            follow_up(token, arguments.api, arguments.state_dir, now, out)
            return 0
        code = judge(recent_runs(token, arguments.api, now - datetime.timedelta(minutes=WINDOW_MINUTES)))
        if code is None:
            print("TESTFLIGHT_DAILY_OK", file=out)
            return 0
        if code == "TESTFLIGHT_DAILY_NOT_TRIGGERED":
            try:
                dispatch(token, arguments.api, arguments.retry_seconds)
                code = "TESTFLIGHT_DAILY_NOT_TRIGGERED_RETRIED"
            except DailyError as error:
                code = str(error)
        write_alert(arguments.state_dir, now, state="failed", code=code)
        print(code, file=errors)
        return 1
    except DailyError as error:
        if arguments.mode in ("trigger", "verify"):
            write_alert(arguments.state_dir, now, state="failed", code=str(error))
        print(str(error), file=errors)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
