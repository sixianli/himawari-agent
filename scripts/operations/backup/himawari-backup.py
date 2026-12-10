#!/usr/bin/python3
import argparse
import datetime
import fcntl
import json
import os
import pwd
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_SETTINGS = "/etc/himawari-backup/settings.json"
BACKUP_ID = re.compile(r"^auto-(daily|pre-deploy|drill|manual)-\d{8}T\d{9}Z$")
PING_URL = re.compile(r"https://hc-ping\.com/[A-Za-z0-9_-]{1,64}(?:/[A-Za-z0-9_-]{1,64})?")


class BackupError(Exception):
    def __init__(self, code, detail=""):
        super().__init__(code if not detail else code + ": " + detail)
        self.code = code


def load_settings(path):
    try:
        with open(path, encoding="utf-8") as handle:
            settings = json.load(handle)
    except (OSError, ValueError) as error:
        raise BackupError("BACKUP_SETTINGS_UNREADABLE", path) from error
    required = ("repository", "serviceAccount", "config", "stateRoot", "unitPath", "releasesRoot", "workRoot", "passwordFile", "rcloneConfig", "retention", "keepLocal")
    missing = [key for key in required if key not in settings]
    if missing:
        raise BackupError("BACKUP_SETTINGS_INCOMPLETE", ",".join(missing))
    return settings


def run(command, environment=None, capture=True, check=True, input_text=None):
    result = subprocess.run(command, env=environment, capture_output=capture, text=True, input=input_text)
    if check and result.returncode != 0:
        tail = (result.stderr or "")[-2000:] if capture else ""
        raise BackupError("BACKUP_COMMAND_FAILED", " ".join(command[:4]) + " exit=" + str(result.returncode) + " " + tail.strip())
    return result


def serving_release(settings):
    try:
        unit = Path(settings["unitPath"]).read_text(encoding="utf-8")
    except OSError as error:
        raise BackupError("BACKUP_RELEASE_UNKNOWN", settings["unitPath"]) from error
    pattern = re.escape(settings["releasesRoot"].rstrip("/")) + r"/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-z]{3,40}"
    match = re.search(pattern, unit)
    if not match:
        raise BackupError("BACKUP_RELEASE_UNKNOWN", "no release path in " + settings["unitPath"])
    release = Path(match.group(0))
    cli = release / "bin" / "himawari"
    if not cli.is_file():
        raise BackupError("BACKUP_CLI_MISSING", str(cli))
    return release, cli


def secret_directory(settings):
    return settings.get("secretDirectory") or str(Path(settings["stateRoot"]) / "secrets")


def service_environment(settings):
    try:
        unit = Path(settings["unitPath"]).read_text(encoding="utf-8")
    except OSError as error:
        raise BackupError("BACKUP_SERVICE_ENVIRONMENT_UNKNOWN", settings["unitPath"]) from error
    environment = {}
    for line in unit.splitlines():
        match = re.fullmatch(r"Environment=(PATH|HOME|LANG)=(\S+)", line.strip())
        if match:
            environment[match.group(1)] = match.group(2)
    if "PATH" not in environment:
        raise BackupError("BACKUP_SERVICE_ENVIRONMENT_UNKNOWN", "no Environment=PATH in " + settings["unitPath"])
    return environment


def as_service(settings, command):
    if pwd.getpwuid(os.getuid()).pw_name == settings["serviceAccount"]:
        return list(command)
    return ["/usr/sbin/runuser", "-u", settings["serviceAccount"], "--", *command]


def restic_environment(settings):
    return {
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "HOME": "/root",
        "RESTIC_REPOSITORY": settings["repository"],
        "RESTIC_PASSWORD_FILE": settings["passwordFile"],
        "RCLONE_CONFIG": settings["rcloneConfig"],
        "RESTIC_CACHE_DIR": str(Path(settings["workRoot"]) / "cache"),
    }


