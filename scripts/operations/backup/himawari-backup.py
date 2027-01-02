#!/usr/bin/python3
import argparse
import contextlib
import datetime
import errno
import fcntl
import filecmp
import glob
import json
import os
import pwd
import re
import resource
import secrets
import shutil
import sqlite3
import stat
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
LIVE_DATABASES = "live-databases"
REPLICA_DATABASE = Path("state") / "data" / "product.sqlite"
CONFIGURATION = "configuration.json"
HELD_IN_MEMORY = "/dev/shm"
DELETION_LIST = Path("data") / "chat-deletions.json"
DELETION_LIST_TAG = "chat-deletions"
LOCK = "backup.lock"
ERASING = "account-erasing"
RCLONE_NOT_FOUND = 3
CLOUDFLARE_REMOTE = "himawari-cloudflare"
LOCKED_COPIES_NOTE = "locked-backups.json"
LOCKED_TAG = "locked"
RESTIC_LOCKS = "locks"
PROBE = "probe"
FOLLOW_TAG = "follow"
FOLLOW_UNIT = "himawari-follow.service"
FOLLOW_STATUS = "status.json"
FOLLOW_TOLD = "told.json"
RESTORE_DRILL = "restore-drill"
RESTORE_DRILL_NOTE = "restore-drill.json"
NEWEST_COPIES = "newest-copies.json"
ANY_COPY = "every"
NEVER_GOT_TO_RESTORE = ("RESTORE_DRILL_CUT_OFF", "BACKUP_REPOSITORY_UNREACHABLE")
RESTORE_DRILL_UNITS = ("himawari-restore-drill.service", "himawari-restore-sandbox.service")
RESTORE_DRILL_ENDS_WITHIN = datetime.timedelta(hours=4)
LOCKED_REFUSAL = "ObjectLockedByBucketPolicy"
DAYS_IN_ONE_REPOSITORY = 7
GIVE_UP_SOON = ("--retries", "1", "--low-level-retries", "2", "--contimeout", "15s", "--timeout", "1m")
SQLITE_HEADER = b"SQLite format 3\0"
SQLITE_SMALLEST_PAGE = 512
SQLITE_COMPANIONS = ("-wal", "-journal")
SETTLED_FOR_SECONDS = 0.05
SETTLE_WITHIN_SECONDS = 20
FILES_CHANGED_UNDER_RESTIC = 3
ONLINE_COPY = """import sqlite3, sys, urllib.parse
source = sqlite3.connect("file:" + urllib.parse.quote(sys.argv[1]) + "?mode=rw", uri=True, timeout=30)
source.execute("PRAGMA query_only = ON")
copy = sqlite3.connect(sys.argv[2])
copy.execute("PRAGMA journal_mode = OFF")
source.backup(copy)
copy.close()
source.close()
"""
DISK_IMAGES = (("disk.img", "home"), ("drafts.img", "drafts"))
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
    required = ("repository", "serviceAccount", "config", "stateRoot", "unitPath", "releasesRoot", "workRoot", "passwordFile", "rcloneConfig", "retention", "sources", "notBackedUp")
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
    current = Path(settings["releasesRoot"]).parent / "current"
    release = current.resolve() if current.is_symlink() else release_named_by_the_unit(settings)
    cli = release / "bin" / "himawari"
    if not cli.is_file():
        raise BackupError("BACKUP_CLI_MISSING", str(cli))
    return release, cli


def release_named_by_the_unit(settings):
    try:
        unit = Path(settings["unitPath"]).read_text(encoding="utf-8")
    except OSError as error:
        raise BackupError("BACKUP_RELEASE_UNKNOWN", settings["unitPath"]) from error
    pattern = re.escape(settings["releasesRoot"].rstrip("/")) + r"/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-z]{3,40}"
    match = re.search(pattern, unit)
    if not match:
        raise BackupError("BACKUP_RELEASE_UNKNOWN", "no release path in " + settings["unitPath"])
    return Path(match.group(0))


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
        "PATH": os.pathsep.join([*([str(Path(settings["rclonePath"]).parent)] if "rclonePath" in settings else []), "/usr/local/bin:/usr/bin:/bin"]),
        "HOME": "/root",
        "RESTIC_REPOSITORY": settings["repository"],
        "RESTIC_PASSWORD_FILE": settings["passwordFile"],
        "RCLONE_CONFIG": settings["rcloneConfig"],
        "RESTIC_CACHE_DIR": str(Path(settings["workRoot"]) / "cache"),
        "TMPDIR": HELD_IN_MEMORY,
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


def source_roots(settings):
    found = {path for pattern in settings["sources"] for path in glob.glob(pattern)}
    found.update(path for path in settings.get("extraPaths", []) if os.path.lexists(path))
    left_out = left_out_matcher(settings)
    found = {path for path in found if not left_out(path)}
    return sorted(path for path in found if not any(path != other and path.startswith(other + "/") for other in found))


def left_out_matcher(settings):
    patterns = [entry["path"] for entry in settings["notBackedUp"]]
    expression = re.compile("|".join("(?:" + re.escape(pattern).replace(r"\*", "[^/]*") + ")" for pattern in patterns) or r"(?!)")
    return lambda path: expression.fullmatch(path) is not None


