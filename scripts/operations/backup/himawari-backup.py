#!/usr/bin/python3
import argparse
import datetime
import fcntl
import filecmp
import json
import os
import pwd
import re
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DEFAULT_SETTINGS = "/etc/himawari-backup/settings.json"
SCHEDULED_TAGS = ("hourly", "daily", "pre-deploy", "manual")
REPLICA_DATABASE = Path("state") / "data" / "product.sqlite"
DELETION_LIST = Path("data") / "chat-deletions.json"
DELETION_LIST_TAG = "chat-deletions"
LOCK = "backup.lock"
ERASING = "account-erasing"
RCLONE_NOT_FOUND = 3
LOCAL_COPIES = (("data", "pre-migration-*"), ("", ".raw-restore-*-original"), ("", "recovery-points/*"), ("", "data.before-restore-*"), ("..", "*-evidence*/**/*-raw-schema*"))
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
    required = ("repository", "serviceAccount", "config", "stateRoot", "unitPath", "releasesRoot", "workRoot", "passwordFile", "rcloneConfig", "retention")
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


def release_name(settings):
    try:
        return serving_release(settings)[0].name
    except BackupError:
        return "unknown"


def database_path(settings):
    return Path(settings.get("database") or Path(settings["stateRoot"]) / "data" / "product.sqlite")


def replica_root(settings):
    return Path(settings["workRoot"]) / "replica"


def sqlite_rsync_path(settings):
    return settings.get("sqliteRsyncPath", "/usr/local/bin/sqlite3_rsync")


def prepare_replica(settings):
    work = Path(settings["workRoot"])
    root = replica_root(settings)
    data = root / REPLICA_DATABASE.parent
    data.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(work, 0o711)
    os.chmod(root, 0o711)
    os.chmod(root / "state", 0o711)
    account = pwd.getpwnam(settings["serviceAccount"])
    if os.getuid() == 0:
        os.chown(data, account.pw_uid, account.pw_gid)
    return root


def refresh_replica(settings):
    root = prepare_replica(settings)
    replica = root / REPLICA_DATABASE
    run(as_service(settings, [sqlite_rsync_path(settings), str(database_path(settings)), str(replica)]))
    for leftover in (Path(str(replica) + "-wal"), Path(str(replica) + "-journal")):
        if leftover.exists() and leftover.stat().st_size > 0:
            raise BackupError("BACKUP_REPLICA_NOT_SETTLED", leftover.name)
    return replica


def snapshot(settings):
    started = time.monotonic()
    replica = refresh_replica(settings)
    return {"path": str(replica), "bytes": replica.stat().st_size, "seconds": round(time.monotonic() - started, 3)}


def read_only(database):
    return sqlite3.connect("file:" + urllib.parse.quote(str(database)) + "?immutable=1", uri=True)