def restic(settings, arguments, check=True, capture=True):
    return run([settings.get("resticPath", "/usr/bin/restic"), *arguments], restic_environment(settings), capture, check)


def now_compact(clock):
    moment = clock()
    return moment.strftime("%Y%m%dT%H%M%S") + "%03dZ" % (moment.microsecond // 1000)


def create_recovery_point(settings, cli, reason, clock):
    backup_id = "auto-" + reason + "-" + now_compact(clock)
    result = run(as_service(settings, [str(cli), "backup", "create", "--config", settings["config"], "--secret-dir", secret_directory(settings), "--backup-id", backup_id]), service_environment(settings))
    try:
        report = json.loads(result.stdout)
    except ValueError as error:
        raise BackupError("BACKUP_CREATE_OUTPUT_INVALID") from error
    if report.get("fullIntegrityCheck") != "ok" or report.get("backupId") != backup_id:
        raise BackupError("BACKUP_CREATE_NOT_VERIFIED", backup_id)
    return backup_id, report


def copy_tree(source, destination):
    if not source.exists():
        return False
    if source.is_dir():
        shutil.copytree(source, destination, symlinks=True)
    else:
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)
    return True


def link_tree(source, destination):
    shutil.copytree(source, destination, symlinks=True, copy_function=os.link)