def walk_sources(settings):
    left_out = left_out_matcher(settings)
    pending = source_roots(settings)
    while pending:
        path = pending.pop()
        try:
            details = os.lstat(path)
        except FileNotFoundError:
            continue
        yield path, details
        if not stat.S_ISDIR(details.st_mode):
            continue
        try:
            names = os.listdir(path)
        except FileNotFoundError:
            continue
        pending.extend(child for child in (os.path.join(path, name) for name in names) if not left_out(child))


def mount_computer_disks(settings):
    directory = settings.get("computersDirectory")
    if not directory:
        return []
    images = [(image, image.with_name(folder)) for name, folder in DISK_IMAGES for image in sorted(Path(directory).glob("computers/*/" + name))]
    if not images:
        return []
    try:
        os.unshare(os.CLONE_NEWNS)
    except OSError as error:
        raise BackupError("BACKUP_COMPUTER_DISKS_UNREADABLE", "no separate mount view: " + str(error)) from error
    run(["/usr/bin/mount", "--make-rprivate", "/"])
    mounted = []
    for image, folder in images:
        if os.path.ismount(folder):
            continue
        if not image.exists():
            continue
        folder.mkdir(mode=0o700, exist_ok=True)
        result = run(["/usr/bin/mount", "-o", "loop,nosuid,nodev", str(image), str(folder)], check=False)
        if result.returncode != 0 and image.exists():
            raise BackupError("BACKUP_COMPUTER_DISKS_UNREADABLE", image.parent.name + " " + (result.stderr or "").strip()[-500:])
        mounted.append(str(folder))
    return mounted


def file_stamp(path):
    try:
        details = os.lstat(path)
    except FileNotFoundError:
        return None
    return (details.st_ino, details.st_size, details.st_mtime_ns, details.st_ctime_ns) if stat.S_ISREG(details.st_mode) else None