def inspect_database(database, check):
    connection = read_only(database)
    try:
        verdict = connection.execute("PRAGMA " + check).fetchall()
        if [row[0] for row in verdict] != ["ok"]:
            raise BackupError("BACKUP_REPLICA_DAMAGED", check)
        tables = [row[0] for row in connection.execute("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        counts = {name: connection.execute('SELECT count(*) FROM "' + name.replace('"', '""') + '"').fetchone()[0] for name in tables}
        page_size = connection.execute("PRAGMA page_size").fetchone()[0]
        pages = connection.execute("PRAGMA page_count").fetchone()[0]
        return {"rowCounts": counts, "sizeBytes": page_size * pages}
    finally:
        connection.close()


def copy_tree(source, destination):
    if not source.exists():
        return False
    if source.is_dir():
        shutil.copytree(source, destination, symlinks=True)
    else:
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)
    return True


def link_or_copy(source, destination):
    try:
        os.link(source, destination)
    except OSError:
        shutil.copy2(source, destination)


def refresh_files(settings, root):
    state = Path(settings["stateRoot"])
    ciphertext = root / "state" / "data" / "payload-ciphertext"
    for leftover in (ciphertext, root / "state" / DELETION_LIST, root / "state" / "authority.json", root / "state" / "configuration.json", root / "state" / "secrets", root / "config", root / "extra"):
        if leftover.is_dir():
            shutil.rmtree(leftover)
        elif leftover.exists():
            leftover.unlink()
    if (state / "data" / "payload-ciphertext").is_dir():
        shutil.copytree(state / "data" / "payload-ciphertext", ciphertext, symlinks=True, copy_function=link_or_copy)
    copy_tree(state / DELETION_LIST, root / "state" / DELETION_LIST)
    copy_tree(state / "authority.json", root / "state" / "authority.json")
    copy_tree(state / "configuration.json", root / "state" / "configuration.json")
    copy_tree(Path(secret_directory(settings)), root / "state" / "secrets")
    copy_tree(Path(settings["config"]), root / "config" / "config.json")
    extras = []
    for index, extra in enumerate(settings.get("extraPaths", [])):
        if copy_tree(Path(extra), root / "extra" / str(index) / Path(extra).name):
            extras.append(extra)
    return extras


def stage_bundle(settings, reason, clock):
    backup_id = "auto-" + reason + "-" + now_compact(clock)
    replica = refresh_replica(settings)
    inspected = inspect_database(replica, "quick_check")
    root = replica_root(settings)
    extras = refresh_files(settings, root)
    info = {
        "schema": "himawari.offsite-backup.v2",
        "backupId": backup_id,
        "reason": reason,
        "createdAt": clock().isoformat(),
        "release": release_name(settings),
        "stateRoot": settings["stateRoot"],
        "config": settings["config"],
        "serviceAccount": settings["serviceAccount"],
        "extraPaths": extras,
        "databaseBytes": inspected["sizeBytes"],
        "rowCounts": inspected["rowCounts"],
    }
    (root / "backup-info.json").write_text(json.dumps(info, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return root, info


def upload(settings, bundle, reason, backup_id):
    result = restic(settings, ["backup", "--json", "--host", settings.get("host", "himawari-production"), "--tag", reason, "--tag", backup_id, str(bundle)])
    summary = None
    for line in result.stdout.splitlines():
        try:
            item = json.loads(line)
        except ValueError:
            continue
        if item.get("message_type") == "summary":
            summary = item
    if not summary or not summary.get("snapshot_id"):
        raise BackupError("BACKUP_UPLOAD_NO_SNAPSHOT")
    return summary["snapshot_id"], summary.get("data_added")


def save_deletion_list(settings):
    current = Path(settings["stateRoot"]) / DELETION_LIST
    if not current.is_file():
        return False
    folder = Path(settings["workRoot"]) / DELETION_LIST_TAG
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    copy = folder / DELETION_LIST.name
    shutil.copyfile(current, copy)
    uploaded = folder.with_name(DELETION_LIST_TAG + "-uploaded.json")
    if uploaded.is_file() and filecmp.cmp(uploaded, copy, shallow=False):
        return False
    host = settings.get("host", "himawari-production")
    restic(settings, ["backup", "--json", "--host", host, "--tag", DELETION_LIST_TAG, str(folder)])
    restic(settings, ["forget", "--tag", DELETION_LIST_TAG, "--group-by", "host", "--keep-last", "1"])
    shutil.copyfile(copy, uploaded)
    return True


def expired_snapshots(settings, max_days, now):
    snapshots = json.loads(restic(settings, ["snapshots", "--json"]).stdout or "[]")
    dated = sorted((datetime.datetime.fromisoformat(re.sub(r"\.\d+", "", item["time"]).replace("Z", "+00:00")), item["id"], item.get("tags") or []) for item in snapshots if DELETION_LIST_TAG not in (item.get("tags") or []))
    return [(moment, identifier, tags) for moment, identifier, tags in dated[:-1] if now - moment > datetime.timedelta(days=max_days)]


def expired_local_copies(settings, max_days, now):
    state = Path(settings["stateRoot"])
    found = {path for folder, pattern in LOCAL_COPIES for path in (state / folder).resolve().glob(pattern) if path.is_dir() and not path.is_symlink()}
    outermost = [path for path in found if not found.intersection(path.parents)]
    dated = sorted((datetime.datetime.fromtimestamp(newest_change(path), datetime.timezone.utc), str(path)) for path in outermost)
    return [(moment, path) for moment, path in dated if now - moment > datetime.timedelta(days=max_days)]


def newest_change(folder):
    return max((entry.lstat().st_mtime for entry in folder.rglob("*") if entry.is_file()), default=folder.lstat().st_mtime)


def expiring(settings, max_days, clock):
    now = clock().astimezone(datetime.timezone.utc)
    return {
        "maxDays": max_days,
        "snapshots": [{"id": identifier, "time": iso_time(moment.isoformat()), "tags": tags} for moment, identifier, tags in expired_snapshots(settings, max_days, now)],
        "localCopies": [{"path": path, "time": iso_time(moment.isoformat())} for moment, path in expired_local_copies(settings, max_days, now)],
    }


def apply_max_age(settings, clock):
    retention = settings["retention"]
    snapshots = expiring(settings, retention["maxDays"], clock)["snapshots"] if "maxDays" in retention else []
    if snapshots:
        restic(settings, ["forget", *(item["id"] for item in snapshots)])
    now = clock().astimezone(datetime.timezone.utc)
    copies = expired_local_copies(settings, retention["localMaxDays"], now) if "localMaxDays" in retention else []
    for _, path in copies:
        shutil.rmtree(path)
    return {"snapshots": snapshots, "localCopies": [{"path": path, "time": iso_time(moment.isoformat())} for moment, path in copies]}


def apply_retention(settings, clock):
    retention = settings["retention"]
    scheduled = ["--tag", "hourly", "--tag", "daily", "--group-by", "host", "--keep-hourly", str(retention["hourly"]), "--keep-daily", str(retention["daily"]), "--keep-weekly", str(retention["weekly"])]
    restic(settings, ["forget", *scheduled])
    restic(settings, ["forget", "--tag", "pre-deploy", "--group-by", "host", "--keep-last", str(retention["preDeploy"])])
    restic(settings, ["forget", "--tag", "manual", "--group-by", "host", "--keep-last", str(retention["manual"])])
    restic(settings, ["forget", "--tag", "drill", "--group-by", "host", "--keep-last", str(retention["drill"])])
    expired = apply_max_age(settings, clock)
    restic(settings, ["prune", *(["--max-unused", "0"] if "maxDays" in retention else [])])
    return expired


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
    if event.get("job") == "backup" and event.get("reason") == "hourly":
        return False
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
        result = restic(settings, ["snapshots", "--json"])
        times = [datetime.datetime.fromisoformat(item["time"].replace("Z", "+00:00")) for item in json.loads(result.stdout or "[]") if set(SCHEDULED_TAGS) & set(item.get("tags") or [])]
    except (BackupError, ValueError, KeyError, TypeError, AttributeError) as error:
        print("BACKUP_CHECK_FAILED " + error_code(error), file=errors)
        alert(settings, {"state": "failed", "job": "check", "code": error_code(error), "at": iso_now(clock)}, errors)
        return 1
    latest = max(times) if times else None
    if latest is not None and now - latest <= datetime.timedelta(hours=max_age_hours):
        print("BACKUP_CHECK_OK " + json.dumps({"lastSuccess": iso_time(latest.isoformat()), "maxAgeHours": max_age_hours}, sort_keys=True), file=output)
        return 0
    last = iso_time(latest.isoformat()) if latest is not None else None
    print("BACKUP_CHECK_STALE " + json.dumps({"lastSuccess": last, "maxAgeHours": max_age_hours}, sort_keys=True), file=output)
    alert(settings, {"state": "stale", "lastSuccessAt": last, "at": iso_now(clock)}, errors)
    return 1


def largest_tables(row_counts, limit=8):
    ranked = sorted(row_counts.items(), key=lambda item: (-item[1], item[0]))
    return {"totalRows": sum(row_counts.values()), "tables": len(row_counts), "largest": dict(ranked[:limit])}


def backup(settings, reason, clock, output):
    ensure_repository(settings)
    started = time.monotonic()
    bundle, info = stage_bundle(settings, reason, clock)
    snapshot, added = upload(settings, bundle, reason, info["backupId"])
    save_deletion_list(settings)
    summary = {"result": "passed", "reason": reason, "backupId": info["backupId"], "snapshot": snapshot, "release": info["release"], "databaseBytes": info["databaseBytes"], "uploadedBytes": added, "seconds": round(time.monotonic() - started, 1), "rows": largest_tables(info["rowCounts"])}
    print("BACKUP_PASSED " + json.dumps(summary, sort_keys=True), file=output)
    return summary


def maintain(settings, clock, output):
    expired = apply_retention(settings, clock)
    print("BACKUP_MAINTAINED " + json.dumps({"retention": settings["retention"], "expired": expired}, sort_keys=True), file=output)
    return 0


def drill(settings, clock, output):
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
        database = bundle / REPLICA_DATABASE
        if not database.is_file():
            raise BackupError("DRILL_DATABASE_MISSING", str(REPLICA_DATABASE))
        restored = inspect_database(database, "integrity_check")
        if restored["rowCounts"] != info["rowCounts"]:
            raise BackupError("DRILL_ROW_COUNTS_DIFFER", info["backupId"])
        if sum(restored["rowCounts"].values()) == 0:
            raise BackupError("DRILL_EMPTY_DATABASE")
        lists = [bundle / "state" / DELETION_LIST] if (Path(settings["stateRoot"]) / DELETION_LIST).is_file() else []
        for required in (bundle / "state" / "secrets", bundle / "config" / "config.json", *lists):
            if not required.exists():
                raise BackupError("DRILL_FILE_MISSING", str(required.relative_to(bundle)))
        json.loads((bundle / "config" / "config.json").read_text(encoding="utf-8"))
        restic(settings, ["check", "--read-data-subset", settings.get("checkSubset", "10%")])
        result_summary = {"result": "passed", "backupId": info["backupId"], "snapshot": summary["snapshot"], "release": info["release"], "rows": largest_tables(restored["rowCounts"])}
        print("DRILL_PASSED " + json.dumps(result_summary, sort_keys=True), file=output)
        return result_summary
    finally:
        shutil.rmtree(target, ignore_errors=True)


def status(settings, output):
    result = restic(settings, ["snapshots", "--json"])
    snapshots = json.loads(result.stdout or "[]")
    lists = [item.get("time") for item in snapshots if DELETION_LIST_TAG in (item.get("tags") or [])]
    rows = [{"id": item.get("short_id"), "time": item.get("time"), "tags": item.get("tags", [])} for item in snapshots if DELETION_LIST_TAG not in (item.get("tags") or [])]
    print("BACKUP_STATUS " + json.dumps({"count": len(rows), "snapshots": rows[-20:], "deletionListAt": max(lists, default=None)}, sort_keys=True), file=output)
    return rows


def replace_password(settings):
    path = Path(settings["passwordFile"])
    staged = Path(str(path) + ".new")
    staged.unlink(missing_ok=True)
    descriptor = os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        handle.write(secrets.token_urlsafe(48))
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(staged, path)


def rclone(settings, arguments):
    return run([settings.get("rclonePath", "/usr/local/bin/rclone"), *arguments], {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": "/root", "RCLONE_CONFIG": settings["rcloneConfig"]}, check=False)


def repository_files(settings, remote):
    listing = rclone(settings, ["lsf", "--recursive", "--files-only", remote])
    if listing.returncode == RCLONE_NOT_FOUND:
        return []
    if listing.returncode != 0:
        raise BackupError("BACKUP_ERASE_UNREADABLE", (listing.stderr or "").strip()[-500:])
    return listing.stdout.splitlines()


def erase_repository(settings):
    kind, _, remote = settings["repository"].partition(":")
    if kind != "rclone" or not remote.partition(":")[2].strip("/"):
        raise BackupError("BACKUP_ERASE_REPOSITORY_UNKNOWN", settings["repository"])
    files = repository_files(settings, remote)
    if files:
        purge = rclone(settings, ["purge", remote])
        if purge.returncode != 0:
            raise BackupError("BACKUP_ERASE_FAILED", (purge.stderr or "").strip()[-500:])
        left = repository_files(settings, remote)
        if left:
            raise BackupError("BACKUP_ERASE_INCOMPLETE", str(len(left)) + " files left")
    return len(files)


def erase(settings, output):
    work = Path(settings["workRoot"])
    (work / ERASING).touch(mode=0o600)
    files = erase_repository(settings)
    for child in work.iterdir():
        if child.name in (LOCK, ERASING):
            continue
        if child.is_dir() and not child.is_symlink():
            shutil.rmtree(child)
        else:
            child.unlink()
    replace_password(settings)
    print("BACKUP_ERASED " + json.dumps({"files": files}), file=output)


def resume(settings, output):
    (Path(settings["workRoot"]) / ERASING).unlink(missing_ok=True)
    print("BACKUP_RESUMED", file=output)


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
    run_parser.add_argument("--reason", choices=("hourly", "pre-deploy", "manual"), default="hourly")
    run_parser.add_argument("--wait-seconds", type=int, default=0)
    commands.add_parser("drill")
    snapshot_parser = commands.add_parser("snapshot")
    snapshot_parser.add_argument("--wait-seconds", type=int, default=0)
    commands.add_parser("maintain")
    erase_parser = commands.add_parser("erase")
    erase_parser.add_argument("--wait-seconds", type=int, default=0)
    commands.add_parser("resume")
    commands.add_parser("status")
    deletions_parser = commands.add_parser("deletions")
    deletions_parser.add_argument("--wait-seconds", type=int, default=0)
    expiring_parser = commands.add_parser("expiring")
    expiring_parser.add_argument("--max-days", type=int, required=True)
    check_parser = commands.add_parser("check")
    check_parser.add_argument("--max-age-hours", type=int, default=26)
    arguments = parser.parse_args(argv)
    try:
        settings = load_settings(arguments.settings)
    except BackupError as error:
        print(str(error), file=errors)
        return 2
    lock_path = Path(settings["workRoot"]) / LOCK
    lock_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(lock_path, "w") as lock:
        if not take_lock(lock, getattr(arguments, "wait_seconds", 0), errors):
            print("BACKUP_ALREADY_RUNNING", file=errors)
            return 75
        if arguments.command in ("erase", "resume"):
            try:
                (erase if arguments.command == "erase" else resume)(settings, output)
                return 0
            except (BackupError, OSError) as error:
                print("BACKUP_ERASE_FAILED " + str(error), file=errors)
                return 1
        if arguments.command != "status" and (lock_path.parent / ERASING).exists():
            print("BACKUP_ACCOUNT_ERASING nothing is backed up until the deleted account is gone", file=errors)
            return 0 if arguments.command == "check" else 75
        if arguments.command == "status":
            try:
                status(settings, output)
                return 0
            except BackupError as error:
                print(str(error), file=errors)
                return 1
        if arguments.command == "check":
            return check(settings, arguments.max_age_hours, clock, output, errors)
        if arguments.command == "snapshot":
            try:
                print("BACKUP_SNAPSHOT " + json.dumps(snapshot(settings), sort_keys=True), file=output)
                return 0
            except (BackupError, OSError) as error:
                print("BACKUP_SNAPSHOT_FAILED " + str(error), file=errors)
                return 1
        if arguments.command == "deletions":
            try:
                print("BACKUP_DELETIONS " + ("SAVED" if save_deletion_list(settings) else "UNCHANGED"), file=output)
                return 0
            except (BackupError, OSError) as error:
                print("BACKUP_DELETIONS_FAILED " + str(error), file=errors)
                return 1
        if arguments.command == "expiring":
            try:
                print("BACKUP_EXPIRING " + json.dumps(expiring(settings, arguments.max_days, clock), sort_keys=True), file=output)
                return 0
            except (BackupError, OSError, ValueError, KeyError) as error:
                print("BACKUP_EXPIRING_FAILED " + str(error), file=errors)
                return 1
        if arguments.command == "maintain":
            try:
                return maintain(settings, clock, output)
            except (BackupError, OSError, ValueError, KeyError) as error:
                print("BACKUP_MAINTAIN_FAILED " + str(error), file=errors)
                return 1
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
