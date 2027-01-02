import contextlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(HERE))
import deploy
import handover
import release
import test_configuration
import test_handover
import test_release

NEEDED = ('scripts/deploy', 'scripts/delivery-mode/instances', 'scripts/delivery-mode/packet-template/systemd', 'scripts/delivery-mode/packet-template/acceptance', 'scripts/delivery-mode/deploy-preflight.py', 'scripts/delivery-mode/deploy-target-paths.py', 'scripts/delivery-mode/embedding-artifact-check.py', 'scripts/delivery-mode/untested-claims.py', 'scripts/operations/computers/settings.json')
OLD_NAME = '2026-12-31-0lder0ne'
CHECKS = json.loads((REPO / 'scripts/delivery-mode/rehearsal/checks.json').read_text())['checks']
SAID_BY_THE_PROGRAM = ('backup-timers-paused', 'backup-timers-resumed', 'room-before-deploy', 'preflight-root', 'preflight-hostname', 'preflight-service', 'preflight-opt-free', 'preflight-state-free', 'preflight-room-after', 'preflight-kernel', 'preflight-embedding', 'preflight-targets', 'step-install', 'step-computer-check', 'step-copy-check', 'step-handover', 'deploy-passed', 'new-release-ready', 'room-after-deploy')


class Clock:
    def __init__(self):
        self.passed = 0.0

    def monotonic(self):
        return self.passed

    def time(self):
        return 1800000000 + self.passed

    def sleep(self, seconds):
        self.passed += seconds


class Supervisor(test_handover.Supervisor):
    def __init__(self, host):
        super().__init__()
        self.host = host
        self.starting = {}
        serving = str(host.serving().folder)
        self.generations['g0']['folder'] = serving

    def ask(self, request):
        if 'prefix' in request:
            self.starting.setdefault(request['prefix'], list(test_handover.STANDING_BY))
        super().ask(request)
        self.host.running = Path(self.serving_folder)

    def process(self, pid):
        return {**super().process(pid), 'uid': {str(os.getuid())}, 'gid': {str(os.getgid())}, 'executable': os.path.realpath(self.host.node)}


class Host(deploy.Host):
    def __init__(self, instance, root):
        super().__init__(instance, root)
        self.commands = []
        self.failing = {}
        self.timers = set(deploy.BACKUP_TIMERS)
        self.running = None
        self.silent = set()
        self.supervisor = None
        self.spoil = lambda supervisor: None
        self.walks = []
        self.beside = []
        self.unchanged = False
        self.asked_beside = []
        self.before_restart = lambda: None

    def identity(self):
        return os.getuid(), os.getgid()

    def is_root(self):
        return True

    def name_of(self, command):
        words = [str(word) for word in command]
        for word in words:
            if 'scripts/' in word or '/deploy/' in word:
                return Path(word).name + ''.join(' ' + following for following in words[words.index(word) + 1:][:1])
        return ' '.join(Path(word).name if '/' in word else word for word in words)

    def answer(self, command):
        name = self.name_of(command)
        self.commands.append(name)
        for start, status in self.failing.items():
            if name.startswith(start):
                return status, ''
        if name.startswith('package.py unpack'):
            target = Path(command[command.index('-') + 1])
            target.mkdir(parents=True)
            test_release.package(target / 'linux-arm64-abi127.tar.gz')
            (target / 'computer-images.json').write_text('{}')
        if name.startswith('copy-check.mjs'):
            self.copied = json.loads(command[-1])
            return 0, 'COPY_CHECK_PASSED {"currentSchema":1,"targetSchema":1}\n'
        if name.startswith('browser-walk-beside.sh'):
            self.asked_beside.append([str(word) for word in command[2:]])
            return self.beside.pop(0), ''
        if name.startswith('browser-walk.sh'):
            return self.walks.pop(0) if self.walks else 0, ''
        if name.startswith('install-computers.sh'):
            return 0, ('COMPUTERS_BROWSER_UNCHANGED image=x\n' if self.unchanged else '') + 'COMPUTERS_READY image=x\n'
        if name.startswith('embedding-artifact-check.py'):
            return 0, 'embeddingArtifact=ok\n'
        if 'runningKernel' in name or 'vmlinuz' in name:
            kernel = os.uname().release
            return 0, 'nextBootKernel=' + kernel + '\nsavedBootKernel=' + kernel + '\n'
        if ' doctor ' in name:
            return 0, json.dumps(test_handover.Checks(None).doctor_answer)
        if 'snapshot' in name:
            return 0, 'BACKUP_SNAPSHOT {}\n'
        if name.startswith('systemctl stop'):
            self.timers -= set(name.split())
        if name.startswith('systemctl start'):
            self.timers |= set(name.split()[2:])
        if name.startswith('systemctl restart'):
            self.before_restart()
            self.running = self.serving().folder
        return 0, ''

    def run(self, command, **options):
        return self.answer(command)[0]

    def read(self, command, **options):
        if str(command[0]).endswith('/git'):
            return super().read(command, **options)
        if 'is-active' in command:
            return 0, 'active\n' if command[-1] == self.unit or command[-1] in self.timers else 'inactive\n'
        return self.answer(command)

    def start(self, command):
        self.commands.append('probe started')
        return subprocess.Popen(['/bin/sleep', '60'])

    def free_bytes(self):
        return 100 << 30

    def machine(self):
        self.supervisor = Supervisor(self)
        self.spoil(self.supervisor)
        return self.supervisor

    def answers(self):
        return self.running not in self.silent

    def answers_at(self, address):
        return self.answers()