def stage_bundle(settings, backup_id, report, reason, release, clock):
    work = Path(settings["workRoot"])
    bundle = work / "bundle"
    if bundle.exists():
        shutil.rmtree(bundle)
    bundle.mkdir(mode=0o700, parents=True)
    state = Path(settings["stateRoot"])
    link_tree(state / "recovery-points" / backup_id, bundle / "state" / "recovery-points" / backup_id)
    copy_tree(state / "authority.json", bundle / "state" / "authority.json")
    copy_tree(state / "configuration.json", bundle / "state" / "configuration.json")
    copy_tree(Path(secret_directory(settings)), bundle / "state" / "secrets")
    copy_tree(Path(settings["config"]), bundle / "config" / "config.json")
    extras = []
    for index, extra in enumerate(settings.get("extraPaths", [])):
        if copy_tree(Path(extra), bundle / "extra" / str(index) / Path(extra).name):
            extras.append(extra)
    manifest = json.loads((bundle / "state" / "recovery-points" / backup_id / "manifest.json").read_text(encoding="utf-8"))
    info = {
        "schema": "himawari.offsite-backup.v1",
        "backupId": backup_id,
        "reason": reason,
        "createdAt": clock().isoformat(),
        "release": release.name,
        "stateRoot": settings["stateRoot"],
        "config": settings["config"],
        "serviceAccount": settings["serviceAccount"],
        "extraPaths": extras,
        "schemaSequence": manifest.get("schemaSequence"),
        "rowCounts": manifest.get("rowCounts", {}),
        "fileCount": report.get("fileCount"),
    }
    (bundle / "backup-info.json").write_text(json.dumps(info, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return bundle, info


def upload(settings, bundle, reason, backup_id):
    result = restic(settings, ["backup", "--json", "--host", settings.get("host", "himawari-production"), "--tag", reason, "--tag", backup_id, str(bundle)])
    snapshot = None
    for line in result.stdout.splitlines():
        try:
            item = json.loads(line)
        except ValueError:
            continue
        if item.get("message_type") == "summary":
            snapshot = item.get("snapshot_id")
    if not snapshot:
        raise BackupError("BACKUP_UPLOAD_NO_SNAPSHOT")
    return snapshot


def apply_retention(settings):
    retention = settings["retention"]
    restic(settings, ["forget", "--tag", "daily", "--group-by", "host", "--keep-daily", str(retention["daily"]), "--keep-weekly", str(retention["weekly"])])
    restic(settings, ["forget", "--tag", "pre-deploy", "--group-by", "host", "--keep-last", str(retention["preDeploy"])])
    restic(settings, ["forget", "--tag", "drill", "--group-by", "host", "--keep-last", str(retention.get("drill", 2))])
    restic(settings, ["prune"])


def prune_local(settings):
    root = Path(settings["stateRoot"]) / "recovery-points"
    if not root.is_dir():
        return []
    automatic = sorted((entry for entry in root.iterdir() if entry.is_dir() and BACKUP_ID.match(entry.name)), key=lambda entry: entry.name.rsplit("-", 1)[1])
    removed = automatic[: max(0, len(automatic) - int(settings["keepLocal"]))]
    for entry in removed:
        shutil.rmtree(entry)
    return [entry.name for entry in removed]


def ensure_repository(settings):
    probe = restic(settings, ["cat", "config"], check=False)
    if probe.returncode == 0:
        return False
    detail = (probe.stderr or "").lower()
    if "wrong password" in detail or "no key found" in detail:
        raise BackupError("BACKUP_PASSWORD_WRONG", "the restic password does not open " + settings["repository"])
    if "does not exist" not in detail and "is there a repository" not in detail and "not found" not in detail:
        raise BackupError("BACKUP_REPOSITORY_UNREACHABLE", detail.strip()[-500:])
    restic(settings, ["init"])
    return True


def ping(settings, suffix, body=None, opener=urllib.request.urlopen):
    url = settings.get("healthcheckUrl")
    if not url or not PING_URL.fullmatch(url):
        return False
    target = url + suffix
    data = body.encode("utf-8", "replace")[:10000] if body is not None else None
    try:
        with opener(urllib.request.Request(target, data=data, method="POST" if data is not None else "GET"), timeout=10) as response:
            response.read(64)
        return True
    except (urllib.error.URLError, OSError, ValueError):
        print("BACKUP_PING_FAILED", file=sys.stderr)
        return False


def iso_now(clock):
    moment = clock().astimezone(datetime.timezone.utc)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (moment.microsecond // 1000)


def iso_time(value):
    moment = datetime.datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(datetime.timezone.utc)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (moment.microsecond // 1000)


def error_code(error):
    return error.code if isinstance(error, BackupError) else "BACKUP_UNEXPECTED_ERROR"


def alert(settings, event, errors, runner=run):
    folder = None
    try:
        _, cli = serving_release(settings)
        folder = tempfile.mkdtemp(prefix="himawari-backup-alert-")
        os.chmod(folder, 0o755)
        event_file = os.path.join(folder, "event.json")
        with open(event_file, "w", encoding="utf-8") as handle:
            json.dump(dict(event, schemaVersion=1), handle, sort_keys=True)
        os.chmod(event_file, 0o644)
        result = runner(as_service(settings, [str(cli), "push", "backup", "--config", settings["config"], "--secret-dir", secret_directory(settings), "--event-file", event_file]), service_environment(settings), check=False)
        if result.returncode != 0:
            print("BACKUP_ALERT_FAILED exit=" + str(result.returncode), file=errors)
            return False
        print("BACKUP_ALERT_SENT " + event["state"], file=errors)
        return True
    except (BackupError, OSError) as error:
        print("BACKUP_ALERT_FAILED " + error_code(error), file=errors)
        return False
    finally:
        if folder:
            shutil.rmtree(folder, ignore_errors=True)


def check(settings, max_age_hours, clock, output, errors):
    now = clock().astimezone(datetime.timezone.utc)
    try:
        result = restic(settings, ["snapshots", "--json", "--tag", "daily"])
        times = [datetime.datetime.fromisoformat(item["time"].replace("Z", "+00:00")) for item in json.loads(result.stdout or "[]") if "daily" in (item.get("tags") or [])]
    except (BackupError, ValueError, KeyError, TypeError, AttributeError) as error:
        print("BACKUP_CHECK_FAILED " + error_code(error), file=errors)
        alert(settings, {"state": "failed", "job": "check", "code": error_code(error), "at": iso_now(clock)}, errors)
        return 1
    latest = max(times) if times else None
    if latest is not None and now - latest <= datetime.timedelta(hours=max_age_hours):
        print("BACKUP_CHECK_OK " + json.dumps({"lastDaily": iso_time(latest.isoformat()), "maxAgeHours": max_age_hours}, sort_keys=True), file=output)
        return 0
    last = iso_time(latest.isoformat()) if latest is not None else None
    print("BACKUP_CHECK_STALE " + json.dumps({"lastDaily": last, "maxAgeHours": max_age_hours}, sort_keys=True), file=output)
    alert(settings, {"state": "stale", "lastSuccessAt": last, "at": iso_now(clock)}, errors)
    return 1


def largest_tables(row_counts, limit=8):
    ranked = sorted(row_counts.items(), key=lambda item: (-item[1], item[0]))
    return {"totalRows": sum(row_counts.values()), "tables": len(row_counts), "largest": dict(ranked[:limit])}


def backup(settings, reason, clock, output):
    release, cli = serving_release(settings)
    ensure_repository(settings)
    backup_id, report = create_recovery_point(settings, cli, reason, clock)
    bundle, info = stage_bundle(settings, backup_id, report, reason, release, clock)
    try:
        snapshot = upload(settings, bundle, reason, backup_id)
    finally:
        shutil.rmtree(bundle, ignore_errors=True)
    apply_retention(settings)
    removed = prune_local(settings)
    summary = {"result": "passed", "reason": reason, "backupId": backup_id, "snapshot": snapshot, "release": release.name, "rows": largest_tables(info["rowCounts"]), "localRemoved": removed}
    print("BACKUP_PASSED " + json.dumps(summary, sort_keys=True), file=output)
    return summary


def relocate(value, original, replacement):
    if isinstance(value, dict):
        return {key: relocate(item, original, replacement) for key, item in value.items()}
    if isinstance(value, list):
        return [relocate(item, original, replacement) for item in value]
    if isinstance(value, str) and (value == original or value.startswith(original + "/")):
        return replacement + value[len(original):]
    return value


def rewrite_config(source, destination, state_root):
    configuration = json.loads(Path(source).read_text(encoding="utf-8"))
    relocated = relocate(configuration, configuration["stateRoot"].rstrip("/"), state_root)
    Path(destination).write_text(json.dumps(relocated, indent=2) + "\n", encoding="utf-8")
    os.chmod(destination, 0o600)


def drill(settings, clock, output):
    release, cli = serving_release(settings)
    summary = backup(settings, "drill", clock, output)
    work = Path(settings["workRoot"])
    target = work / ("drill-" + now_compact(clock))
    target.mkdir(mode=0o700, parents=True)
    try:
        restic(settings, ["restore", summary["snapshot"], "--target", str(target)])
        bundles = [path.parent for path in target.rglob("backup-info.json")]
        if len(bundles) != 1:
            raise BackupError("DRILL_BUNDLE_NOT_FOUND", str(len(bundles)))
        bundle = bundles[0]
        info = json.loads((bundle / "backup-info.json").read_text(encoding="utf-8"))
        if info["backupId"] != summary["backupId"]:
            raise BackupError("DRILL_WRONG_SNAPSHOT", info["backupId"])
        state = bundle / "state"
        for directory in (state / "data", state / "runtime", state / "cache"):
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        rewrite_config(bundle / "config" / "config.json", str(bundle / "drill-config.json"), str(state))
        run(["/usr/bin/chown", "-R", settings["serviceAccount"] + ":" + settings["serviceAccount"], str(target)])
        run(["/usr/bin/chmod", "711", str(work), str(target)])
        result = run(as_service(settings, [str(cli), "backup", "verify", "--config", str(bundle / "drill-config.json"), "--secret-dir", str(state / "secrets"), "--backup", info["backupId"]]), service_environment(settings))
        report = json.loads(result.stdout)
        if report.get("fullIntegrityCheck") != "ok" or report.get("quickIntegrityCheck") != "ok":
            raise BackupError("DRILL_VERIFY_FAILED", info["backupId"])
        if sum(info["rowCounts"].values()) == 0:
            raise BackupError("DRILL_EMPTY_DATABASE")
        restic(settings, ["check", "--read-data-subset", settings.get("checkSubset", "10%")])
        result_summary = {"result": "passed", "backupId": info["backupId"], "snapshot": summary["snapshot"], "release": release.name, "rows": largest_tables(info["rowCounts"]), "payloadCount": report.get("payloadCount"), "fileCount": report.get("fileCount")}
        print("DRILL_PASSED " + json.dumps(result_summary, sort_keys=True), file=output)
        return result_summary
    finally:
        shutil.rmtree(target, ignore_errors=True)


def status(settings, output):
    result = restic(settings, ["snapshots", "--json"])
    snapshots = json.loads(result.stdout or "[]")
    rows = [{"id": item.get("short_id"), "time": item.get("time"), "tags": item.get("tags", [])} for item in snapshots]
    print("BACKUP_STATUS " + json.dumps({"count": len(rows), "snapshots": rows[-20:]}, sort_keys=True), file=output)
    return rows


def take_lock(lock, wait_seconds, errors):
    deadline = time.monotonic() + max(wait_seconds, 0)
    waiting = False
    while True:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except OSError:
            if time.monotonic() >= deadline:
                return False
            if not waiting:
                print(f"BACKUP_WAITING another backup holds the lock; waiting up to {wait_seconds}s", file=errors, flush=True)
                waiting = True
            time.sleep(min(1, max(deadline - time.monotonic(), 0.1)))


def main(argv, clock=lambda: datetime.datetime.now(datetime.timezone.utc), output=sys.stdout, errors=sys.stderr, opener=urllib.request.urlopen):
    parser = argparse.ArgumentParser(prog="himawari-backup")
    parser.add_argument("--settings", default=DEFAULT_SETTINGS)
    commands = parser.add_subparsers(dest="command", required=True)
    run_parser = commands.add_parser("run")
    run_parser.add_argument("--reason", choices=("daily", "pre-deploy", "manual"), default="daily")
    run_parser.add_argument("--wait-seconds", type=int, default=0)
    commands.add_parser("drill")
    commands.add_parser("status")
    check_parser = commands.add_parser("check")
    check_parser.add_argument("--max-age-hours", type=int, default=26)
    arguments = parser.parse_args(argv)
    try:
        settings = load_settings(arguments.settings)
    except BackupError as error:
        print(str(error), file=errors)
        return 2
    lock_path = Path(settings["workRoot"]) / "backup.lock"
    lock_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(lock_path, "w") as lock:
        if not take_lock(lock, getattr(arguments, "wait_seconds", 0), errors):
            print("BACKUP_ALREADY_RUNNING", file=errors)
            return 75
        if arguments.command == "status":
            try:
                status(settings, output)
                return 0
            except BackupError as error:
                print(str(error), file=errors)
                return 1
        if arguments.command == "check":
            return check(settings, arguments.max_age_hours, clock, output, errors)
        ping(settings, "/start", opener=opener)
        try:
            if arguments.command == "run":
                summary = backup(settings, arguments.reason, clock, output)
            else:
                summary = drill(settings, clock, output)
        except (BackupError, OSError, ValueError, KeyError) as error:
            message = ("DRILL_FAILED " if arguments.command == "drill" else "BACKUP_FAILED ") + str(error)
            print(message, file=errors)
            ping(settings, "/fail", message, opener=opener)
            if arguments.command == "run":
                event = {"state": "failed", "job": "backup", "reason": arguments.reason, "code": error_code(error), "at": iso_now(clock)}
            else:
                event = {"state": "failed", "job": "drill", "code": error_code(error), "at": iso_now(clock)}
            alert(settings, event, errors)
            return 1
        ping(settings, "", json.dumps(summary, sort_keys=True), opener=opener)
        return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
