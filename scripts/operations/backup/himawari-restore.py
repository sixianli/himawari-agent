#!/usr/bin/python3
import argparse
import datetime
import importlib.machinery
import importlib.util
import json
import os
import pwd
import re
import shutil
import signal
import sqlite3
import sys
from pathlib import Path

HERE = Path(__file__).resolve()
LOADER = importlib.machinery.SourceFileLoader("himawari_follow", str(HERE.with_name("himawari-follow" + HERE.suffix)))
sys.dont_write_bytecode = True
following = importlib.util.module_from_spec(importlib.util.spec_from_loader("himawari_follow", LOADER))
LOADER.exec_module(following)
backup = following.backup
BackupError = backup.BackupError

READER = "scripts/operations/backup/start-and-read.mjs"
SANDBOX = "himawari-restore-sandbox"
SANDBOX_SECONDS = 1800
PROGRAM_FOLDERS = re.compile(r"s?bin|lib\w*")
PROGRAM_FILES = ("passwd", "group", "nsswitch.conf", "ld.so.cache", "localtime", "ssl", "alternatives")
WORDS_THAT_CANNOT_BE_A_FAILURE_CODE = re.compile(r"[^A-Z0-9_]")
SHARE_OF_DISK_LEFT_FREE = 0.1
COPIES_WHILE_RESTORING = 2
KINDS = {"messages": ("thread_messages", "newestMessageCharacters"), "memories": ("memory_records", "memoryCharacters"), "attachments": ("thread_artifacts", "attachmentBytes")}


def inside(root, path):
    return Path(str(root) + str(path))


def snapshots(settings, clock):
    found = []
    for repository in backup.locked_repositories(settings, clock, every=True):
        found.extend((moment, snapshot, repository) for moment, snapshot in backup.repository_snapshots(repository))
    return sorted(found, key=lambda item: item[0])


def choose(available, at_least_days_old, clock):
    limit = clock().astimezone(datetime.timezone.utc) - datetime.timedelta(days=at_least_days_old)
    old_enough = [item for item in available if item[0] <= limit]
    return old_enough[-1] if old_enough else None


def refuse_to_fill_the_disk(repository, snapshot, target):
    stated = json.loads(backup.restic(repository, ["stats", snapshot, "--mode", "restore-size", "--json", "--no-lock"]).stdout)
    disk = shutil.disk_usage(target)
    if disk.free - COPIES_WHILE_RESTORING * stated["total_size"] < SHARE_OF_DISK_LEFT_FREE * disk.total:
        raise BackupError("RESTORE_NO_ROOM", "needs " + str(COPIES_WHILE_RESTORING * stated["total_size"]) + " bytes, free " + str(disk.free))


def put_databases_back(root, bundle, info):
    for place in info["liveDatabases"]:
        copy = str(bundle / backup.LIVE_DATABASES) + place
        target = str(inside(root, place))
        for companion in (*backup.SQLITE_COMPANIONS, "-shm"):
            Path(target + companion).unlink(missing_ok=True)
        for ending in ("", *backup.SQLITE_COMPANIONS):
            if ending == "" or os.path.lexists(copy + ending):
                os.makedirs(os.path.dirname(target), exist_ok=True)
                os.replace(copy + ending, target + ending)


def fetch(settings, target, available, at_least_days_old, clock):
    chosen = choose(available, at_least_days_old, clock)
    if chosen is None:
        raise BackupError("RESTORE_NOTHING_THERE", "no locked copy is at least " + str(at_least_days_old) + " days old")
    moment, snapshot, repository = chosen
    newest_moment, newest, newest_repository = available[-1]
    root = Path(target)
    root.mkdir(mode=0o755, parents=True, exist_ok=True)
    if any(root.iterdir()):
        raise BackupError("RESTORE_TARGET_NOT_EMPTY", str(root))
    refuse_to_fill_the_disk(repository, snapshot, root)
    backup.restic(repository, ["restore", snapshot, "--target", str(root), "--no-lock", *backup.restic_excludes(settings, backup.replica_root(settings))])
    os.chmod(root, 0o755)
    bundle = inside(root, backup.replica_root(settings))
    info = json.loads((bundle / "backup-info.json").read_text(encoding="utf-8"))
    put_databases_back(root, bundle, info)
    if newest != snapshot:
        configuration = backup.replica_root(settings) / backup.CONFIGURATION
        inside(root, configuration).unlink(missing_ok=True)
        kept = [part for path in (str(Path(settings["config"]).parent), str(configuration), backup.secret_directory(settings)) for part in ("--include", path)]
        backup.restic(newest_repository, ["restore", newest, "--target", str(root), "--no-lock", *kept])
    following.owned_by_service(settings, backup.put_configuration_back(settings, root, bundle), 0o600)
    database = inside(root, backup.database_path(settings))
    os.replace(bundle / backup.REPLICA_DATABASE, database)
    followed = root / ".followed"
    following.restore(settings, followed, sys.stderr, database_too=newest == snapshot)
    if newest == snapshot:
        os.replace(followed / backup.REPLICA_DATABASE.name, database)
    if (followed / backup.DELETION_LIST.name).is_file():
        os.replace(followed / backup.DELETION_LIST.name, inside(root, Path(settings["stateRoot"]) / backup.DELETION_LIST))
        following.owned_by_service(settings, inside(root, Path(settings["stateRoot"]) / backup.DELETION_LIST), 0o600)
    following.owned_by_service(settings, database, 0o600)
    shutil.rmtree(followed)
    shutil.rmtree(inside(root, settings["workRoot"]))
    return {"backupId": info["backupId"], "takenAt": backup.iso_time(moment.isoformat()), "newestTakenAt": backup.iso_time(newest_moment.isoformat()), "database": "follow" if newest == snapshot else "locked"}, info