class DeployTest(unittest.TestCase):
    TAG = '[ADR 0447]'

    @classmethod
    def setUpClass(cls):
        cls.shared = tempfile.TemporaryDirectory()
        cls.repo = Path(cls.shared.name) / 'repo'
        for name in NEEDED:
            source, target = REPO / name, cls.repo / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copytree(source, target) if source.is_dir() else shutil.copy2(source, target)
        cls.git('init', '-q', '-b', 'main')
        cls.commits = {}
        for name, path in (('older', 'apps/a.ts'), ('old', 'apps/b.ts'), ('words', 'docs/c.md'), ('new', 'apps/d.ts'), ('newer', 'apps/e.ts')):
            (cls.repo / path).parent.mkdir(exist_ok=True)
            (cls.repo / path).write_text(name)
            cls.git('add', '-A')
            cls.git('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '-m', name)
            cls.commits[name] = cls.git('rev-parse', 'HEAD')

    @classmethod
    def tearDownClass(cls):
        cls.shared.cleanup()

    @classmethod
    def git(cls, *arguments):
        return subprocess.run(['git', '-C', str(cls.repo), *arguments], capture_output=True, text=True, check=True).stdout.strip()

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.instance = self.repo / 'scripts/delivery-mode/instances/andy-production.json'
        self.host = Host(json.loads(self.instance.read_text()), self.root)
        host = self.host
        for folder in (host.releases, host.unit_path.parent, host.config.parent, host.state / 'data', host.own, host.backup_settings.parent, host.writeback.parent, Path(host.node).parent):
            folder.mkdir(parents=True, exist_ok=True)
        host.backup_settings.write_text('{}')
        Path(host.node).write_text('')
        self.old = host.releases / OLD_NAME
        (self.old / release.RUNTIME).mkdir(parents=True)
        self.old_runtime = host.runtimes / '0lder0ne-20261231'
        self.old_runtime.mkdir(parents=True)
        self.original = {**test_configuration.serving(), 'deploymentId': 'production', 'publicOrigin': 'https://himawari.example', 'runtimeDirectory': str(self.old_runtime)}
        host.config.write_text(json.dumps(self.original))
        host.unit_path.write_text('ExecStart=/node /operations/pair-supervisor.mjs --prefix ' + str(self.old) + ' --config ' + str(host.config) + '\n')
        (host.state / 'authority.json').write_text('{}')
        host.running = self.old
        self.patch(deploy.Checks, 'authority', lambda checks: {'status': 'active', 'authorityEpoch': 3, 'fencingToken': self.host.supervisor.fence})
        self.patch(deploy, 'time', Clock())
        change = handover.Handover
        self.patch(handover, 'Handover', lambda machine, old, new, budget: change(machine, old, new, budget, machine.pause, machine.now))

    def patch(self, holder, name, value):
        self.addCleanup(setattr, holder, name, getattr(holder, name))
        setattr(holder, name, value)

    def deploy(self, commit='new', since='old', force=False):
        self.said = io.StringIO()
        with contextlib.redirect_stdout(self.said), contextlib.redirect_stderr(self.said):
            program = deploy.Deployment(self.host, self.repo, self.instance, self.commits[commit], self.commits[since] if since else '', force)
            return program.perform()

    def go_back(self):
        self.said = io.StringIO()
        with contextlib.redirect_stdout(self.said), contextlib.redirect_stderr(self.said):
            return deploy.go_back(self.host)

    def folders(self):
        return sorted(path.name for path in self.host.releases.iterdir())

    def assert_serves(self, folder):
        serving = self.host.serving()
        self.assertEqual((serving.folder, self.host.running), (folder, folder), self.said.getvalue())
        self.assertEqual(json.loads(serving.config.read_text())['runtimeDirectory'], json.loads((folder / 'config.json').read_text())['runtimeDirectory'] if serving.pointed else str(self.old_runtime))

    def test_the_first_folder_deploy_takes_the_running_release_along_and_points_to_the_new_one(self):
        self.assertEqual(self.deploy(), 0, self.said.getvalue())
        new = self.host.serving().folder
        self.assert_serves(new)
        self.assertTrue(new.name.endswith(self.commits['new'][:8]))
        self.assertEqual(release.record(new)['commit'], self.commits['new'])
        self.assertEqual(release.previous(self.host.releases), self.old)
        self.assertEqual(json.loads((self.old / 'config.json').read_text()), self.original)
        self.assertEqual(self.host.config.resolve(), new / 'config.json')
        self.assertIn('/opt/himawari/current/deploy/pair-supervisor.mjs', self.host.unit_path.read_text())
        self.assertEqual((self.host.own / 'production/release-commits' / new.name).read_text().strip(), self.commits['new'])
        kept = self.host.own / 'before-folders'
        self.assertEqual(json.loads((kept / 'config.json').read_text()), self.original)
        self.assertIn('/operations/pair-supervisor.mjs', (kept / self.host.unit).read_text())
        self.assertEqual(json.loads((new / 'config.json').read_text())['runtimeDirectory'], str(self.host.runtimes / new.name))
        for name in (*deploy.SHIPPED, *deploy.SHIPPED_FROM_THE_PACKET, 'instance.json'):
            self.assertTrue((new / 'deploy' / name).is_file(), name)

    def leave_folders(self):
        self.said = io.StringIO()
        with contextlib.redirect_stdout(self.said), contextlib.redirect_stderr(self.said):
            return deploy.leave_folders(self.host)

    def test_the_old_way_of_deploying_finds_the_running_release_again_after_leaving_the_folders(self):
        self.deploy()
        new = self.host.serving().folder
        written = (new / 'config.json').read_text()
        self.assertEqual(self.leave_folders(), 0, self.said.getvalue())
        serving = self.host.serving()
        self.assertEqual((serving.folder, serving.config, serving.pointed), (new, self.host.config, False))
        self.assertFalse(self.host.config.is_symlink())
        self.assertEqual(self.host.config.read_text(), written)
        found = re.search(r'^ExecStart=\S+ --no-global-search-paths (/opt/himawari/operations/[a-z][a-z0-9]*-[0-9]{8})/pair-supervisor\.mjs --prefix (\S+) --config /etc/himawari/config\.json --handover-file ', self.host.unit_path.read_text().replace(str(self.root), ''), re.M)
        self.assertEqual(found.group(2), '/opt/himawari/releases/' + new.name)
        self.assertEqual((self.root / found.group(1)[1:] / 'pair-supervisor.mjs').read_text(), (new / 'deploy/pair-supervisor.mjs').read_text())
        self.assertNotIn('systemctl restart himawari-prod.service', self.host.commands)
        self.assertEqual(self.host.commands[-1], 'systemctl daemon-reload')

    def test_deploying_into_folders_works_again_after_leaving_them(self):
        self.deploy()
        first = self.host.serving().folder
        self.leave_folders()
        self.assertEqual(self.deploy('newer', 'new'), 0, self.said.getvalue())
        self.assert_serves(self.host.serving().folder)
        self.assertTrue(self.host.serving().pointed)
        self.assertEqual(release.previous(self.host.releases), first)

    def test_there_is_nothing_to_leave_before_the_first_folder_deploy(self):
        unit = self.host.unit_path.read_text()
        self.assertEqual(self.leave_folders(), 0)
        self.assertEqual((self.host.unit_path.read_text(), self.host.commands), (unit, []))

    def test_it_says_every_line_the_rehearsal_looks_for(self):
        self.deploy()
        lines = self.said.getvalue().splitlines()
        for check in CHECKS:
            if check['id'] in SAID_BY_THE_PROGRAM:
                self.assertGreaterEqual(sum(re.search(check['line'], line) is not None for line in lines), check.get('times', 1), check['id'])

    def test_the_pre_deploy_backup_ends_and_every_check_passes_before_the_old_release_is_touched(self):
        self.deploy()
        order = [next(index for index, command in enumerate(self.host.commands) if command.startswith(start)) for start in ('install-backup.sh refresh', 'systemctl stop himawari-backup.timer', 'systemd-run', 'door.py install', 'probe started', 'load-configuration.mjs', 'computer-check.mjs', 'copy-check.mjs', 'systemctl daemon-reload', 'door.py start', 'install-computers.sh ensure', 'browser-walk.sh')]
        self.assertEqual(order, sorted(order))
        self.assertEqual(self.host.timers, set(deploy.BACKUP_TIMERS))

    def test_the_next_deploy_keeps_two_releases_and_removes_the_one_before_them(self):
        self.deploy()
        first = self.host.serving().folder
        self.assertEqual(self.deploy('newer', since=None), 0, self.said.getvalue())
        second = self.host.serving().folder
        self.assertEqual(self.folders(), sorted([first.name, second.name]))
        self.assertEqual(release.previous(self.host.releases), first)
        self.assertFalse(self.old_runtime.exists())
        self.assertIn('CI_DEPLOY_RUNNING ' + self.commits['new'], self.said.getvalue())

    def assert_old_release_kept(self, kind, status=4):
        self.assertEqual(self.deploy(), status, self.said.getvalue())
        self.assertIn('"result":"' + kind + '"', self.said.getvalue())
        self.assert_serves(self.old)
        self.assertEqual(self.folders(), [OLD_NAME])
        self.assertEqual(self.host.timers, set(deploy.BACKUP_TIMERS))
        self.assertIn('install-computers.sh ensure', self.host.commands)

    def test_a_check_that_fails_before_the_handover_leaves_the_old_release_running_and_nothing_behind(self):
        for command in ('load-configuration.mjs', 'computer-check.mjs', 'copy-check.mjs'):
            with self.subTest(command=command):
                self.host.failing = {command: 1}
                self.assert_old_release_kept('stopped-before-service-stop')
                self.assertNotIn('systemctl restart ' + self.host.unit, self.host.commands)
                self.assertFalse(release.pointer(self.host.releases).is_symlink())

    def test_a_new_release_that_does_not_start_leaves_the_old_one_running(self):
        self.host.spoil = lambda supervisor: supervisor.starting.update({str(self.host.releases / name): [(1, {'event': 'startup.failed', 'code': 'X'})] for name in self.folders()})
        self.assert_old_release_kept('stopped-before-service-stop')
        self.assertNotIn('systemctl restart ' + self.host.unit, self.host.commands)

    def test_a_new_release_that_stops_answering_hands_back(self):
        self.host.spoil = lambda supervisor: setattr(supervisor, 'silent_after', 1)
        self.assert_old_release_kept('recovered')
        self.assertNotIn('systemctl restart ' + self.host.unit, self.host.commands)

    def test_a_new_release_that_fails_after_the_old_one_left_is_replaced_by_restarting_on_the_unmoved_pointer(self):
        self.host.spoil = lambda supervisor: setattr(supervisor, 'taking_over', [(1, {'event': 'service.failed'})])
        self.host.before_restart = lambda: self.assertEqual(release.pointer(self.host.releases).resolve(), self.old)
        self.assert_old_release_kept('recovered')
        self.assertIn('systemctl restart ' + self.host.unit, self.host.commands)

    def test_when_the_old_release_does_not_come_back_either_everything_is_kept_for_diagnosis(self):
        self.host.spoil = lambda supervisor: setattr(supervisor, 'taking_over', [(1, {'event': 'service.failed'})])
        self.host.silent = {self.old}
        self.assertEqual(self.deploy(), 4)
        self.assertIn('"result":"recovery-failed"', self.said.getvalue())
        self.assertEqual(len(self.folders()), 2)

    def test_losing_power_at_any_moment_of_taking_the_old_release_along_still_starts_it_and_the_next_deploy_goes_through(self):
        original = {name: getattr(release, name) for name in ('write', 'point')}
        for lost_at in range(1, 60):
            with self.subTest(lost_at=lost_at):
                self.start_over()
                program = deploy.Deployment(self.host, self.repo, self.instance, self.commits['new'], self.commits['old'])
                left = [lost_at]

                def counted(name):
                    def call(*arguments, **options):
                        left[0] -= 1
                        if left[0] == 0:
                            raise KeyboardInterrupt
                        return original[name](*arguments, **options)
                    return call

                for name in original:
                    setattr(release, name, counted(name))
                try:
                    program.adopt(self.host.serving())
                    finished = True
                except KeyboardInterrupt:
                    finished = False
                finally:
                    for name, function in original.items():
                        setattr(release, name, function)
                unit = self.host.unit_path.read_text()
                started = self.old if str(self.old) in unit else (self.root / 'opt/himawari/current').resolve()
                self.assertEqual(started, self.old)
                self.assertEqual(json.loads((self.host.config if str(self.old) in unit else started / 'config.json').read_text()), self.original)
                self.assertEqual(json.loads(self.host.config.read_text()), self.original)
                with contextlib.redirect_stdout(io.StringIO()):
                    program.adopt(self.host.serving())
                self.assertEqual(self.host.config.resolve(), self.old / 'config.json')
                if finished:
                    self.assertGreater(lost_at, 10)
                    return
        self.fail('adopting never finished')

    def test_losing_power_between_the_handover_and_the_pointer_starts_the_old_release(self):
        self.deploy()
        first = self.host.serving().folder
        self.patch(deploy, 'put_in_service', lambda *arguments: (_ for _ in ()).throw(KeyboardInterrupt))
        with self.assertRaises(KeyboardInterrupt):
            self.deploy('newer', since=None)
        self.assertEqual(self.host.serving().folder, first)
        self.assertEqual(len(self.folders()), 3)

    def test_what_does_not_need_a_deploy_is_skipped(self):
        for commit, since, force, said in (('old', 'new', False, 'running-is-newer'), ('words', 'old', False, 'no-deployable-files-changed'), ('new', 'new', False, 'already-running')):
            with self.subTest(said=said):
                self.assertEqual(self.deploy(commit, since, force), 0)
                self.assertIn('CI_DEPLOY_SKIPPED ' + said, self.said.getvalue())
                self.assertEqual(self.host.commands, [])
        self.assertEqual(self.deploy('words', 'old', force=True), 0)
        self.assertNotEqual(self.host.serving().folder, self.old)

    def test_deploying_the_running_commit_again_refreshes_the_computers_and_walks_the_browser(self):
        self.deploy()
        self.host.commands.clear()
        self.assertEqual(self.deploy('new', since=None), 0)
        self.assertEqual(self.host.commands, ['package.py unpack', 'install-computers.sh ensure', 'browser-walk.sh'])

    def test_backup_timers_a_killed_deploy_left_stopped_run_again_after_the_next_one(self):
        self.host.timers.clear()
        self.assertEqual(self.deploy(), 0, self.said.getvalue())
        self.assertEqual(self.host.timers, set(deploy.BACKUP_TIMERS))
        self.host.timers.clear()
        self.assertEqual(self.go_back(), 0, self.said.getvalue())
        self.assertEqual(self.host.timers, set(deploy.BACKUP_TIMERS))

    def test_a_failed_backup_or_package_stops_before_anything_changes(self):
        for command, status in (('package.py', 3), ('systemd-run', 6), ('host-system.py', 3)):
            with self.subTest(command=command):
                self.host.failing = {command: 1}
                self.assertEqual(self.deploy(), status)
                self.assertEqual(self.folders(), [OLD_NAME])
                self.assertEqual(self.host.timers, set(deploy.BACKUP_TIMERS))

    def test_a_door_that_does_not_answer_is_said_in_the_words_the_deploy_record_reads(self):
        self.host.answers_at = lambda address: False
        self.assertEqual(self.deploy(), 5)
        self.assertRegex(self.said.getvalue(), re.compile('^CI_DEPLOY_NOT_READY', re.M))

    def start_over(self):
        self.doCleanups()
        self.setUp()

    def walk(self, walks, beside=(), unchanged=False):
        self.host.walks, self.host.beside, self.host.unchanged = list(walks), list(beside), unchanged
        status = self.deploy()
        self.assertEqual((self.host.walks, self.host.beside), ([], []), self.said.getvalue())
        return status, self.said.getvalue()

    def test_a_site_the_release_before_does_not_open_either_is_said_and_the_deploy_counts(self):
        for unchanged in (True, False):
            with self.subTest(unchanged=unchanged):
                self.start_over()
                status, said = self.walk([3, 3], [1], unchanged)
                self.assertEqual(status, 0, said)
                self.assertIn('CI_DEPLOY_BROWSER_SITE_CHANGED', said)
                self.assertNotIn('install-computers.sh go-back', self.host.commands)
                self.assertEqual(self.host.asked_beside, [['before', '--release', str(self.old), *([] if unchanged else ['--earlier-image'])]])

    def test_a_browser_that_did_worse_than_the_one_before_fails_and_a_changed_one_goes_back(self):
        status, said = self.walk([3, 3], [0, 1])
        self.assertEqual(status, 10)
        self.assertIn('CI_DEPLOY_REFUSED BROWSER_WENT_BACK', said)
        self.assertEqual(self.host.commands.count('install-computers.sh go-back'), 1)
        self.assertEqual(self.host.asked_beside[1], ['now', '--release', str(self.host.serving().folder)])
        self.start_over()
        status, said = self.walk([3, 3], [0, 1], unchanged=True)
        self.assertEqual(status, 10)
        self.assertIn('CI_DEPLOY_REFUSED BROWSER_BROKEN', said)
        self.assertNotIn('install-computers.sh go-back', self.host.commands)

    def test_a_release_before_that_cannot_be_asked_excuses_nothing(self):
        for unchanged, code in ((True, 'BROWSER_BROKEN'), (False, 'BROWSER_WENT_BACK')):
            with self.subTest(unchanged=unchanged):
                self.start_over()
                status, said = self.walk([3, 3], [70], unchanged)
                self.assertEqual(status, 10)
                self.assertIn('CI_DEPLOY_REFUSED ' + code, said)

    def test_a_walk_that_broke_is_not_taken_for_a_site_that_did_not_pass(self):
        status, said = self.walk([71])
        self.assertEqual(status, 10)
        self.assertIn('CI_DEPLOY_REFUSED BROWSER_NOT_CHECKED', said)
        self.assertNotIn('CI_DEPLOY_BROWSER_SITES_FAILED', said)
        self.start_over()
        status, said = self.walk([3, 3], [71], unchanged=True)
        self.assertEqual(status, 10)
        self.assertIn('CI_DEPLOY_REFUSED BROWSER_BROKEN', said)
        self.assertNotIn('CI_DEPLOY_BROWSER_SITE_CHANGED', said)

    def test_a_browser_of_no_use_fails_even_when_the_one_before_is_of_no_use_either(self):
        status, said = self.walk([3, 3], [3])
        self.assertEqual(status, 10)
        self.assertIn('CI_DEPLOY_REFUSED BROWSER_BROKEN', said)
        self.assertNotIn('install-computers.sh go-back', self.host.commands)

    def test_sites_that_open_when_asked_again_need_no_comparison_or_settle_it(self):
        status, said = self.walk([3, 0])
        self.assertEqual(status, 0, said)
        self.assertEqual(self.host.asked_beside, [])
        self.start_over()
        status, said = self.walk([3, 3], [0, 0])
        self.assertEqual(status, 0, said)
        self.assertIn('CI_DEPLOY_BROWSER_SITE_RECOVERED', said)
        self.assertNotIn('install-computers.sh go-back', self.host.commands)

    def test_going_back_points_to_the_release_before_and_restores_nothing_else(self):
        self.deploy()
        new = self.host.serving().folder
        self.assertEqual(self.go_back(), 0, self.said.getvalue())
        self.assert_serves(self.old)
        self.assertEqual(release.previous(self.host.releases), new)
        for line in ('^ROLLBACK_BACKUPS_HELD ', '^ROLLBACK_BACKUP_TIMERS_RESUMED ', '^ROLLBACK_PASSED '):
            self.assertRegex(self.said.getvalue(), re.compile(line, re.M))
        self.assertEqual(self.host.timers, set(deploy.BACKUP_TIMERS))

    def test_going_back_to_a_release_that_does_not_start_returns_to_the_one_that_ran(self):
        self.deploy()
        new = self.host.serving().folder
        self.host.silent = {self.old}
        self.assertEqual(self.go_back(), 1)
        self.assert_serves(new)

    def test_there_is_nothing_to_go_back_to_before_the_first_folder_deploy(self):
        self.assertEqual(self.go_back(), 1)
        self.assertEqual(self.host.commands, [])


if __name__ == '__main__':
    unittest.main(verbosity=2)
