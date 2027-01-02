import contextlib
import http.client
import importlib.util
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import signal
import subprocess
import sys
import time
import urllib.parse

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE))

import configuration
import handover
import release

WALK_DID_WORSE = 3
BESIDE_OPENS, BESIDE_SAME_TROUBLE, BESIDE_OPENS_NOTHING = 0, 1, 3
SHIPPED = ('deploy.py', 'release.py', 'handover.py', 'configuration.py', 'config_targets.py', 'load-configuration.mjs', 'copy-check.mjs', 'himawari-prod.service')
SHIPPED_FROM_THE_PACKET = {'pair-supervisor.mjs': 'systemd/pair-supervisor.mjs', 'computer-check.mjs': 'acceptance/S6-computer-check.mjs'}
BACKUP_TIMERS = ('himawari-backup.timer', 'himawari-backup-drill.timer')
BACKUP_SERVICES = ('himawari-backup.service', 'himawari-backup-drill.service')
NOT_DEPLOYED = re.compile(r'(docs/|clients/|test/|\.agents/|\.claude/|\.github/|[^/]+\.md$)')
ROOT_RESERVE_BYTES = 1 << 30
GROWTH = 1.2
RUNS_KEPT = 20
ROOM_TO_DEPLOY_BYTES = 12 << 30
READY_WITHIN_SECONDS = 180
SETTLE_SECONDS = 20


class Stopped(Exception):
    def __init__(self, code, detail, status):
        super().__init__(detail)
        self.code = code
        self.status = status


def say(line, stream=None):
    try:
        print(line, file=stream or sys.stdout, flush=True)
    except OSError:
        pass


def warn(line):
    say(line, sys.stderr)


def stop(code, detail, status=3):
    raise Stopped(code, detail, status)