def newest_message_at(database):
    connection = sqlite3.connect("file:" + str(database) + "?mode=ro", uri=True)
    try:
        return connection.execute("SELECT max(committed_at) FROM thread_messages").fetchone()[0]
    finally:
        connection.close()


def computer_file(settings, root):
    computers = settings.get("computersDirectory")
    if not computers:
        return {}
    found = []
    for home in inside(root, computers).glob("computers/*/home"):
        for folder, _, names in os.walk(home):
            for name in names:
                path = os.path.join(folder, name)
                stamp = backup.file_stamp(path)
                if stamp and stamp[1] > 0:
                    found.append((stamp[2], path))
    if not found:
        return {"computerFiles": 0}
    with open(max(found)[1], "rb") as handle:
        size = sum(len(part) for part in iter(lambda: handle.read(1 << 20), b""))
    return {"computerFiles": len(found), "computerFileBytes": size}


def sandbox_command(settings, root):
    release, _ = backup.serving_release(settings)
    environment = backup.service_environment(settings)
    node = shutil.which("node", path=environment["PATH"])
    if not node:
        raise BackupError("RESTORE_NODE_MISSING", environment["PATH"])
    programs = ["/usr", str(release), str(Path(node).parent.parent)]
    for place in sorted(Path("/").iterdir()):
        if not PROGRAM_FOLDERS.fullmatch(place.name):
            continue
        if place.is_symlink():
            (root / place.name).symlink_to(os.readlink(place))
        elif place.is_dir():
            programs.append(str(place))
    programs.extend("-/etc/" + name for name in PROGRAM_FILES)
    programs.extend("-" + entry["path"] for entry in settings["notBackedUp"] if entry.get("downloadedAgain"))
    account = pwd.getpwnam(settings["serviceAccount"])
    writable = []
    listening = json.loads(inside(root, settings["config"]).read_text(encoding="utf-8")).get("http", {}).get("listenSocketPath")
    if listening:
        folder = root / ".listening"
        folder.mkdir(mode=0o700)
        os.chown(folder, account.pw_uid, account.pw_gid)
        writable.append("BindPaths=" + str(folder) + ":" + str(Path(listening).parent))
    scratch = root / "tmp"
    scratch.mkdir(exist_ok=True)
    os.chmod(scratch, 0o1777)
    properties = [
        "User=" + settings["serviceAccount"],
        "RootDirectory=" + str(root),
        "WorkingDirectory=/",
        "MountAPIVFS=yes",
        "PrivateNetwork=yes",
        "PrivateDevices=yes",
        "PrivateIPC=yes",
        "ProtectProc=invisible",
        "ProtectControlGroups=yes",
        "ProtectKernelModules=yes",
        "ProtectKernelTunables=yes",
        "NoNewPrivileges=yes",
        "CapabilityBoundingSet=",
        "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6",
        "MemoryMax=40%",
        "CPUWeight=20",
        "IOWeight=20",
        "Nice=10",
        "RuntimeMaxSec=" + str(SANDBOX_SECONDS),
        *("BindReadOnlyPaths=" + path for path in programs),
        *writable,
        *("Environment=" + name + "=" + value for name, value in environment.items()),
    ]
    return [
        settings.get("systemdRunPath", "/usr/bin/systemd-run"), "--quiet", "--wait", "--pipe", "--collect", "--unit=" + SANDBOX,
        *(part for value in properties for part in ("--property", value)),
        node, str(HERE.parent.parent / "lib" / "himawari-restore" / READER), str(release), settings["config"],
    ]


