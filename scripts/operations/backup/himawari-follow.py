#!/usr/bin/python3
import argparse
import base64
import hashlib
import http.client
import http.server
import importlib.machinery
import importlib.util
import json
import os
import pwd
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from pathlib import Path

HERE = Path(__file__).resolve()
LOADER = importlib.machinery.SourceFileLoader("himawari_backup", str(HERE.with_name("himawari-backup" + HERE.suffix)))
sys.dont_write_bytecode = True
backup = importlib.util.module_from_spec(importlib.util.spec_from_loader("himawari_backup", LOADER))
LOADER.exec_module(backup)
BackupError = backup.BackupError

LOCAL = "127.0.0.1"
USER = "himawari"
REMOTE = "follow"
DATABASE_PLACE = "/database"
LIST_PLACE = "/chat-deletions.json"
UNFINISHED = "/unfinished"
PASSED_ON = ("GET", "HEAD", "DELETE", "MKCOL", "PROPFIND", "OPTIONS")
CHUNK = 1 << 20
NEVER_FORCE_THE_LOG_EMPTY = -1
STORE_ANSWERS_WITHIN_SECONDS = 30
ASK_GIVES_UP_SECONDS = 25
LAST_UPLOAD_BEFORE_STOPPING = "10s"
STOPS_WITHIN_SECONDS = 20
LOCAL_COPIES_PER_DATABASE_SIZE = 2


def basic(password):
    return "Basic " + base64.b64encode((USER + ":" + password).encode()).decode()


class Store:
    def __init__(self, settings):
        plan = backup.follow_plan(settings)
        program = settings.get("rclonePath", "/usr/local/bin/rclone")
        secret = Path(settings["passwordFile"]).read_text(encoding="utf-8").strip()
        obscured = backup.run([program, "obscure", "-"], {"PATH": "/usr/bin:/bin", "HOME": "/root"}, input_text=secret).stdout.strip()
        name = "RCLONE_CONFIG_" + REMOTE.upper()
        entry_word = secrets.token_urlsafe(32)
        with socket.create_server((LOCAL, 0)) as probe:
            self.port = probe.getsockname()[1]
        self.headers = {"Authorization": basic(entry_word)}
        self.process = subprocess.Popen(
            [program, "serve", "webdav", REMOTE + ":", "--addr", LOCAL + ":" + str(self.port), "--contimeout", "15s", "--timeout", "1m", "--log-level", "CRITICAL"],
            env={
                "PATH": "/usr/local/bin:/usr/bin:/bin",
                "HOME": "/root",
                "RCLONE_CONFIG": plan["rcloneConfig"],
                "RCLONE_USER": USER,
                "RCLONE_PASS": entry_word,
                name + "_TYPE": "crypt",
                name + "_REMOTE": backup.CLOUDFLARE_REMOTE + ":" + plan["bucket"],
                name + "_PASSWORD": obscured,
            },
        )

    def ask(self, method, place, body=None, headers=None):
        connection = http.client.HTTPConnection(LOCAL, self.port, timeout=600)
        connection.request(method, place, body, {**(headers or {}), **self.headers})
        return connection.getresponse()

    def wait(self):
        deadline = time.monotonic() + STORE_ANSWERS_WITHIN_SECONDS
        while time.monotonic() < deadline and self.process.poll() is None:
            try:
                self.ask("OPTIONS", "/").read()
                return
            except OSError:
                time.sleep(0.1)
        raise BackupError("BACKUP_FOLLOW_STORE_NOT_STARTED")

    def clear_unfinished(self):
        self.ask("DELETE", UNFINISHED).read()
        self.folder(UNFINISHED)

    def folder(self, place):
        answer = self.ask("MKCOL", place)
        answer.read()
        return answer.status

    def put_whole(self, place, source, size):
        unfinished = UNFINISHED + "/" + secrets.token_hex(16)
        connection = http.client.HTTPConnection(LOCAL, self.port, timeout=600)
        left = size
        try:
            connection.putrequest("PUT", unfinished)
            for header, value in {**self.headers, "Content-Length": str(size)}.items():
                connection.putheader(header, value)
            connection.endheaders()
            while left:
                part = source.read(min(CHUNK, left))
                if not part:
                    break
                connection.send(part)
                left -= len(part)
            if left:
                connection.close()
                self.ask("DELETE", unfinished).read()
                return None
            answer = connection.getresponse()
            answer.read()
            if answer.status >= 300:
                return answer.status
            moved = self.ask("MOVE", unfinished, headers={"Destination": "http://" + LOCAL + ":" + str(self.port) + place, "Overwrite": "T"})
            moved.read()
            return moved.status
        finally:
            connection.close()

    def stop(self):
        stop(self.process)