def holds_sqlite(path, details):
    if not stat.S_ISREG(details.st_mode) or details.st_size < SQLITE_SMALLEST_PAGE or details.st_size % SQLITE_SMALLEST_PAGE:
        return False
    try:
        with open(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as handle:
            return handle.read(len(SQLITE_HEADER)) == SQLITE_HEADER
    except OSError as error:
        if error.errno in (errno.ENOENT, errno.ELOOP):
            return False
        raise


def copy_regular_file(source, destination):
    details = os.lstat(source)
    with open(os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as reader, open(destination, "wb") as writer:
        shutil.copyfileobj(reader, writer, 1024 * 1024)
    os.chmod(destination, stat.S_IMODE(details.st_mode) & 0o777)
    if os.getuid() == 0:
        os.chown(destination, details.st_uid, details.st_gid)


def copy_settled_database(source, destination, sleep=time.sleep):
    family = [source, *(source + companion for companion in SQLITE_COMPANIONS)]
    deadline = time.monotonic() + SETTLE_WITHIN_SECONDS
    while time.monotonic() < deadline:
        before = [file_stamp(path) for path in family]
        if before[0] is None:
            return None
        newest = max(max(stamp[2], stamp[3]) for stamp in before if stamp)
        if time.time() - newest / 1e9 < SETTLED_FOR_SECONDS:
            sleep(SETTLED_FOR_SECONDS)
            continue
        try:
            for path, stamp in zip(family, before):
                copy = destination + path[len(source):]
                if stamp is None:
                    Path(copy).unlink(missing_ok=True)
                else:
                    copy_regular_file(path, copy)
        except FileNotFoundError:
            continue
        if [file_stamp(path) for path in family] == before:
            return True
    for path in family:
        Path(destination + path[len(source):]).unlink(missing_ok=True)
    return False


def copy_open_database(source, details, destination):
    descriptor = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    os.close(descriptor)
    account = {}
    if os.getuid() == 0:
        os.chown(destination, details.st_uid, details.st_gid)
        account = {"user": details.st_uid, "group": details.st_gid, "extra_groups": []}
    result = subprocess.run(["/usr/bin/python3", "-I", "-c", ONLINE_COPY, source, destination], capture_output=True, text=True, cwd="/", env={"PATH": "/usr/bin:/bin"}, **account)
    if result.returncode != 0:
        Path(destination).unlink()
        return False if os.path.lexists(source) else None
    os.chmod(destination, stat.S_IMODE(details.st_mode) & 0o777)
    return True


def stage_live_databases(settings, root):
    computers = settings.get("computersDirectory")
    target = str(root / LIVE_DATABASES)
    copied, as_they_are = [], []
    os.umask(0o066)
    for path, details in walk_sources(settings):
        if not holds_sqlite(path, details):
            continue
        destination = target + path
        os.makedirs(os.path.dirname(destination), exist_ok=True)
        inside_computer = computers and path.startswith(computers.rstrip("/") + "/")
        done = copy_settled_database(path, destination) if inside_computer else copy_open_database(path, details, destination)
        if done is not None:
            (copied if done else as_they_are).append(path)
    return copied, as_they_are


def clear_staging(root):
    keep = root / REPLICA_DATABASE
    for child in (*root.iterdir(), *(root / "state").iterdir(), *keep.parent.iterdir()):
        if child == keep or child in keep.parents or child.name.startswith(keep.name + "-"):
            continue
        if child.is_dir() and not child.is_symlink():
            shutil.rmtree(child)
        else:
            child.unlink()


def restic_excludes(settings, bundle):
    holds_bundle = [str(parent) for parent in (bundle, *bundle.parents)]
    return [part for entry in settings["notBackedUp"] if not any(left_out_matcher({"notBackedUp": [entry]})(folder) for folder in holds_bundle) for part in ("--exclude", entry["path"])]


def disk_megabytes():
    used = [resource.getrusage(who) for who in (resource.RUSAGE_SELF, resource.RUSAGE_CHILDREN)]
    return [sum(getattr(one, name) for one in used) / 2048 for name in ("ru_inblock", "ru_oublock")]


@contextlib.contextmanager
def timed(steps, name):
    began, before = time.monotonic(), disk_megabytes()
    try:
        yield
    finally:
        read, written = (round(now - then) for now, then in zip(disk_megabytes(), before))
        steps[name] = {"seconds": round(time.monotonic() - began, 1), "readMB": read, "writtenMB": written}


def stage_bundle(settings, reason, clock, steps):
    backup_id = "auto-" + reason + "-" + now_compact(clock)
    with timed(steps, "copyDatabase"):
        replica = refresh_replica(settings)
    with timed(steps, "checkDatabase"):
        inspected = inspect_database(replica, "quick_check")
    root = replica_root(settings)
    with timed(steps, "copyOtherDatabases"):
        clear_staging(root)
        mount_computer_disks(settings)
        copied, as_they_are = stage_live_databases(settings, root)
    info = {
        "schema": "himawari.offsite-backup.v3",
        "backupId": backup_id,
        "reason": reason,
        "createdAt": clock().isoformat(),
        "release": release_name(settings),
        "stateRoot": settings["stateRoot"],
        "config": settings["config"],
        "serviceAccount": settings["serviceAccount"],
        "sources": source_roots(settings),
        "liveDatabases": copied,
        "databasesCopiedAsFiles": as_they_are,
        "databaseBytes": inspected["sizeBytes"],
        "rowCounts": inspected["rowCounts"],
    }
    (root / "backup-info.json").write_text(json.dumps(info, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    shutil.copyfile(settings["config"], root / CONFIGURATION)
    return root, info


def put_configuration_back(settings, target, bundle):
    kept = bundle / CONFIGURATION
    place = Path(str(target) + settings["config"])
    if kept.is_file():
        place.parent.mkdir(parents=True, exist_ok=True)
        os.replace(kept, place)
    return place


def newest_snapshot(settings):
    snapshots = json.loads(restic(settings, ["snapshots", "--json"]).stdout or "[]")
    dated = [(item["time"], item["id"]) for item in snapshots if DELETION_LIST_TAG not in (item.get("tags") or [])]
    return max(dated)[1] if dated else None


def json_lines(text):
    for line in (text or "").splitlines():
        try:
            item = json.loads(line)
        except ValueError:
            continue
        if isinstance(item, dict):
            yield item


def refuse_unread_files(result):
    if result.returncode == 0:
        return
    if result.returncode != FILES_CHANGED_UNDER_RESTIC:
        raise BackupError("BACKUP_COMMAND_FAILED", "restic backup exit=" + str(result.returncode) + " " + (result.stderr or "").strip()[-2000:])
    failed = [item.get("item") for item in json_lines(result.stdout + "\n" + result.stderr) if item.get("message_type") == "error"]
    unread = [path for path in failed if not path or os.path.lexists(path)]
    if unread or not failed:
        raise BackupError("BACKUP_FILES_UNREADABLE", str(len(unread)) + " of " + str(len(failed)) + " still there " + ",".join(str(path) for path in unread[:5]))


def comparable(path):
    return os.fsencode(path).decode("utf-8", "replace").replace("\ufffd", "")


def not_covered(settings, snapshot, began):
    listed = restic(settings, ["ls", "--json", snapshot]).stdout
    covered = {comparable(item["path"]) for item in json_lines(listed) if "path" in item}
    missing = [path for path, details in walk_sources(settings) if not stat.S_ISSOCK(details.st_mode) and comparable(path) not in covered and max(details.st_ctime, details.st_mtime) < began]
    return [path for path in missing if os.path.lexists(path)]


def stale_entries(settings):
    return [entry["path"] for entry in settings["notBackedUp"] if not glob.glob(entry["path"], include_hidden=True)]


def upload(settings, bundle, reason, backup_id):
    parent = newest_snapshot(settings)
    result = restic(settings, ["backup", "--json", "--host", settings.get("host", "himawari-production"), "--tag", reason, "--tag", backup_id, *(["--parent", parent] if parent else []), *restic_excludes(settings, bundle), str(bundle), *source_roots(settings)], check=False)
    refuse_unread_files(result)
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


def locked_plan(settings):
    plan = settings.get("locked")
    return plan if plan and Path(plan["rcloneConfig"]).is_file() else None


def follow_plan(settings):
    plan = settings.get("follow")
    return plan if plan and Path(plan["rcloneConfig"]).is_file() else None


def write_json(path, value):
    staged = Path(str(path) + ".new")
    staged.write_text(json.dumps(value, sort_keys=True), encoding="utf-8")
    os.replace(staged, path)


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8")) if Path(path).is_file() else {}


def follow_status(settings):
    return read_json(Path(follow_plan(settings)["stateDirectory"]) / FOLLOW_STATUS)


def follow_report(settings, clock):
    plan = follow_plan(settings)
    if not plan:
        return {"state": "not-installed"}
    known = follow_status(settings)
    since = known.get("followedAt") or known.get("startedAt")
    return {"state": "read", "followedAt": seconds_as_time(known.get("followedAt")), "behindSeconds": None if since is None else max(0, round(clock().timestamp() - since))}


def seconds_as_time(value):
    return None if value is None else iso_time(datetime.datetime.fromtimestamp(value, datetime.timezone.utc).isoformat())


def systemctl(settings, *arguments):
    return run([settings.get("systemctlPath", "/usr/bin/systemctl"), *arguments], {"PATH": "/usr/bin:/bin"}, check=False)


def tell_once(settings, note, event, errors, again=False):
    known = read_json(note) if Path(note).is_file() else None
    fresh = known is None or known.get("state", event["state"]) != event["state"]
    told_now = (fresh or (again and not known.get("toldSinceItWasFine", True))) and alert(settings, event, errors)
    if fresh and not told_now:
        return
    write_json(note, {
        "state": event["state"],
        "since": event["at"] if fresh else known.get("since", event["at"]),
        "last": event["at"],
        "toldSinceItWasFine": told_now or known.get("toldSinceItWasFine", True),
    })


def fine_again(settings, note, steady_for, named, clock, errors):
    if not Path(note).is_file():
        return
    now = iso_now(clock)
    known = {"since": now, "last": now, **read_json(note), "toldSinceItWasFine": False}
    steady = clock() - parsed_time(known["last"])
    hours = {"steadyHours": int(steady.total_seconds() // 3600)} if steady_for else {}
    if steady < steady_for or not alert(settings, {"state": "recovered", "since": known["since"], "at": now, **hours, **named}, errors):
        write_json(note, known)
    else:
        Path(note).unlink()


def follow_running_seconds(settings, clock):
    answer = systemctl(settings, "show", FOLLOW_UNIT, "--property=ActiveState", "--property=ActiveEnterTimestamp", "--timestamp=unix")
    said = dict(line.split("=", 1) for line in answer.stdout.splitlines() if "=" in line)
    if said.get("ActiveState") != "active":
        return 0
    return clock().timestamp() - int(said["ActiveEnterTimestamp"].removeprefix("@"))


def check_follow(settings, clock, output, errors):
    plan = follow_plan(settings)
    if not plan:
        return 0
    report = follow_report(settings, clock)
    had_time_to_catch_up = follow_running_seconds(settings, clock) > plan["staleAfterSeconds"]
    allowed = plan["staleAfterSeconds"] if had_time_to_catch_up else plan["pausedAtMostSeconds"]
    told = Path(plan["stateDirectory"]) / FOLLOW_TOLD
    behind = report["behindSeconds"]
    if behind is None or behind <= allowed:
        fine_again(settings, told, datetime.timedelta(hours=plan["fullCopyEveryHours"]), {"copy": FOLLOW_TAG}, clock, errors)
        print("BACKUP_FOLLOW_OK " + json.dumps(report, sort_keys=True), file=output)
        return 0
    print("BACKUP_FOLLOW_BEHIND " + json.dumps(report, sort_keys=True), file=output)
    event = {"state": "stale", "copy": FOLLOW_TAG, "lastSuccessAt": report["followedAt"], "at": iso_now(clock)}
    tell_once(settings, told, event, errors, again=behind > plan["pausedAtMostSeconds"])
    return 1


def restore_drill_note(settings):
    return read_json(Path(settings["workRoot"]) / RESTORE_DRILL_NOTE)


def note_restore_drill(settings, note):
    write_json(Path(settings["workRoot"]) / RESTORE_DRILL_NOTE, note)


def tell_restore_drill_failed(settings, code, clock, errors):
    note_restore_drill(settings, {"state": "failed", "code": code, "at": iso_now(clock)})
    tell_cannot_restore(settings, {"copy": LOCKED_TAG}, code, clock, errors)


def cannot_restore_note(settings, named):
    return Path(settings["workRoot"]) / ("told-drill-" + named.get("copy", "scheduled") + ".json")


def tell_cannot_restore(settings, named, code, clock, errors):
    unfinished = {"unfinished": True} if code in NEVER_GOT_TO_RESTORE else {}
    event = {"state": "failed", "job": "drill", "code": code, "at": iso_now(clock), **unfinished, **named}
    note = cannot_restore_note(settings, named)
    if alert(settings, event, errors) and not unfinished and not note.is_file():
        write_json(note, {"since": event["at"]})


def restored_again(settings, named, clock, errors):
    note = cannot_restore_note(settings, named)
    if note.is_file() and alert(settings, {"state": "recovered", "job": "drill", "since": read_json(note)["since"], "at": iso_now(clock), **named}, errors):
        note.unlink()


def check_restore_drill_ended(settings, clock, errors):
    note = restore_drill_note(settings)
    if note.get("state") != "running" or clock() - parsed_time(note["at"]) < RESTORE_DRILL_ENDS_WITHIN:
        return 0
    print("RESTORE_DRILL_CUT_OFF " + json.dumps(note, sort_keys=True), file=errors)
    tell_restore_drill_failed(settings, "RESTORE_DRILL_CUT_OFF", clock, errors)
    return 1


def erase_follow(settings):
    plan = follow_plan(settings)
    if not plan:
        return 0
    systemctl(settings, "stop", FOLLOW_UNIT)
    files = erase_repository(dict(settings, repository="rclone:" + CLOUDFLARE_REMOTE + ":" + plan["bucket"] + "/", rcloneConfig=plan["rcloneConfig"]))
    shutil.rmtree(plan["stateDirectory"], ignore_errors=True)
    return files


def locked_repositories(settings, clock, every=False):
    plan = locked_plan(settings)
    week = (clock().astimezone(datetime.timezone.utc).date().toordinal() - 1) // DAYS_IN_ONE_REPOSITORY
    order = [week % plan["weeklyRepositories"], *range(plan["weeklyRepositories"], plan["repositories"])]
    for name in range(plan["repositories"]) if every else order:
        yield dict(settings, repository="rclone:" + CLOUDFLARE_REMOTE + ":" + plan["bucket"] + "/" + str(name), rcloneConfig=plan["rcloneConfig"])


def in_repository(settings):
    remote = settings["repository"].partition(":")[2]
    listing = rclone(settings, ["lsjson", *GIVE_UP_SOON, "--use-server-modtime", remote])
    if listing.returncode == RCLONE_NOT_FOUND:
        return []
    if listing.returncode != 0:
        raise BackupError("BACKUP_REPOSITORY_UNREACHABLE", (listing.stderr or "").strip()[-500:])
    return json.loads(listing.stdout or "[]")


def started_at(contents):
    return next((parsed_time(item["ModTime"]) for item in contents if item["Name"] == "config" and not item["IsDir"]), None)


def open_locked_repository(settings, clock):
    now = clock().astimezone(datetime.timezone.utc)
    skipped = []
    for candidate in locked_repositories(settings, clock):
        contents = [item for item in in_repository(candidate) if item["Name"] not in (RESTIC_LOCKS, PROBE)]
        name = candidate["repository"].rpartition("/")[2]
        if not contents:
            restic(candidate, ["init"])
            return candidate
        started = started_at(contents)
        if started is None or now - started >= datetime.timedelta(days=DAYS_IN_ONE_REPOSITORY + 1):
            skipped.append(name + " still holds an earlier week")
            continue
        try:
            restic(candidate, ["cat", "config", "--no-lock"])
        except BackupError as error:
            if "wrong password" not in str(error) and "no key found" not in str(error):
                raise
            skipped.append(name + " was made with another password")
            continue
        return candidate
    raise BackupError("BACKUP_LOCKED_NO_ROOM", "; ".join(skipped))


def newest_locked_copy(settings, clock):
    found = []
    for candidate in locked_repositories(settings, clock):
        found.extend(repository_snapshots(candidate))
    return max((item[0] for item in found), default=None)


def repository_snapshots(settings):
    if started_at(in_repository(settings)) is None:
        return []
    listed = restic(settings, ["snapshots", "--json", "--no-lock"], check=False)
    if listed.returncode != 0:
        detail = (listed.stderr or "").lower()
        if any(known in detail for known in ("does not exist", "is there a repository", "not found", "wrong password", "no key found")):
            return []
        raise BackupError("BACKUP_REPOSITORY_UNREACHABLE", detail.strip()[-500:])
    return [(parsed_time(item["time"]), item["id"]) for item in json.loads(listed.stdout or "[]")]


def parsed_time(value):
    return datetime.datetime.fromisoformat(re.sub(r"\.\d+", "", value).replace("Z", "+00:00"))


def say_how_long_locked_copies_stay(settings):
    note = Path(settings["stateRoot"]) / LOCKED_COPIES_NOTE
    if not locked_plan(settings):
        if os.path.lexists(note):
            run(as_service(settings, ["/bin/rm", "-f", str(note)]))
        return
    wanted = json.dumps({"goneWithinDays": settings["retention"]["maxDays"]})
    if not note.is_file() or note.read_text(encoding="utf-8") != wanted:
        run(as_service(settings, ["/bin/sh", "-c", 'cat > "$1.new" && mv -f "$1.new" "$1"', "sh", str(note)]), input_text=wanted)


def copy_to_locked(settings, bundle, info, clock, output):
    plan = locked_plan(settings)
    if not plan:
        return None
    now = clock().astimezone(datetime.timezone.utc)
    started = time.monotonic()
    repository = open_locked_repository(settings, clock)
    newest = max((moment for moment, _ in repository_snapshots(repository)), default=None)
    if newest and now - newest < datetime.timedelta(hours=plan["everyHours"]):
        return None
    snapshot, added = upload(repository, bundle, LOCKED_TAG, info["backupId"])
    summary = {"result": "passed", "repository": repository["repository"].rpartition("/")[2], "snapshot": snapshot, "backupId": info["backupId"], "uploadedBytes": added, "seconds": round(time.monotonic() - started, 1)}
    print("BACKUP_LOCKED_COPY " + json.dumps(summary, sort_keys=True), file=output)
    return summary


def cannot_change(settings, path, action, expected):
    remote = CLOUDFLARE_REMOTE + ":" + locked_plan(settings)["bucket"] + "/" + path
    refused = rclone(settings, [action, *GIVE_UP_SOON, remote], input_text="changed" if action == "rcat" else None)
    if refused.returncode == 0 or LOCKED_REFUSAL not in (refused.stderr or ""):
        raise BackupError("BACKUP_LOCK_NOT_WORKING", action + " was not refused: " + (refused.stderr or "").strip()[-300:])
    left = rclone(settings, ["cat", remote])
    if left.returncode != 0 or left.stdout != expected:
        raise BackupError("BACKUP_LOCK_NOT_WORKING", "the object changed after " + action)


def prove_locked(settings, clock, output):
    if not locked_plan(settings):
        raise BackupError("BACKUP_CLOUDFLARE_NOT_INSTALLED")
    settings = next(iter(locked_repositories(settings, clock)))
    path = settings["repository"].rpartition("/")[2] + "/" + PROBE + "/" + now_compact(clock)
    written = rclone(settings, ["rcat", CLOUDFLARE_REMOTE + ":" + locked_plan(settings)["bucket"] + "/" + path], input_text="first")
    if written.returncode != 0:
        raise BackupError("BACKUP_REPOSITORY_UNREACHABLE", (written.stderr or "").strip()[-500:])
    cannot_change(settings, path, "deletefile", "first")
    cannot_change(settings, path, "rcat", "first")
    print("BACKUP_LOCK_PROVED " + json.dumps({"deleteRefused": True, "overwriteRefused": True, "readable": True}, sort_keys=True), file=output)


def prove_sources(settings, clock, output, errors):
    home = Path(settings["stateRoot"]).parent
    folder = home.with_name(home.name + "-proof-" + now_compact(clock))
    note = folder / "note"
    folder.mkdir(mode=0o700)
    try:
        note.write_text("nobody listed this folder", encoding="utf-8")
        snapshot = backup(settings, "manual", clock, output, errors)["snapshot"]
        covered = {comparable(item["path"]) for item in json_lines(restic(settings, ["ls", "--json", snapshot]).stdout) if "path" in item}
    finally:
        note.unlink(missing_ok=True)
        folder.rmdir()
    if comparable(str(note)) not in covered:
        raise BackupError("BACKUP_NEW_FOLDER_LEFT_OUT")
    here = [path for entry in settings["notBackedUp"] for path in glob.glob(entry["path"], include_hidden=True) if not covers_bundle(settings, path)]
    kept = [path for path in here if comparable(path) in covered]
    if kept:
        raise BackupError("BACKUP_LISTED_FOLDER_KEPT", str(len(kept)))
    print("BACKUP_SOURCES_PROVED " + json.dumps({"newFolderIn": True, "listedAndLeftOut": len(here)}, sort_keys=True), file=output)


def covers_bundle(settings, path):
    work = Path(settings["workRoot"])
    return Path(path) == work or Path(path) in work.parents or work in Path(path).parents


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
    dated = sorted((parsed_time(item["time"]), item["id"], item.get("tags") or []) for item in snapshots if DELETION_LIST_TAG not in (item.get("tags") or []))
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
        result = runner(as_service(settings, [str(cli), "push", "backup", "--config", os.path.realpath(settings["config"]), "--secret-dir", secret_directory(settings), "--event-file", event_file]), service_environment(settings), check=False)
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


def newest_scheduled_copy(settings):
    result = restic(settings, ["snapshots", "--json"])
    return max((parsed_time(item["time"]) for item in json.loads(result.stdout or "[]") if set(SCHEDULED_TAGS) & set(item.get("tags") or [])), default=None)


def look_for_newest(newest):
    try:
        return newest(), None
    except (BackupError, ValueError, KeyError, TypeError, AttributeError) as error:
        return None, error_code(error)


def newest_of_every_copy(settings, found):
    path = Path(settings["workRoot"]) / NEWEST_COPIES
    known = read_json(path)
    for copy, (latest, _) in found.items():
        if latest is not None:
            known[copy or "scheduled"] = iso_time(latest.isoformat())
    write_json(path, known)
    followed = seconds_as_time(follow_status(settings).get("followedAt")) if follow_plan(settings) else None
    return max((parsed_time(moment) for moment in (*known.values(), followed) if moment), default=None)


def told_note(settings, copy):
    return Path(settings["workRoot"]) / ("told-" + (copy or "scheduled") + ".json")


def check_copy(settings, copy, looked, max_age_hours, clock, output, errors, tell):
    named = {} if copy is None else {"copy": copy}
    latest, unreadable = looked
    if unreadable:
        print("BACKUP_CHECK_FAILED " + (copy + " " if copy else "") + unreadable, file=errors)
        tell(told_note(settings, copy), {"state": "failed", "job": "check", "code": unreadable, "at": iso_now(clock), **named})
        return 1
    now = clock().astimezone(datetime.timezone.utc)
    last = iso_time(latest.isoformat()) if latest is not None else None
    report = json.dumps({"lastSuccess": last, "maxAgeHours": max_age_hours, **named}, sort_keys=True)
    if latest is not None and now - latest <= datetime.timedelta(hours=max_age_hours):
        fine_again(settings, told_note(settings, copy), datetime.timedelta(), named, clock, errors)
        print("BACKUP_CHECK_OK " + report, file=output)
        return 0
    print("BACKUP_CHECK_STALE " + report, file=output)
    tell(told_note(settings, copy), {"state": "stale", "lastSuccessAt": last, "at": iso_now(clock), **named})
    return 1


def check(settings, max_age_hours, clock, output, errors):
    plan = locked_plan(settings)
    found = {None: look_for_newest(lambda: newest_scheduled_copy(settings))}
    if plan:
        found[LOCKED_TAG] = look_for_newest(lambda: newest_locked_copy(settings, clock))
    newest = newest_of_every_copy(settings, found)
    now = clock().astimezone(datetime.timezone.utc)
    known = newest is not None or not any(unreadable for _, unreadable in found.values())
    nothing_new = known and (newest is None or now - newest > datetime.timedelta(hours=max_age_hours))
    if nothing_new:
        last = iso_time(newest.isoformat()) if newest is not None else None
        print("BACKUP_NOTHING_NEW " + json.dumps({"lastSuccess": last, "maxAgeHours": max_age_hours}, sort_keys=True), file=errors)
        tell_once(settings, told_note(settings, ANY_COPY), {"state": "stale", "copy": ANY_COPY, "lastSuccessAt": last, "at": iso_now(clock)}, errors)
    elif known:
        fine_again(settings, told_note(settings, ANY_COPY), datetime.timedelta(), {"copy": ANY_COPY}, clock, errors)

    def tell(note, event):
        if not nothing_new:
            tell_once(settings, note, event, errors)

    results = [check_copy(settings, None, found[None], max_age_hours, clock, output, errors, tell)]
    if plan:
        results.append(check_copy(settings, LOCKED_TAG, found[LOCKED_TAG], plan["staleAfterHours"], clock, output, errors, tell))
        results.append(check_restore_drill_ended(settings, clock, errors))
    return max(results)


def largest_tables(row_counts, limit=8):
    ranked = sorted(row_counts.items(), key=lambda item: (-item[1], item[0]))
    return {"totalRows": sum(row_counts.values()), "tables": len(row_counts), "largest": dict(ranked[:limit])}


def tell_not_covered(settings, missed, clock, errors):
    told = Path(settings["workRoot"]) / "not-covered.json"
    if not missed:
        told.unlink(missing_ok=True)
        return 0
    print("BACKUP_NOT_COVERED " + json.dumps({"count": len(missed), "paths": missed[:20]}), file=errors)
    if told.is_file() and set(missed) <= set(json.loads(told.read_text(encoding="utf-8"))):
        return len(missed)
    if alert(settings, {"state": "uncovered", "count": len(missed), "at": iso_now(clock)}, errors):
        told.write_text(json.dumps(missed), encoding="utf-8")
    return len(missed)


def backup(settings, reason, clock, output, errors):
    locks_today = reason == "hourly" and locked_plan(settings) is not None
    unreachable = None
    try:
        ensure_repository(settings)
    except BackupError as error:
        if not locks_today:
            raise
        unreachable = error
    started = time.monotonic()
    began = time.time()
    steps = {}
    bundle, info = stage_bundle(settings, reason, clock, steps)
    try:
        if unreachable:
            raise unreachable
        return backup_staged(settings, reason, bundle, info, steps, started, began, clock, output, errors)
    finally:
        if reason == "hourly":
            try:
                say_how_long_locked_copies_stay(settings)
            except (BackupError, OSError, ValueError, KeyError) as error:
                print("BACKUP_LOCKED_NOTE_FAILED " + str(error), file=errors)
        if locks_today:
            try:
                copy_to_locked(settings, bundle, info, clock, output)
            except (BackupError, OSError, ValueError, KeyError) as error:
                print("BACKUP_LOCKED_FAILED " + str(error), file=errors)


def backup_staged(settings, reason, bundle, info, steps, started, began, clock, output, errors):
    with timed(steps, "upload"):
        snapshot, added = upload(settings, bundle, reason, info["backupId"])
    save_deletion_list(settings)
    missed = tell_not_covered(settings, not_covered(settings, snapshot, began), clock, errors)
    summary = {"result": "passed", "reason": reason, "backupId": info["backupId"], "snapshot": snapshot, "release": info["release"], "databaseBytes": info["databaseBytes"], "uploadedBytes": added, "seconds": round(time.monotonic() - started, 1), "steps": steps, "sources": info["sources"], "liveDatabases": len(info["liveDatabases"]), "databasesCopiedAsFiles": len(info["databasesCopiedAsFiles"]), "notCovered": missed, "listedButNotHere": stale_entries(settings), "rows": largest_tables(info["rowCounts"])}
    print("BACKUP_PASSED " + json.dumps(summary, sort_keys=True), file=output)
    return summary


def maintain(settings, clock, output):
    expired = apply_retention(settings, clock)
    print("BACKUP_MAINTAINED " + json.dumps({"retention": settings["retention"], "expired": expired}, sort_keys=True), file=output)
    return 0


def drill(settings, summary, clock, output):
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
        lists = [Path(str(target) + settings["stateRoot"]) / DELETION_LIST] if (Path(settings["stateRoot"]) / DELETION_LIST).is_file() else []
        config = put_configuration_back(settings, target, bundle)
        for required in (Path(str(target) + secret_directory(settings)), config, *lists, *(bundle / (LIVE_DATABASES + path) for path in info["liveDatabases"])):
            if not required.exists():
                raise BackupError("DRILL_FILE_MISSING", str(required.relative_to(target)))
        json.loads(config.read_text(encoding="utf-8"))
        restic(settings, ["check", "--read-data-subset", settings.get("checkSubset", "10%")])
        result_summary = {"result": "passed", "backupId": info["backupId"], "snapshot": summary["snapshot"], "release": info["release"], "rows": largest_tables(restored["rowCounts"])}
        print("DRILL_PASSED " + json.dumps(result_summary, sort_keys=True), file=output)
        return result_summary
    finally:
        shutil.rmtree(target, ignore_errors=True)


def locked_status(settings, clock):
    if not locked_plan(settings):
        return {"state": "not-installed"}
    try:
        copies = sorted(moment for candidate in locked_repositories(settings, clock, every=True) for moment, _ in repository_snapshots(candidate))
    except BackupError as error:
        return {"state": error_code(error)}
    return {"state": "read", "count": len(copies), **({"oldest": iso_time(copies[0].isoformat()), "newest": iso_time(copies[-1].isoformat())} if copies else {})}


def status(settings, clock, output):
    result = restic(settings, ["snapshots", "--json"])
    snapshots = json.loads(result.stdout or "[]")
    lists = [item.get("time") for item in snapshots if DELETION_LIST_TAG in (item.get("tags") or [])]
    rows = [{"id": item.get("short_id"), "time": item.get("time"), "tags": item.get("tags", [])} for item in snapshots if DELETION_LIST_TAG not in (item.get("tags") or [])]
    print("BACKUP_STATUS " + json.dumps({"count": len(rows), "snapshots": rows[-20:], "deletionListAt": max(lists, default=None), "locked": locked_status(settings, clock), "follow": follow_report(settings, clock), "restoreDrill": restore_drill_note(settings)}, sort_keys=True), file=output)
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


def rclone(settings, arguments, input_text=None):
    return run([settings.get("rclonePath", "/usr/local/bin/rclone"), *arguments], {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": "/root", "RCLONE_CONFIG": settings["rcloneConfig"]}, check=False, input_text=input_text)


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
    if locked_plan(settings):
        systemctl(settings, "stop", *RESTORE_DRILL_UNITS)
    files = erase_repository(settings) + erase_follow(settings)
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
    if follow_plan(settings):
        systemctl(settings, "start", FOLLOW_UNIT)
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
    prove_parser = commands.add_parser("prove-locked")
    prove_parser.add_argument("--wait-seconds", type=int, default=0)
    sources_parser = commands.add_parser("prove-sources")
    sources_parser.add_argument("--wait-seconds", type=int, default=0)
    erase_parser = commands.add_parser("erase")
    erase_parser.add_argument("--wait-seconds", type=int, default=0)
    commands.add_parser("resume")
    commands.add_parser("status")
    commands.add_parser("check-follow")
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
    if arguments.command == "check-follow":
        return check_follow(settings, clock, output, errors)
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
                status(settings, clock, output)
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
        if arguments.command == "prove-locked":
            try:
                prove_locked(settings, clock, output)
                return 0
            except (BackupError, OSError) as error:
                print(str(error), file=errors)
                return 1
        if arguments.command == "prove-sources":
            try:
                prove_sources(settings, clock, output, errors)
                return 0
            except (BackupError, OSError, ValueError, KeyError) as error:
                print(str(error), file=errors)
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
        reason = "drill" if arguments.command == "drill" else arguments.reason
        restoring = False
        try:
            summary = backup(settings, reason, clock, output, errors)
            if arguments.command == "drill":
                restoring = True
                summary = drill(settings, summary, clock, output)
                restored_again(settings, {}, clock, errors)
        except (BackupError, OSError, ValueError, KeyError) as error:
            message = ("DRILL_FAILED " if arguments.command == "drill" else "BACKUP_FAILED ") + str(error)
            print(message, file=errors)
            ping(settings, "/fail", message, opener=opener)
            if restoring:
                tell_cannot_restore(settings, {}, error_code(error), clock, errors)
            else:
                alert(settings, {"state": "failed", "job": "backup", "reason": reason, "code": error_code(error), "at": iso_now(clock)}, errors)
            return 1
        ping(settings, "", json.dumps(summary, sort_keys=True), opener=opener)
        return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