def clock():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def program(path):
    spec = importlib.util.spec_from_file_location(path.stem.replace('-', '_'), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@contextlib.contextmanager
def timed(name):
    started = time.monotonic()
    try:
        yield
    finally:
        say('DEPLOY_SECONDS ' + name + ' ' + format(time.monotonic() - started, '.1f'))


class Host:
    def __init__(self, instance, root=Path('/')):
        fixed = instance['fixedByTemplate']
        place = lambda path: Path(root) / str(path).lstrip('/')
        self.instance = instance
        self.account = fixed['serviceAccount']
        self.unit = fixed['unit']
        self.unit_path, self.config, self.state, self.releases = (place(fixed[key]) for key in ('unitPath', 'config', 'stateRoot', 'releasesRoot'))
        self.node = str(place(fixed['nodePath']))
        self.socket = place(instance['door']['socket'])
        self.handover_file = self.config.parent / 'handover.json'
        self.runtimes = self.state / 'runtime'
        self.operations = place(fixed['operationsRoot'])
        self.own = place('/var/lib/himawari-deploy')
        self.backup_settings = place('/etc/himawari-backup/settings.json')
        self.heartbeat_url = place('/etc/himawari-heartbeat/healthcheck-url')
        self.writeback = place('/etc/sysctl.d/60-himawari-writeback.conf')

    def identity(self):
        entry = pwd.getpwnam(self.account)
        return entry.pw_uid, entry.pw_gid

    def is_root(self):
        return os.geteuid() == 0

    def run(self, command, **options):
        return subprocess.run([str(part) for part in command], check=False, **options).returncode

    def read(self, command, **options):
        child = subprocess.run([str(part) for part in command], check=False, stdout=subprocess.PIPE, text=True, **options)
        return child.returncode, child.stdout

    def as_service(self, command):
        uid, gid = self.identity()
        confined = ['/usr/bin/setpriv', '--reuid=' + str(uid), '--regid=' + str(gid), '--init-groups', '--no-new-privs', '--bounding-set=-all', '--inh-caps=-all', '--ambient-caps=-all']
        return [*confined, '/usr/bin/env', '-i', 'HOME=' + str(self.state), 'PATH=' + str(Path(self.node).parent) + ':/usr/bin:/bin', 'LANG=C.UTF-8', *command]

    def serving(self):
        return release.serving(self.releases, self.unit_path, self.config)

    def active(self, unit):
        return self.read(['/usr/bin/systemctl', 'is-active', unit])[1].strip()

    def free_bytes(self):
        return shutil.disk_usage(self.releases).free

    def machine(self):
        return handover.Machine(self.unit, self.handover_file)

    def answers(self):
        return handover.answers_ready(self.socket)

    def answers_at(self, address):
        connection = http.client.HTTPConnection(address, timeout=5)
        try:
            connection.request('GET', '/health/ready')
            return connection.getresponse().status == 200
        except (OSError, http.client.HTTPException):
            return False
        finally:
            connection.close()

    def start(self, command):
        return subprocess.Popen([str(part) for part in command])


def put_in_service(host, folder, before):
    release.point(release.pointer(host.releases, 'previous'), before)
    release.point(release.pointer(host.releases), folder)


def ready_within(host, seconds):
    deadline = time.monotonic() + seconds
    while not (host.active(host.unit) == 'active' and host.answers()):
        if time.monotonic() > deadline:
            return False
        time.sleep(1)
    return True


def restart(host):
    host.run(['/usr/bin/systemctl', 'reset-failed', host.unit], stderr=subprocess.DEVNULL)
    if host.run(['/usr/bin/systemctl', 'restart', host.unit]) != 0 or not ready_within(host, READY_WITHIN_SECONDS):
        return False
    time.sleep(SETTLE_SECONDS)
    return ready_within(host, 0)


class Backups:
    def __init__(self, host):
        self.host = host
        self.paused = []

    def pause(self, wait_seconds=0):
        self.paused = list(BACKUP_TIMERS) if self.host.backup_settings.is_file() else []
        if self.paused and self.host.run(['/usr/bin/systemctl', 'stop', *self.paused]) != 0:
            return False
        deadline = time.monotonic() + wait_seconds
        while wait_seconds and any(self.host.active(unit) in ('active', 'activating', 'deactivating', 'reloading') for unit in BACKUP_SERVICES):
            if time.monotonic() > deadline:
                return False
            time.sleep(5)
        return True

    def resume(self):
        timers, self.paused = self.paused, []
        return not timers or self.host.run(['/usr/bin/systemctl', 'start', *timers]) == 0


class Checks:
    def __init__(self, host, folder, settings, snapshot, rehearsal):
        self.host, self.folder, self.snapshot, self.rehearsal = host, folder, snapshot, rehearsal
        self.node, self.socket, self.deployment = os.path.realpath(host.node), host.socket, settings['deploymentId']
        self.runtime = settings['runtimeDirectory']
        self.uid, self.gid = host.identity()

    def authority(self):
        return json.loads((self.host.state / 'authority.json').read_text())

    def before_the_old_release_leaves(self):
        if self.rehearsal:
            target = Path(self.runtime) / 'agent-service.migration-rehearsal.json'
            if self.host.run(self.host.as_service(['/usr/bin/tee', target]), input=json.dumps(self.rehearsal) + '\n', text=True, stdout=subprocess.DEVNULL, umask=0o077) != 0:
                handover.fail('REHEARSAL_NOT_HANDED_OVER', target)
        if self.snapshot:
            status, output = self.host.read(['/usr/bin/python3', '-I', '/usr/local/sbin/himawari-backup', 'snapshot', '--wait-seconds', str(self.host.instance['startupReadyBudgetSeconds'])])
            say(output.rstrip())
            if status != 0 or sum(line.startswith('BACKUP_SNAPSHOT ') for line in output.splitlines()) != 1:
                handover.fail('SNAPSHOT_NOT_REPORTED')

    def doctor(self):
        status, output = self.host.read(self.host.as_service([self.folder / 'bin/himawari', 'doctor', '--config', self.folder / 'config.json']))
        try:
            return json.loads(output)
        except ValueError:
            return handover.fail('DOCTOR_UNREADABLE', 'exit=' + str(status))


class Deployment:
    def __init__(self, host, repo, instance_path, commit, since='', force=False):
        self.host, self.repo, self.instance_path, self.commit, self.since, self.force = host, Path(repo), Path(instance_path), commit, since, force
        self.backups = Backups(host)
        self.probe = None
        self.package = host.own / 'incoming-package'
        self.browser_unchanged = False

    def git(self, *arguments):
        status, output = self.host.read(['/usr/bin/git', '-C', self.repo, *arguments])
        return status == 0, output.strip()

    def script(self, name, *arguments, command='bash'):
        return [*(['/usr/bin/python3', '-I'] if command == 'python' else ['bash']), self.repo / 'scripts' / name, *arguments]

    def must(self, command, code, detail, status=3):
        if self.host.run(command) != 0:
            stop(code, detail, status)

    def running_commit(self, serving):
        name = serving.folder.name
        recorded = release.record(serving.folder).get('commit')
        old_record = self.host.own / 'production' / 'release-commits' / name
        short = name.rsplit('-', 1)[-1]
        for candidate in (recorded, old_record.read_text()[:40] if old_record.is_file() else None, short if re.fullmatch('[0-9a-f]{7,40}', short) else None):
            known, commit = self.git('rev-parse', '--verify', '--quiet', candidate + '^{commit}') if candidate else (False, '')
            if known:
                return commit
        return stop('RUNNING_COMMIT_UNKNOWN', str(serving.folder) + ' is not named after a commit of this checkout; pass since', 2)

    def reason_to_skip(self):
        if self.since == self.commit:
            return 'already-running'
        if self.git('merge-base', '--is-ancestor', self.commit, self.since)[0]:
            return 'running-is-newer'
        if not self.git('merge-base', '--is-ancestor', self.since, self.commit)[0]:
            stop('SINCE_NOT_ANCESTOR', self.since + ' is not an ancestor of ' + self.commit, 2)
        changed = self.git('diff', '--name-only', self.since, self.commit)[1].splitlines()
        return None if self.force or any(NOT_DEPLOYED.match(name) is None for name in changed) else 'no-deployable-files-changed'

    def receive_package(self):
        say('CI_DEPLOY_PACKAGE')
        shutil.rmtree(self.package, ignore_errors=True)
        tree = self.git('rev-parse', self.commit + '^{tree}')[1]
        if self.host.run(self.script('delivery-mode/release-package/package.py', 'unpack', '-', self.package, '--tree', tree, command='python'), stdin=sys.stdin) != 0:
            stop('PACKAGE_REFUSED', 'the release package has to come in on standard input and hold exactly the content of ' + self.commit)

    def prepare_host(self):
        host = self.host
        status, units = host.read(['/usr/bin/systemctl', 'list-units', '--type=service', '--state=active', '--plain', '--no-legend', 'run-*'])
        for unit in [line.split()[0] for line in units.splitlines() if line.strip()]:
            if 'himawari-backup run --reason pre-deploy' in host.read(['/usr/bin/systemctl', 'show', '-p', 'ExecStart', unit])[1]:
                say('CI_DEPLOY_STALE_BACKUP_STOPPED ' + unit)
                host.run(['/usr/bin/systemctl', 'stop', unit])
        release.write(host.writeback, 'vm.dirty_background_bytes = 4194304\nvm.dirty_bytes = 16777216\n', 0o644)
        if host.run(['/usr/sbin/sysctl', '-q', '-p', host.writeback]) != 0:
            warn('CI_DEPLOY_WRITEBACK_NOT_APPLIED: a large write can make the live database wait seconds for each commit')
        for name in ('product.sqlite', 'product.sqlite-wal', 'product.sqlite-shm'):
            if (host.state / 'data' / name).exists():
                os.chmod(host.state / 'data' / name, 0o600)
        self.must(self.script('operations/account/install-account-erase.sh', 'install', '--instance', self.instance_path), 'ACCOUNT_ERASE_REFRESH_FAILED', 'could not install the program that erases a deleted account')
        if host.heartbeat_url.is_file():
            self.must(self.script('operations/heartbeat/install-heartbeat.sh', 'install', '--keep-url', '--instance', self.instance_path), 'HEARTBEAT_REFRESH_FAILED', 'could not reinstall the heartbeat and its outage push')
        status, pin = host.read(self.script('delivery-mode/host-system.py', command='python'))
        if status != 0 or host.run(['/usr/bin/python3', '-I', '-'], input=pin, text=True) != 0:
            stop('HOST_SYSTEM_FAILED', 'could not pin the next boot to the running kernel; see the HOST_SYSTEM_FAILED line above')

    def back_up(self):
        if not self.host.backup_settings.is_file():
            warn('CI_DEPLOY_BACKUP_NOT_INSTALLED: install it with scripts/operations/backup/install-backup.sh')
            return
        self.must(self.script('operations/backup/install-backup.sh', 'refresh'), 'BACKUP_REFRESH_FAILED', 'could not update himawari-backup and its timers', 6)
        if not self.backups.pause():
            stop('BACKUP_TIMERS_NOT_PAUSED', 'a timer-started backup could open the database in the middle of the deploy', 6)
        say('CI_DEPLOY_BACKUP_TIMERS_PAUSED ' + ' '.join(self.backups.paused))
        self.must(['/usr/bin/systemd-run', '--quiet', '--wait', '--collect', '--pipe', '-p', 'Nice=19', '-p', 'CPUWeight=20', '/usr/bin/python3', '-I', '/usr/local/sbin/himawari-backup', 'run', '--reason', 'pre-deploy', '--wait-seconds', '2700'], 'BACKUP_FAILED', 'the backup before deploying failed, so nothing was deployed', 6)

    def check_room(self):
        free = self.host.free_bytes()
        say('CI_DEPLOY_ROOM free=' + str(free) + ' stopsBelow=' + str(ROOM_TO_DEPLOY_BYTES))
        if free < ROOM_TO_DEPLOY_BYTES and not self.force:
            stop('ROOM_TOO_SMALL', 'nothing was deployed; see what takes the room with the disk-use action of production-ops, and deploy once by hand with force=1 when the fix itself has to be deployed', 11)

    def archive(self):
        return next(self.package.glob('linux-*.tar.gz'))

    def check_before_installing(self, serving, name):
        host, kernels = self.host, program(self.repo / 'scripts/delivery-mode/deploy-preflight.py')
        facts = {'running': os.uname().release}
        boot = host.read(['/usr/bin/python3', '-I', '-c', kernels.READ_NEXT_BOOT_KERNEL, kernels.GRUB_CONFIG, kernels.GRUB_ENVIRONMENT, kernels.BOOT_DIRECTORY])[1]
        facts.update(line.split('=', 1) for line in boot.splitlines() if '=' in line)
        room, needed = host.free_bytes(), self.archive().stat().st_size * 2
        installed = sum(path.lstat().st_size for path in serving.folder.rglob('*'))
        results = [
            ('ROOT_LOGIN', host.is_root()),
            ('HOSTNAME', os.environ.get('HIMAWARI_PACKET_HOST', '127.0.0.1') in ('127.0.0.1', 'localhost')),
            ('SERVICE_ACTIVE', host.active(host.unit) == 'active'),
            ('OPT_FREE', room >= needed),
            ('STATE_FREE', shutil.disk_usage(host.state.parent).free >= needed),
            ('ROOT_FREE_AFTER_INSTALL', room - installed * GROWTH >= ROOT_RESERVE_BYTES),
            ('NEXT_BOOT_KERNEL_IS_RUNNING_KERNEL', facts.get('nextBootKernel') == facts.get('savedBootKernel') == facts['running']),
        ]
        embedding = self.host.instance['configTargets'].get('embedding') or {}
        if embedding.get('provider') == 'local-onnx':
            command = self.script('delivery-mode/embedding-artifact-check.py', host.state, embedding['model'], embedding['artifactSha256'], embedding['dimensions'], command='python')
            facts['embedding'] = host.read(command)[1].strip()
            results.append(('LOCAL_EMBEDDING_ARTIFACT_INSTALLED', facts['embedding'] == 'embeddingArtifact=ok'))
        for place in (host.releases / name, host.releases / (release.UNFINISHED + name), host.runtimes / name, self.run_folder(name)):
            results.append(('TARGET_PATH_ABSENT ' + str(place), not os.path.lexists(place)))
        for check, passed in results:
            say('PREFLIGHT_CHECK ' + check + (' passed' if passed else ' failed'))
        if not all(passed for _, passed in results):
            stop('PREFLIGHT_FAILED', 'the running release was not changed; ' + json.dumps({**facts, 'freeBytes': room, 'installedBytes': installed}))
        claims = program(self.repo / 'scripts/delivery-mode/untested-claims.py').check_range(self.since, self.commit, str(self.repo))
        if claims:
            stop('UNTESTED_CLAIMS', claims)

    def run_folder(self, name):
        return self.host.own / 'runs' / name

    def remember_commit(self, name):
        commits = self.host.own / 'production' / 'release-commits'
        commits.mkdir(parents=True, exist_ok=True)
        release.write(commits / name, self.commit + '\n', 0o644)

    def begin_run(self, name):
        runs = self.host.own / 'runs'
        self.run_folder(name).mkdir(parents=True)
        for old in sorted(runs.iterdir(), key=lambda path: path.stat().st_mtime)[:-RUNS_KEPT]:
            shutil.rmtree(old)

    def door(self, mode):
        return self.host.run(self.script('operations/door/door.py', mode, '--instance', self.instance_path, command='python')) == 0

    def start_probe(self, name, serving):
        host, port = self.host.instance['door']['listen'].rsplit(':', 1)
        settings = self.host.instance['handoffProbe']
        authority = urllib.parse.urlsplit(json.loads(serving.config.read_text())['publicOrigin']).netloc
        self.samples = self.run_folder(name) / 'handoff-probe.jsonl'
        command = self.script('delivery-mode/handoff_probe.py', 'run', '--connect-host', host, '--port', port, '--authority', authority, '--request-timeout', settings['cloudflareOriginTimeoutSeconds'], '--interval', settings['intervalSeconds'], '--samples', self.samples, command='python')
        self.probe = self.host.start(command)

    def probe_noticed_nothing(self):
        if self.probe is None:
            return True
        self.probe.terminate()
        self.probe.wait()
        self.probe = None
        return self.host.run(self.script('delivery-mode/handoff_probe.py', 'report', '--samples', self.samples, '--swift', self.repo / self.host.instance['handoffProbe']['appGraceSource'], command='python')) == 0

    def ship_program(self, folder):
        shipped = folder / 'deploy'
        shipped.mkdir(exist_ok=True)
        sources = {name: HERE / name for name in SHIPPED} | {name: self.repo / 'scripts/delivery-mode/packet-template' / place for name, place in SHIPPED_FROM_THE_PACKET.items()} | {'instance.json': self.instance_path}
        for name, source in sources.items():
            release.write(shipped / name, source.read_text(), 0o644)

    def describe(self, folder, name, commit, settings):
        release.write(folder / release.RECORD, json.dumps({'name': name, 'commit': commit, 'runtimeDirectory': settings['runtimeDirectory']}, indent=2) + '\n', 0o644)

    def install(self, serving, name):
        settings = configuration.build(json.loads(serving.config.read_text()), self.host.instance, self.host.runtimes / name)

        def fill(staged):
            release.write(staged / 'config.json', configuration.text(settings), 0o640, self.host.identity()[1])
            shutil.copyfile(self.package / 'computer-images.json', staged / 'computer-images.json')
            self.ship_program(staged)
            self.describe(staged, name, self.commit, settings)
            if self.host.run(self.host.as_service([self.host.node, staged / 'deploy/load-configuration.mjs', staged, staged / 'config.json'])) != 0:
                release.refuse('CONFIGURATION_REFUSED_BY_THE_NEW_RELEASE', staged / 'config.json')

        return release.install(self.host.releases, name, self.archive(), fill), settings

    def check_computer(self, folder):
        if self.host.run(self.host.as_service([self.host.node, '--no-global-search-paths', folder / 'deploy/computer-check.mjs', folder / 'config.json', folder / release.RUNTIME])) != 0:
            release.refuse('COMPUTER_CHECK_FAILED')

    def check_copy(self, serving, folder):
        uid, gid = self.host.identity()
        settings = {'configuration': folder / 'config.json', 'oldConfiguration': serving.config, 'stateRoot': self.host.state, 'uid': uid, 'gid': gid, 'account': self.host.account, 'prefix': folder, 'oldPrefix': serving.folder, 'node': self.host.node, 'runuser': '/usr/sbin/runuser', 'takeoverBudgetMs': self.host.instance['startupReadyBudgetSeconds'] * 1000}
        status, output = self.host.read([self.host.node, '--no-global-search-paths', folder / 'deploy/copy-check.mjs', json.dumps(settings, default=str)])
        say(output.rstrip())
        if status != 0:
            release.refuse('COPY_CHECK_FAILED')
        return json.loads(output.strip().splitlines()[-1].split(' ', 1)[1]).get('rehearsal')

    def adopt(self, serving):
        host, unit = self.host, (HERE / 'himawari-prod.service').read_text()
        pointed = release.pointer(host.releases) / 'config.json'
        if serving.pointed and host.config.is_symlink() and host.unit_path.read_text() == unit:
            return
        if not serving.pointed:
            kept = host.own / 'before-folders'
            kept.mkdir(exist_ok=True)
            for source in (host.unit_path, host.config):
                if not (kept / source.name).exists():
                    shutil.copy2(source, kept / source.name)
            settings = serving.config.read_text()
            release.write(serving.folder / 'config.json', settings, 0o640, host.identity()[1])
            self.ship_program(serving.folder)
            self.describe(serving.folder, serving.folder.name, self.since, json.loads(settings))
            release.point(release.pointer(host.releases), serving.folder)
        release.write(host.unit_path, unit, 0o644)
        self.must(['/usr/bin/systemctl', 'daemon-reload'], 'UNIT_NOT_LOADED', host.unit_path)
        release.point(host.config, pointed)
        say('DEPLOY_FOLDERS_ADOPTED ' + str(serving.folder))

    @contextlib.contextmanager
    def step(self, name):
        self.at = name
        say('DEPLOY_STEP_START ' + name + ' ' + clock())
        with timed(name):
            yield
        say('DEPLOY_STEP_PASSED ' + name)
        self.at = ''

    def switch(self, serving, name):
        folder = self.host.releases / name
        change = None
        try:
            with self.step('S1_INSTALL'):
                folder, settings = self.install(serving, name)
            with self.step('S6_COMPUTER_CHECK'):
                self.check_computer(folder)
            with self.step('S1_COPY_CHECK'):
                rehearsal = self.check_copy(serving, folder)
            with self.step('S7_HANDOVER'), undisturbed():
                self.adopt(serving)
                change = handover.Handover(self.host.machine(), serving.folder, folder, self.host.instance['startupReadyBudgetSeconds'])
                status, report = change.perform(Checks(self.host, folder, settings, self.host.backup_settings.is_file(), rehearsal))
                say('DEPLOY_HANDOVER ' + json.dumps(report))
                if status == handover.UNTOUCHED:
                    change.leaving = False
                if status != 0:
                    release.refuse('HANDED_BACK' if status == handover.HANDED_BACK else 'OLD_RELEASE_KEPT')
                put_in_service(self.host, folder, serving.folder)
            return self.result('passed', 0)
        except Exception as error:
            warn('DEPLOY_STOPPED_AT ' + self.at + ' ' + str(error))
            return self.recover(folder, change, str(error))

    def recover(self, folder, change, reason):
        if change is None or not change.leaving:
            kind = 'stopped-before-service-stop'
            warn('DEPLOY_SERVICE_UNTOUCHED: the old release is still running')
        elif reason == 'HANDED_BACK':
            kind = 'recovered'
            warn('DEPLOY_HANDED_BACK: the new release was not healthy while the old one stood by warm, so the old one took over again')
        else:
            say('DEPLOY_AUTO_RECOVERY_START restarting ' + self.host.unit + ' on ' + str(release.pointer(self.host.releases).resolve()))
            kind = 'recovered' if restart(self.host) else 'recovery-failed'
            warn('DEPLOY_AUTO_RECOVERY_' + ('PASSED: the old release is running again' if kind == 'recovered' else 'FAILED: the old release did not answer; the new one is kept for diagnosis'))
        if kind != 'recovery-failed':
            release.remove_unfinished(self.host.releases)
            if folder.is_dir() and self.host.serving().folder != folder:
                release.remove(folder)
        return self.result(kind, 4)

    def result(self, kind, status):
        say('DEPLOY_RESULT ' + json.dumps({'result': kind, 'stoppedAt': self.at, 'exit': status}, separators=(',', ':')))
        return status

    def ready_through_the_door(self):
        deadline = time.monotonic() + 120
        while not (self.host.active(self.host.unit) == 'active' and self.host.answers_at(self.host.instance['door']['listen'])):
            if time.monotonic() > deadline:
                return False
            time.sleep(1)
        return True

    def install_computers(self, mode, *arguments):
        return self.host.read(self.script('operations/computers/install-computers.sh', mode, '--release', self.host.serving().folder, *arguments))

    def ensure_computers(self):
        folder = self.host.serving().folder
        say('CI_DEPLOY_COMPUTERS ' + str(folder))
        own = folder / 'computer-images.json'
        status, output = self.install_computers('ensure', '--images', own if own.is_file() else self.package / 'computer-images.json')
        say(output.rstrip())
        self.browser_unchanged = 'COMPUTERS_BROWSER_UNCHANGED' in output
        if status != 0:
            stop('COMPUTERS_FAILED', "the service is up, but each user's computer service did not install or start; see journalctl -u himawari-computers", 7)

    def keep_computers_running(self):
        try:
            self.ensure_computers()
        except Stopped as stopped:
            warn('CI_DEPLOY_COMPUTERS_NOT_RESTARTED: ' + str(stopped))

    def walk_browser(self, *arguments):
        return self.host.run(self.script('operations/browser-walk.sh', *arguments))

    def check_browser(self):
        say('CI_DEPLOY_BROWSER_WALK')
        walked = self.walk_browser()
        if walked == 0:
            return
        if walked == 1:
            warn('CI_DEPLOY_BROWSER_SITES_FAILED: some sites did not pass, and none of them passed before this release either; the daily walk reports them')
            return
        if walked != WALK_DID_WORSE:
            stop('BROWSER_NOT_CHECKED', 'the release runs, but the browser walk itself stopped with ' + str(walked), 10)
        warn('CI_DEPLOY_BROWSER_ASKED_AGAIN: some sites that used to pass did not, so the same sites are walked once more')
        if self.walk_browser('--same-questions') in (0, 1):
            warn('CI_DEPLOY_BROWSER_SITE_RECOVERED: the browser of this release opened the same sites when it was asked again, so it keeps running')
            return
        before = self.walk_beside('before', release.previous(self.host.releases))
        if before == BESIDE_SAME_TROUBLE:
            warn('CI_DEPLOY_BROWSER_SITE_CHANGED: the release before this one does not pass on those sites either, so this release did not break them and it keeps running; the daily walk reports them')
            return
        if before == BESIDE_OPENS_NOTHING:
            stop('BROWSER_BROKEN', 'the release runs, but the browser is of no use, and neither is the one before it', 10)
        if before == BESIDE_OPENS and self.walk_beside('now', self.host.serving().folder) == BESIDE_OPENS:
            warn('CI_DEPLOY_BROWSER_SITE_RECOVERED: the browser of this release opened the same sites from the same fresh start as the one before it, so it keeps running')
            return
        compared = 'than the one before it on the same sites' if before == BESIDE_OPENS else 'on sites that used to pass, and the release before it could not be asked (' + str(before) + ')'
        if self.browser_unchanged:
            stop('BROWSER_BROKEN', 'the release runs, but its browser did worse twice ' + compared, 10)
        self.browser_goes_back()
        stop('BROWSER_WENT_BACK', 'the release runs, but its browser did worse twice ' + compared + ', so the browser before it is running again', 10)

    def walk_beside(self, whose, folder):
        if folder is None:
            return None
        earlier = ['--earlier-image'] if whose == 'before' and not self.browser_unchanged else []
        say('CI_DEPLOY_BROWSER_BESIDE ' + whose + ' ' + str(folder))
        return self.host.run(self.script('operations/browser-walk-beside.sh', whose, '--release', folder, *earlier))

    def browser_goes_back(self):
        status, output = self.install_computers('go-back')
        say(output.rstrip())
        if status != 0:
            stop('BROWSER_BROKEN', 'the release runs, but its browser did worse and the one before it did not come back', 10)

    def report_room(self):
        disk = json.loads((self.repo / 'scripts/operations/computers/settings.json').read_text())['computer']['projects']['disk']
        free, wanted = self.host.free_bytes(), disk['startBytes'] + disk['reserveBytes']
        say('CI_DEPLOY_ROOM_' + ('LOW' if free < wanted else 'ENOUGH') + ' free=' + str(free) + ' wanted=' + str(wanted))

    def remove_older(self, *keep):
        for folder in release.remove_older(self.host.releases, keep):
            say('DEPLOY_RELEASE_REMOVED ' + str(folder))

    def deploy(self):
        serving, asked = self.host.serving(), self.since
        self.since = self.since or self.running_commit(serving)
        say('CI_DEPLOY_RUNNING ' + self.since)
        skipped = self.reason_to_skip()
        if skipped:
            say('CI_DEPLOY_SKIPPED ' + skipped)
            if skipped == 'already-running' and not asked:
                self.receive_package()
                self.ensure_computers()
                self.check_browser()
            return 0
        with timed('receive-package'):
            self.receive_package()
        with timed('prepare-host'):
            self.prepare_host()
            release.remove_unfinished(self.host.releases)
        with timed('backup'):
            self.back_up()
        say('CI_DEPLOY_PREPARE ' + self.commit)
        name = release.free_name((self.host.releases, self.host.runtimes, self.host.own / 'runs'), self.commit)
        with timed('checks'):
            self.check_room()
            self.check_before_installing(serving, name)
        self.begin_run(name)
        if not self.door('install'):
            stop('DOOR_INSTALL_FAILED', 'could not install or refresh the door in front of the service; see the DOOR_FAILED line above')
        self.start_probe(name, serving)
        status = self.switch(serving, name)
        if status != 0:
            self.probe_noticed_nothing()
            warn('CI_DEPLOY_FAILED exit=' + str(status))
            self.keep_computers_running()
            return status
        if not self.door('start'):
            stop('DOOR_NOT_OPEN', 'the new release runs on its socket, but the door in front of it did not open', 5)
        if not self.ready_through_the_door():
            self.probe_noticed_nothing()
            self.keep_computers_running()
            warn('CI_DEPLOY_NOT_READY: ' + self.host.unit + ' is not active or /health/ready did not answer through the door within 120 seconds')
            return 5
        say('CI_DEPLOY_READY ' + self.commit)
        self.remember_commit(name)
        unnoticed = self.probe_noticed_nothing()
        with timed('computers'):
            self.ensure_computers()
        with timed('remove-older'):
            self.remove_older(self.host.releases / name, serving.folder)
        self.report_room()
        with timed('browser'):
            self.check_browser()
        if not unnoticed:
            stop('HANDOFF_GAP_OVER', 'the new release runs, but the app would have noticed the switch; see the HANDOFF_GAP line above', 9)
        return 0

    def perform(self):
        try:
            return self.deploy()
        except Stopped as stopped:
            warn('CI_DEPLOY_REFUSED ' + stopped.code + ': ' + str(stopped))
            return stopped.status
        finally:
            self.probe_noticed_nothing()
            timers = ' '.join(self.backups.paused)
            if self.backups.resume():
                if timers:
                    say('CI_DEPLOY_BACKUP_TIMERS_RESUMED ' + timers)
            else:
                warn('CI_DEPLOY_BACKUP_TIMERS_NOT_RESUMED: start ' + timers + ' by hand; the backup check pushes an alert after its age limit')
            shutil.rmtree(self.package, ignore_errors=True)


def go_back(host):
    serving, before = host.serving(), release.previous(host.releases)
    if not serving.pointed or before is None or before == serving.folder:
        warn('ROLLBACK_STOPPED NO_RELEASE_TO_GO_BACK_TO')
        return 1
    backups = Backups(host)
    try:
        if not backups.pause(2700):
            warn('ROLLBACK_STOPPED BACKUP_STILL_RUNNING')
            return 1
        say('ROLLBACK_REMOTE_RESULT ' + json.dumps({'mode': 'pause-backups', 'passed': True, 'pausedBackupTimers': backups.paused, 'pausedAt': time.time()}))
        say('ROLLBACK_BACKUPS_HELD paused=' + (','.join(backups.paused) or 'none') + ': no backup runs while the earlier release starts')
        put_in_service(host, before, serving.folder)
        if restart(host):
            say('ROLLBACK_PASSED route=pointer release=' + str(before))
            return 0
        say('ROLLBACK_FALLBACK_START: the earlier release did not answer, so the one that ran until now starts again')
        put_in_service(host, serving.folder, before)
        running = restart(host)
        warn('ROLLBACK_STOPPED EARLIER_RELEASE_DID_NOT_START; ' + str(serving.folder) + (' runs again' if running else ' did not answer either'))
        return 1
    finally:
        timers = backups.paused
        resumed_at = time.time()
        if timers and backups.resume():
            say('ROLLBACK_REMOTE_RESULT ' + json.dumps({'mode': 'resume-backups', 'passed': True, 'resumedBackupTimers': timers, 'resumedAt': resumed_at}))
            say('ROLLBACK_BACKUP_TIMERS_RESUMED ' + ' '.join(timers))
        elif timers:
            warn('ROLLBACK_BACKUP_TIMERS_NOT_RESUMED: start ' + ' '.join(timers) + ' by hand')


def leave_folders(host):
    serving = host.serving()
    if not serving.pointed:
        return 0
    folder, pointed = serving.folder, '/opt/himawari/current'
    operations = host.operations / ('folders-' + folder.name[:10].replace('-', ''))
    operations.mkdir(parents=True, exist_ok=True)
    release.write(operations / 'pair-supervisor.mjs', (folder / 'deploy/pair-supervisor.mjs').read_text(), 0o644)
    unit = (HERE / 'himawari-prod.service').read_text()
    for before, after in ((pointed + '/deploy/', str(operations) + '/'), (pointed + '/config.json', str(host.config)), (pointed, str(folder))):
        unit = unit.replace(before, after)
    settings = folder / 'config.json'
    release.write(host.config, settings.read_text(), 0o600)
    os.chown(host.config, *host.identity())
    release.write(host.unit_path, unit, 0o644)
    for name in ('previous', 'current'):
        release.pointer(host.releases, name).unlink(missing_ok=True)
    say('DEPLOY_FOLDERS_LEFT ' + str(folder))
    return 0 if host.run(['/usr/bin/systemctl', 'daemon-reload']) == 0 else 1


@contextlib.contextmanager
def undisturbed():
    signals = (signal.SIGTERM, signal.SIGHUP, signal.SIGINT)
    before = [signal.signal(name, signal.SIG_IGN) for name in signals]
    try:
        yield
    finally:
        for name, handler in zip(signals, before):
            signal.signal(name, handler)


def interrupted(number, frame):
    raise SystemExit(128 + number)


def main(arguments):
    os.umask(0o022)
    for name in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(name, interrupted)
    if arguments == ['go-back']:
        return go_back(Host(json.loads((HERE / 'instance.json').read_text())))
    if arguments not in (['deploy'], ['leave-folders']):
        raise SystemExit('usage: deploy.py deploy | go-back | leave-folders')
    repo = HERE.parents[1]
    instance = repo / 'scripts/delivery-mode/instances' / (os.environ.get('HIMAWARI_DEPLOY_INSTANCE', 'andy-production') + '.json')
    if arguments == ['leave-folders']:
        return leave_folders(Host(json.loads(instance.read_text())))
    return Deployment(Host(json.loads(instance.read_text())), repo, instance, os.environ['HIMAWARI_DEPLOY_COMMIT'], os.environ.get('HIMAWARI_DEPLOY_SINCE', ''), os.environ.get('HIMAWARI_DEPLOY_FORCE') == '1').perform()


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