def start_and_read(settings, root):
    result = backup.run(sandbox_command(settings, root), {"PATH": "/usr/bin:/bin"}, check=False)
    sys.stderr.write(result.stderr or "")
    said = [line.partition(" ")[2] for line in result.stdout.splitlines() if line.startswith("READ_BACK ")]
    if result.returncode == 0 and said:
        return json.loads(said[-1])
    reasons = [line.split()[1] for line in result.stdout.splitlines() if line.startswith("READ_BACK_FAILED ")]
    code = reasons[-1] if reasons and not WORDS_THAT_CANNOT_BE_A_FAILURE_CODE.search(reasons[-1]) else "RESTORED_COPY_DID_NOT_RUN"
    raise BackupError(code, "exit=" + str(result.returncode))


def nothing_missing(info, read, computers_here):
    empty = [kind for kind, (table, size) in KINDS.items() if info["rowCounts"].get(table) and not read.get(size)]
    if computers_here and not read.get("computerFileBytes"):
        empty.append("computerFiles")
    if empty:
        raise BackupError("RESTORED_COPY_IS_MISSING_SOMETHING", ",".join(empty))


def drill_one(settings, work, available, at_least_days_old, clock):
    root = work / "root"
    shutil.rmtree(root, ignore_errors=True)
    fetched, info = fetch(settings, root, available, at_least_days_old, clock)
    computers = settings.get("computersDirectory")
    here = bool(computers) and any(Path(computers).glob("computers/*"))
    read = {**computer_file(settings, root), "newestMessageAt": newest_message_at(inside(root, backup.database_path(settings)))}
    read.update(start_and_read(settings, root))
    nothing_missing(info, read, here)
    return {**fetched, **read}


def stop_sandbox(settings):
    backup.systemctl(settings, "stop", SANDBOX + ".service")


def drill(settings, clock, output):
    work = Path(settings["workRoot"]) / backup.RESTORE_DRILL
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    work.chmod(0o711)
    old_enough = backup.locked_plan(settings)["lockDays"] - backup.DAYS_IN_ONE_REPOSITORY
    try:
        available = snapshots(settings, clock)
        done = {"newest": drill_one(settings, work, available, 0, clock)}
        done["oldest"] = drill_one(settings, work, available, old_enough, clock) if choose(available, old_enough, clock) else None
    finally:
        stop_sandbox(settings)
        shutil.rmtree(work, ignore_errors=True)
    print("RESTORE_DRILL_PASSED " + json.dumps(done, sort_keys=True), file=output)
    return done


def main(argv, clock=lambda: datetime.datetime.now(datetime.timezone.utc), output=sys.stdout, errors=sys.stderr):
    parser = argparse.ArgumentParser(prog="himawari-restore")
    parser.add_argument("--settings", default=backup.DEFAULT_SETTINGS)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("list")
    commands.add_parser("drill")
    fetch_parser = commands.add_parser("fetch")
    fetch_parser.add_argument("--into", required=True)
    fetch_parser.add_argument("--at-least-days-old", type=int, default=0)
    arguments = parser.parse_args(argv)
    for name in (signal.SIGTERM, signal.SIGINT):
        signal.signal(name, lambda *_: sys.exit(1))
    settings = None
    try:
        settings = backup.load_settings(arguments.settings)
        if not backup.locked_plan(settings):
            print("BACKUP_CLOUDFLARE_NOT_INSTALLED", file=errors)
            return 0 if arguments.command == "drill" else 2
        if arguments.command == "list":
            for moment, _, _ in snapshots(settings, clock):
                print("RESTORE_AVAILABLE " + backup.iso_time(moment.isoformat()), file=output)
            return 0
        if arguments.command == "fetch":
            fetched, _ = fetch(settings, arguments.into, snapshots(settings, clock), arguments.at_least_days_old, clock)
            print("RESTORE_FETCHED " + json.dumps(fetched, sort_keys=True), file=output)
            return 0
        if (Path(settings["workRoot"]) / backup.ERASING).exists():
            print("BACKUP_ACCOUNT_ERASING nothing is restored until the deleted account is gone", file=errors)
            return 75
        with open(Path(settings["workRoot"]) / (backup.RESTORE_DRILL + ".lock"), "w") as lock:
            if not backup.take_lock(lock, 0, errors):
                print("RESTORE_DRILL_ALREADY_RUNNING", file=errors)
                return 75
            backup.note_restore_drill(settings, {"state": "running", "at": backup.iso_now(clock)})
            done = drill(settings, clock, output)
            backup.note_restore_drill(settings, {"state": "passed", "at": backup.iso_now(clock), "oldCopyToo": done["oldest"] is not None})
            backup.restored_again(settings, {"copy": backup.LOCKED_TAG}, clock, errors)
        return 0
    except (BackupError, OSError, ValueError, KeyError, sqlite3.Error) as error:
        print("RESTORE_FAILED " + str(error), file=errors)
        if arguments.command == "drill" and settings:
            backup.tell_restore_drill_failed(settings, backup.error_code(error), clock, errors)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
