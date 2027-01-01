#!/usr/bin/python3
import argparse
import datetime
import errno
import fcntl
import hashlib
import http.client
import json
import os
import pwd
import re
import secrets
import shutil
import socket
import sqlite3
import stat
import subprocess
import sys
import time
import urllib.parse
from pathlib import Path

DEFAULT_SETTINGS = "/etc/himawari-account-erase/settings.json"
RECORD = "account-deletion.json"
RECORD_FORMAT = 1
RECORD_MAXIMUM_BYTES = 4096
GRANT_KEY = "host-workspace:directory-grant:"
RETIRED_MAIL_ADDRESSES = "retired-mail-addresses.json"
RETIRED_MAIL_ADDRESSES_VERSION = 1
BUSY = 75


class EraseError(Exception):
    def __init__(self, code, detail=""):
        super().__init__(code if not detail else code + ": " + detail)
        self.code = code


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc)


def instant(value):
    return datetime.datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(datetime.timezone.utc)


def written(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (moment.microsecond // 1000)


def say(event, **fields):
    print("ACCOUNT_ERASE_" + event + (" " + json.dumps(fields, sort_keys=True) if fields else ""), flush=True)


def run(command, environment=None, check=True):
    result = subprocess.run(command, env=environment, capture_output=True, text=True)
    if check and result.returncode != 0:
        raise EraseError("ACCOUNT_ERASE_COMMAND_FAILED", " ".join(command[:4]) + " exit=" + str(result.returncode) + " " + (result.stderr or "").strip()[-1000:])
    return result


def load_json(path):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def save_json(path, value, owner=None):
    staged = Path(str(path) + ".new")
    staged.unlink(missing_ok=True)
    descriptor = os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        if owner is not None:
            os.fchown(handle.fileno(), *owner)
        json.dump(value, handle, sort_keys=True)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(staged, path)
    sync_directory(Path(path).parent)


def sync_directory(directory):
    descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def read_record(state_root):
    try:
        descriptor = os.open(Path(state_root) / RECORD, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    with os.fdopen(descriptor, "rb") as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > RECORD_MAXIMUM_BYTES:
            raise EraseError("ACCOUNT_ERASE_RECORD_INVALID", "not a small regular file")
        record = json.loads(handle.read())
    if record.get("format") != RECORD_FORMAT:
        raise EraseError("ACCOUNT_ERASE_RECORD_INVALID", "format")
    return record.get("closing")


def exists(path):
    return os.path.lexists(path)


def remove(path):
    if os.path.isdir(path) and not os.path.islink(path):
        shutil.rmtree(path)
    elif exists(path):
        os.unlink(path)


def empty(directory):
    for child in os.listdir(directory):
        remove(os.path.join(directory, child))


def unmount_below(directory, mounts="/proc/self/mountinfo"):
    prefix = os.path.realpath(directory).rstrip("/") + "/"
    with open(mounts, encoding="utf-8") as handle:
        points = [re.sub(r"\\([0-7]{3})", lambda match: chr(int(match.group(1), 8)), line.split()[4]) for line in handle]
    for point in sorted((point for point in points if point.startswith(prefix)), key=len, reverse=True):
        run(["/usr/bin/umount", point])


class Eraser:
    def __init__(self, settings, clock=utc_now):
        self.settings = settings
        self.clock = clock
        self.work = Path(settings["workRoot"])
        self.progress_path = self.work / "progress.json"
        self.kept = self.work / "kept"
        self.state_root = Path(settings["stateRoot"])
        self.data_root = self.state_root.parent
        self.systemctl = settings.get("systemctl", "/usr/bin/systemctl")

    def account(self):
        return pwd.getpwnam(self.settings["serviceAccount"])

    def owner(self):
        account = self.account()
        return account.pw_uid, account.pw_gid

    def as_service(self, command):
        if os.getuid() == self.account().pw_uid:
            return command
        return ["/usr/sbin/runuser", "-u", self.settings["serviceAccount"], "--", *command]

    def cli(self):
        unit = Path(self.settings["unitPath"]).read_text(encoding="utf-8")
        current = Path(self.settings["releasesRoot"]).parent / "current"
        named = re.search(re.escape(self.settings["releasesRoot"].rstrip("/")) + r"/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-z]{3,40}", unit)
        if not current.is_symlink() and not named:
            raise EraseError("ACCOUNT_ERASE_RELEASE_UNKNOWN", self.settings["unitPath"])
        release = str(current.resolve()) if current.is_symlink() else named.group(0)
        environment = dict(match for match in re.findall(r"^Environment=(PATH|LANG)=(\S+)$", unit, re.MULTILINE))
        environment["HOME"] = str(self.data_root)
        return release + "/bin/himawari", environment

    def himawari(self, arguments):
        cli, environment = self.cli()
        return run(self.as_service([cli, *arguments]), environment)

    def load_progress(self):
        return load_json(self.progress_path) if self.progress_path.exists() else {}

    def check_layout(self):
        info = os.lstat(self.data_root)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != self.account().pw_uid:
            raise EraseError("ACCOUNT_ERASE_LAYOUT_UNKNOWN", str(self.data_root) + " does not belong to " + self.settings["serviceAccount"] + ", so it may hold other people's files")

    def due(self, progress, closing):
        waited = instant(progress["firstSeenAt"]) + datetime.timedelta(days=self.settings["restoreDays"])
        return max(waited, instant(closing["eraseAt"]))

    def check(self):
        self.work.mkdir(mode=0o700, parents=True, exist_ok=True)
        progress = self.load_progress()
        if "beganAt" in progress:
            return self.erase(progress)
        closing = read_record(self.state_root)
        if closing is None:
            self.progress_path.unlink(missing_ok=True)
            say("NOTHING_ASKED")
            return 0
        if progress.get("requestedAt") != closing["requestedAt"]:
            progress = {"requestedAt": closing["requestedAt"], "firstSeenAt": written(self.clock())}
            save_json(self.progress_path, progress)
        due = self.due(progress, closing)
        if self.clock() < due:
            say("WAITING", eraseAt=written(due))
            return 0
        if not closing.get("appsDisconnectedAt"):
            if self.clock() < due + datetime.timedelta(days=self.settings["appsGiveUpDays"]):
                say("WAITING_FOR_APPS")
                return 0
            self.stop_service()
            closing = read_record(self.state_root)
            if closing is None or closing["requestedAt"] != progress["requestedAt"]:
                self.start_service()
                say("NOTHING_ASKED")
                return 0
            say("APPS_NOT_CONFIRMED")
        self.check_layout()
        progress["beganAt"] = written(self.clock())
        save_json(self.progress_path, progress)
        return self.erase(progress)

    def erase(self, progress):
        steps = (("backups", self.erase_backups), ("computers", self.erase_computers), ("kept", self.keep_server_setup), ("data", self.erase_data), ("started", self.start_again))
        for name, step in steps:
            if name in progress:
                continue
            say("STEP", name=name)
            try:
                step()
            except (EraseError, OSError, ValueError, KeyError, sqlite3.Error) as error:
                progress["attempts"] = progress.get("attempts", 0) + 1
                progress["lastError"] = {"step": name, "code": error.code if isinstance(error, EraseError) else type(error).__name__, "at": written(self.clock())}
                save_json(self.progress_path, progress)
                print("ACCOUNT_ERASE_WILL_RETRY " + name + " " + str(error), file=sys.stderr, flush=True)
                return 1
            progress[name] = written(self.clock())
            save_json(self.progress_path, progress)
        self.progress_path.unlink()
        say("DONE", requestedAt=progress["requestedAt"], attempts=progress.get("attempts", 0) + 1)
        return 0

    def backup_tool(self, *arguments):
        backup = self.settings["backup"]
        if not Path(backup["settings"]).is_file():
            say("NO_BACKUPS_INSTALLED")
            return
        run(["/usr/bin/python3", "-I", backup["tool"], "--settings", backup["settings"], *arguments])

    def erase_backups(self):
        self.backup_tool("erase", "--wait-seconds", str(self.settings["backup"]["waitSeconds"]))

    def erase_computers(self):
        computers = self.settings["computers"]
        directory = computers["stateDirectory"]
        if not os.path.isdir(directory):
            return
        run([self.systemctl, "stop", computers["unit"]])
        listing = [computers["docker"], "ps", "--all", "--quiet", "--no-trunc", "--filter", "label=" + computers["label"]]
        containers = run(listing).stdout.split()
        if containers:
            run([computers["docker"], "rm", "--force", "--volumes", *containers])
        if run(listing).stdout.split():
            raise EraseError("ACCOUNT_ERASE_COMPUTER_LEFT")
        unmount_below(directory)
        empty(directory)

    def stop_service(self):
        run([self.systemctl, "stop", self.settings["unit"]])
        if run([self.systemctl, "is-active", self.settings["unit"]], check=False).stdout.strip() in ("active", "activating", "deactivating", "reloading"):
            raise EraseError("ACCOUNT_ERASE_SERVICE_STILL_RUNNING", self.settings["unit"])

    def start_service(self):
        run([self.systemctl, "reset-failed", self.settings["unit"]], check=False)
        run([self.systemctl, "start", self.settings["unit"]])

    def stored(self, query, values=()):
        database = self.state_root / "data" / "product.sqlite"
        if not database.is_file():
            return []
        connection = sqlite3.connect("file:" + urllib.parse.quote(str(database)) + "?mode=ro", uri=True)
        try:
            return connection.execute(query, values).fetchall()
        finally:
            connection.close()

    def retire_mail_addresses(self):
        kept = self.kept / RETIRED_MAIL_ADDRESSES
        retired = load_json(kept) if exists(kept) else {"version": RETIRED_MAIL_ADDRESSES_VERSION, "sha256": []}
        if retired["version"] != RETIRED_MAIL_ADDRESSES_VERSION:
            raise EraseError("ACCOUNT_ERASE_RETIRED_MAIL_INVALID", "version")
        used = {hashlib.sha256(address.strip().lower().encode("utf-8")).hexdigest() for (address,) in self.stored("SELECT address FROM own_mail_addresses")}
        save_json(kept, {"version": RETIRED_MAIL_ADDRESSES_VERSION, "sha256": sorted(used.union(retired["sha256"]))}, self.owner())

    def workspace_grant(self, config):
        coding = (config.get("runPolicy") or {}).get("coding") or {}
        if "grantId" not in coding:
            return None
        rows = self.stored("SELECT value_json FROM product_state_records WHERE key = ? AND owner_id = ? AND agent_id = ?", (GRANT_KEY + coding["grantId"], config["ownerId"], config["agentId"]))
        if not rows:
            return None
        grant = json.loads(rows[0][0])
        directory = Path(grant["displayPath"])
        if directory.parent != self.data_root or directory == self.state_root:
            raise EraseError("ACCOUNT_ERASE_WORKSPACE_ELSEWHERE", str(directory))
        return {"id": coding["grantId"], "hostId": coding["hostId"], "directory": str(directory), "expiresAt": grant["expiresAt"]}

    def keep_server_setup(self):
        self.stop_service()
        self.kept.mkdir(mode=0o700, exist_ok=True)
        grant_path = self.work / "workspace-grant.json"
        if not grant_path.exists():
            save_json(grant_path, self.workspace_grant(load_json(self.settings["config"])))
        for name in self.settings["keepInStateRoot"]:
            source, target = self.state_root / name, self.kept / name
            if exists(target) or not exists(source):
                continue
            try:
                os.rename(source, target)
            except OSError as error:
                if error.errno != errno.EXDEV:
                    raise
                partial = self.kept / (name + ".partial")
                remove(partial)
                self.copy_kept(source, partial, shutil.copy2)
                os.rename(partial, target)
        secrets_directory = self.kept / "secrets"
        if secrets_directory.is_symlink() or not secrets_directory.is_dir():
            raise EraseError("ACCOUNT_ERASE_SECRETS_MISSING", str(secrets_directory))
        self.retire_mail_addresses()
        sync_directory(self.kept)

    def copy_kept(self, source, target, copy):
        if source.is_dir() and not source.is_symlink():
            shutil.copytree(source, target, symlinks=True, copy_function=copy)
            for directory, _, files in os.walk(source):
                for path in (directory, *(os.path.join(directory, name) for name in files)):
                    self.same_owner(path, target / os.path.relpath(path, source))
        else:
            copy(source, target, follow_symlinks=False)
            self.same_owner(source, target)

    def same_owner(self, source, target):
        info = os.lstat(source)
        os.chown(target, info.st_uid, info.st_gid, follow_symlinks=False)

    def new_encryption_keys(self, config):
        purposes = self.settings["encryptionPurposes"]
        for reference in config["secretReferences"]:
            if reference["purpose"] not in purposes:
                continue
            path = self.state_root / "secrets" / (reference["ref"] + "." + reference["version"])
            path.unlink(missing_ok=True)
            descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(descriptor, "w") as handle:
                os.fchown(handle.fileno(), *self.owner())
                handle.write(secrets.token_hex(32))
                handle.flush()
                os.fsync(handle.fileno())

    def erase_data(self):
        self.stop_service()
        config = load_json(self.settings["config"])
        grant = load_json(self.work / "workspace-grant.json")
        unmount_below(self.data_root)
        for leftover in self.settings["leftovers"]:
            remove(leftover)
        for child in self.data_root.iterdir():
            if grant and str(child) == grant["directory"] and child.is_dir() and not child.is_symlink():
                empty(child)
                for name in self.settings["workspaceSubdirectories"]:
                    (child / name).mkdir(mode=0o700)
                    os.chown(child / name, *self.owner())
            else:
                remove(child)
        self.himawari(["init", "--config", os.path.realpath(self.settings["config"])])
        for source in self.kept.iterdir():
            target = self.state_root / source.name
            remove(target)
            self.copy_kept(source, target, os.link)
        self.new_encryption_keys(config)
        if grant:
            self.himawari(["workspace", "grant", "--config", os.path.realpath(self.settings["config"]), "--directory", grant["directory"], "--host-id", grant["hostId"], "--id", grant["id"], "--expires-at", grant["expiresAt"], "--confirm", grant["directory"]])
        save_json(self.state_root / RECORD, {"format": RECORD_FORMAT, "closing": None, "erasedAt": written(self.clock())}, self.owner())

    def start_again(self):
        remove(self.kept)
        (self.work / "workspace-grant.json").unlink(missing_ok=True)
        if os.path.isdir(self.settings["computers"]["stateDirectory"]):
            run([self.systemctl, "start", self.settings["computers"]["unit"]])
        self.start_service()
        self.wait_ready()
        self.backup_tool("resume")

    def wait_ready(self):
        deadline = time.monotonic() + self.settings["readySeconds"]
        while True:
            answer = self.ready_status()
            if answer == 200:
                return
            if time.monotonic() >= deadline:
                raise EraseError("ACCOUNT_ERASE_SERVICE_NOT_READY", str(answer))
            time.sleep(1)

    def ready_status(self):
        config = load_json(self.settings["config"])
        section, host = config["http"], urllib.parse.urlsplit(config["publicOrigin"]).netloc
        connection = http.client.HTTPConnection(section.get("listenHost", "localhost"), section.get("listenPort", 80), timeout=5)
        try:
            if "listenSocketPath" in section:
                connection.sock = socket.socket(socket.AF_UNIX)
                connection.sock.settimeout(5)
                connection.sock.connect(section["listenSocketPath"])
            connection.request("GET", "/health/ready", headers={"Host": host})
            return connection.getresponse().status
        except (OSError, http.client.HTTPException) as error:
            return type(error).__name__
        finally:
            connection.close()

    def status(self):
        progress = self.load_progress()
        closing = read_record(self.state_root) if exists(self.state_root) else None
        say("STATUS", asked=closing is not None, progress=progress)
        return 0


def main(argv, clock=utc_now):
    parser = argparse.ArgumentParser(prog="himawari-account-erase")
    parser.add_argument("--settings", default=DEFAULT_SETTINGS)
    parser.add_argument("command", choices=("check", "status"))
    arguments = parser.parse_args(argv)
    try:
        eraser = Eraser(load_json(arguments.settings), clock)
        if arguments.command == "status":
            return eraser.status()
        lock_path = Path(eraser.settings["lockFile"])
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        with open(lock_path, "a", encoding="utf-8") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                say("BUSY")
                return BUSY if "beganAt" in eraser.load_progress() else 0
            return eraser.check()
    except (EraseError, OSError, ValueError, KeyError) as error:
        print("ACCOUNT_ERASE_FAILED " + type(error).__name__ + " " + str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