def whole_files_only(store, entry_word):
    expected = basic(entry_word)

    class Gate(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_):
            return

        def reply(self, status, body=b"", headers=()):
            self.send_response(status)
            for name, value in headers:
                self.send_header(name, value)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def refused(self):
            if secrets.compare_digest(self.headers.get("Authorization", ""), expected):
                return False
            self.close_connection = True
            self.reply(401, headers=(("WWW-Authenticate", 'Basic realm="himawari"'),))
            return True

        def whole_body(self):
            if self.headers.get("Transfer-Encoding", "").lower() != "chunked":
                return self.rfile.read(int(self.headers.get("Content-Length") or 0))
            parts = []
            while size := int(self.rfile.readline().split(b";")[0], 16):
                parts.append(self.rfile.read(size))
                self.rfile.readline()
            while self.rfile.readline().strip():
                continue
            return b"".join(parts)

        def do_PUT(self):
            if self.refused():
                return
            size = self.headers.get("Content-Length")
            if size is None or not size.isdigit():
                self.close_connection = True
                self.reply(411)
                return
            status = store.put_whole(self.path, self.rfile, int(size))
            if status is None:
                self.close_connection = True
                return
            self.reply(status)

        def pass_on(self):
            if self.refused():
                return
            body = self.whole_body()
            kept = {name: self.headers[name] for name in ("Depth", "Range", "Content-Type") if name in self.headers}
            answer = store.ask(self.command, self.path, body or None, kept)
            self.send_response(answer.status)
            size = answer.getheader("Content-Length")
            for name in ("Content-Type", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag", "DAV"):
                if answer.getheader(name):
                    self.send_header(name, answer.getheader(name))
            if size is None and self.command != "HEAD":
                whole = answer.read()
                self.send_header("Content-Length", str(len(whole)))
                self.end_headers()
                self.wfile.write(whole)
                return
            self.send_header("Content-Length", size or "0")
            self.end_headers()
            if self.command != "HEAD":
                shutil.copyfileobj(answer, self.wfile, CHUNK)

    for method in PASSED_ON:
        setattr(Gate, "do_" + method, Gate.pass_on)

    class Server(http.server.ThreadingHTTPServer):
        daemon_threads = True

        def handle_error(self, request, client_address):
            error = sys.exc_info()[1]
            if not isinstance(error, ConnectionError):
                print("BACKUP_FOLLOW_REQUEST_FAILED " + type(error).__name__, file=sys.stderr, flush=True)

    server = Server((LOCAL, 0), Gate)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def stop(process):
    if process.poll() is None:
        process.send_signal(signal.SIGTERM)
        try:
            process.wait(STOPS_WITHIN_SECONDS)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def owned_by_service(settings, path, mode):
    account = pwd.getpwnam(settings["serviceAccount"])
    os.chown(path, account.pw_uid, account.pw_gid)
    os.chmod(path, mode)


class Follower:
    def __init__(self, settings, database):
        self.settings = settings
        self.plan = backup.follow_plan(settings)
        self.database = str(database)
        self.home = Path(self.plan["stateDirectory"])
        self.meta = self.home / "local"
        self.scratch = self.home / "scratch"
        self.home.mkdir(mode=0o711, parents=True, exist_ok=True)
        shutil.rmtree(self.scratch, ignore_errors=True)
        for folder in (self.meta, self.scratch):
            folder.mkdir(exist_ok=True)
            owned_by_service(settings, folder, 0o700)
        entry_word = secrets.token_urlsafe(32)
        self.store = Store(settings)
        self.gate = None
        try:
            self.store.wait()
            self.gate = whole_files_only(self.store, entry_word)
            self.config = self.write_config(entry_word)
        except BaseException:
            self.close()
            raise
        self.process = None

    def write_config(self, entry_word):
        plan = self.plan
        database = {
            "path": self.database,
            "meta-path": str(self.meta),
            "truncate-page-n": NEVER_FORCE_THE_LOG_EMPTY,
            "monitor-interval": str(plan["readEverySeconds"]) + "s",
            "replica": {
                "type": "webdav",
                "webdav-url": "http://" + LOCAL + ":" + str(self.gate.server_address[1]),
                "webdav-username": USER,
                "webdav-password": entry_word,
                "path": DATABASE_PLACE,
                "sync-interval": str(plan["everySeconds"]) + "s",
                "auto-recover": True,
            },
        }
        config = {
            "socket": {"enabled": True, "path": str(self.scratch / "socket")},
            "snapshot": {"interval": str(plan["fullCopyEveryHours"]) + "h", "retention": str(plan["keepHours"]) + "h"},
            "shutdown-sync-timeout": LAST_UPLOAD_BEFORE_STOPPING,
            "logging": {"type": "json", "level": "warn"},
            "dbs": [database],
        }
        path = self.scratch / "litestream.yml"
        with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as handle:
            json.dump(config, handle)
        owned_by_service(self.settings, path, 0o600)
        return str(path)

    def command(self, *arguments):
        name, *rest = arguments
        return backup.as_service(self.settings, [self.plan["litestreamPath"], name, "-config", self.config, *rest])

    def environment(self):
        return {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": str(self.scratch), "TMPDIR": str(self.scratch)}

    def start_afresh_if_replaced(self):
        kept = self.home / "following.json"
        now = backup.run(["stat", "--format=%d:%i:%W", self.database], {"PATH": "/usr/bin:/bin"}).stdout.strip()
        known = json.loads(kept.read_text(encoding="utf-8"))["database"] if kept.is_file() else None
        if known == now:
            return
        if known is not None:
            print("BACKUP_FOLLOW_DATABASE_REPLACED taking a full copy", flush=True)
            self.forget_local_state()
        backup.write_json(kept, {"database": now})

    def forget_local_state(self):
        backup.run(self.command("reset", self.database), self.environment())

    def begin(self):
        self.start_afresh_if_replaced()
        self.process = subprocess.Popen(self.command("replicate"), env=self.environment())

    def restart(self):
        stop(self.process)
        self.begin()

    def replaced(self):
        details = os.stat(self.database)
        known = json.loads((self.home / "following.json").read_text(encoding="utf-8"))["database"]
        return not known.startswith(str(details.st_dev) + ":" + str(details.st_ino) + ":")

    def piled_up(self):
        kept = sum(entry.stat().st_size for entry in self.meta.rglob("*") if entry.is_file())
        return kept > LOCAL_COPIES_PER_DATABASE_SIZE * max(os.stat(self.database).st_size, CHUNK)

    def everything_is_there(self):
        connection = http.client.HTTPConnection("localhost", timeout=ASK_GIVES_UP_SECONDS + 5)
        connection.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        connection.sock.settimeout(ASK_GIVES_UP_SECONDS + 5)
        try:
            connection.sock.connect(str(self.scratch / "socket"))
            connection.request("POST", "/sync", json.dumps({"path": self.database, "wait": True, "timeout": ASK_GIVES_UP_SECONDS}), {"Content-Type": "application/json"})
            answer = connection.getresponse()
            said = json.loads(answer.read() or b"{}")
            return answer.status == 200 and said.get("replicated_txid", 0) >= said.get("txid", 1)
        except (OSError, ValueError, http.client.HTTPException):
            return False
        finally:
            connection.close()

    def send_deletion_list(self, sent):
        source = Path(self.settings["stateRoot"]) / backup.DELETION_LIST
        if not source.is_file():
            return sent
        with source.open("rb") as handle:
            content = hashlib.file_digest(handle, "sha256").digest()
            if content == sent:
                return sent
            handle.seek(0)
            status = self.store.put_whole(LIST_PLACE, handle, os.fstat(handle.fileno()).st_size)
        return content if status is not None and status < 300 else sent

    def close(self):
        if getattr(self, "process", None) is not None:
            stop(self.process)
        if self.gate is not None:
            self.gate.shutdown()
        self.store.stop()
        shutil.rmtree(self.scratch, ignore_errors=True)


def tell(home, followed_at, started_at):
    backup.write_json(home / backup.FOLLOW_STATUS, {"followedAt": followed_at, "startedAt": started_at})


def follow(settings, stopping):
    follower = Follower(settings, backup.database_path(settings))
    try:
        follower.store.clear_unfinished()
        kept = backup.follow_status(settings)
        started_at = time.time()
        followed_at = kept.get("followedAt")
        tell(follower.home, followed_at, started_at)
        follower.begin()
        next_question = 0
        sent = None
        while not stopping.wait(1):
            for process in (follower.process, follower.store.process):
                if process.poll() is not None:
                    raise BackupError("BACKUP_FOLLOW_STOPPED", Path(process.args[0]).name + " exit=" + str(process.returncode))
            if follower.replaced():
                follower.restart()
            if time.monotonic() < next_question:
                continue
            next_question = time.monotonic() + follower.plan["askEverySeconds"]
            asked_at = time.time()
            if follower.everything_is_there():
                followed_at = asked_at
                tell(follower.home, followed_at, started_at)
                sent = follower.send_deletion_list(sent)
            elif follower.piled_up():
                print("BACKUP_FOLLOW_PILED_UP a full copy is smaller than what is waiting", flush=True)
                stop(follower.process)
                follower.forget_local_state()
                follower.begin()
        return 0
    finally:
        follower.close()


def restore(settings, target, output, database_too=True):
    target = Path(target)
    target.mkdir(mode=0o700, parents=True, exist_ok=True)
    whoever_restores = pwd.getpwuid(os.getuid()).pw_name
    account = dict(settings, serviceAccount=whoever_restores, follow=dict(backup.follow_plan(settings), stateDirectory=str(target / ".follow")))
    database = target / "product.sqlite"
    follower = Follower(account, database)
    try:
        if database_too:
            backup.run(follower.command("restore", "-o", str(database), "-integrity-check", "full", str(database)), follower.environment())
        listed = follower.store.ask("GET", LIST_PLACE)
        content = listed.read()
        if listed.status == 200:
            (target / backup.DELETION_LIST.name).write_bytes(content)
    finally:
        follower.close()
        shutil.rmtree(target / ".follow", ignore_errors=True)
    for path in target.iterdir():
        owned_by_service(settings, path, 0o600)
    owned_by_service(settings, target, 0o700)
    print("BACKUP_FOLLOW_RESTORED " + json.dumps({"databaseBytes": database.stat().st_size if database_too else None, "deletionList": listed.status == 200}, sort_keys=True), file=output)
    return 0


def main(argv):
    parser = argparse.ArgumentParser(prog="himawari-follow")
    parser.add_argument("--settings", default=backup.DEFAULT_SETTINGS)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("run")
    restore_parser = commands.add_parser("restore")
    restore_parser.add_argument("--target", required=True)
    arguments = parser.parse_args(argv)
    stopping = threading.Event()
    for name in (signal.SIGTERM, signal.SIGINT):
        signal.signal(name, lambda *_: stopping.set())
    try:
        settings = backup.load_settings(arguments.settings)
        if not backup.follow_plan(settings):
            raise BackupError("BACKUP_CLOUDFLARE_NOT_INSTALLED")
        if arguments.command == "restore":
            return restore(settings, arguments.target, sys.stdout)
        return follow(settings, stopping)
    except (BackupError, OSError, http.client.HTTPException) as error:
        print("BACKUP_FOLLOW_FAILED " + (str(error) if isinstance(error, BackupError) else type(error).__name__ + " " + str(error)), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
