import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import tempfile
import threading
import http.server
import unittest

HERE = Path(__file__).resolve().parent
PACKET_PARAMETERS = json.loads((HERE / 'fixtures' / 'twelfth-parameters.json').read_text())


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


remote = load('rollback_remote', 'rollback-remote.py')
orchestrator = load('rollback_orchestrator', 'rollback.py')
packet_maker = load('make_packet', 'make-packet.py')
DEPLOYMENT = {'id': 'himawari-prod-deployment', 'ownerId': 'owner:first-production', 'agentId': 'agent:first-production', 'revision': 7, 'status': 'active', 'authorityEpoch': 1, 'fencingToken': 12, 'transferId': None}
S0_READBACK = {
    'schema.current': PACKET_PARAMETERS['CURRENT_SCHEMA'],
    'schema.minimumWriter': PACKET_PARAMETERS['CURRENT_SCHEMA'],
    'identity.deploymentId': DEPLOYMENT['id'],
    'identity.hostId': 'host:rollback-test',
    'service.unitFragmentSha256': 'b' * 64,
    'service.configurationSha256': 'c' * 64,
    'authority.authorityEpoch': DEPLOYMENT['authorityEpoch'],
    'authority.fencingToken': DEPLOYMENT['fencingToken'],
    'authority.ownerId': DEPLOYMENT['ownerId'],
    'authority.agentId': DEPLOYMENT['agentId'],
    'authority.deploymentId': DEPLOYMENT['id'],
    'authority.status': DEPLOYMENT['status'],
}


def with_s0_readback(value):
    if isinstance(value, dict):
        return {key: with_s0_readback(item) for key, item in value.items()}
    if isinstance(value, list):
        return [with_s0_readback(item) for item in value]
    if isinstance(value, str) and value.startswith('S0_DB:'):
        return S0_READBACK[value.removeprefix('S0_DB:')]
    return value


def packet_from_template(target):
    packet_maker.render(target, PACKET_PARAMETERS)
    draft = json.loads((target / 'inputs' / 'bindings.draft.json').read_text())
    (target / 'inputs' / 'bindings.json').write_text(json.dumps(with_s0_readback(draft)))
    return target


class PlanTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        cls.packet = packet_from_template(Path(directory.name) / 'packet')

    def setUp(self):
        self.plan = orchestrator.rollback_plan(self.packet)

    def test_plan_names_what_the_packet_replaces(self):
        binding = json.loads((self.packet / 'inputs' / 'bindings.json').read_text())
        for key, value in {'oldPrefix': binding['paths']['oldPrefix'], 'evidenceRoot': binding['paths']['evidenceRoot'], 'config': binding['paths']['config'], 'database': binding['paths']['database'], 'unit': binding['service']['unit'], 'unitPath': binding['service']['unitFragmentPath'], 'oldUnitSha256': binding['service']['oldUnitSha256'], 'oldConfigSha256': binding['service']['oldConfigSha256']}.items():
            self.assertEqual(self.plan[key], value, key)

    def test_every_value_the_remote_side_reads_is_in_the_plan(self):
        source = (HERE / 'rollback-remote.py').read_text()
        read = set(re.findall(r"plan(?:\['|\.get\(')([A-Za-z0-9]+)'", source))
        self.assertEqual(read - {'pausedBackupTimers'}, set(self.plan) - {'address', 'oldPrefix'})


class RouteTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        (self.root / 'config.json').write_bytes(b'old-config')
        os.chmod(self.root / 'config.json', 0o600)
        (self.root / 'unit').write_bytes(b'old-unit')
        os.chmod(self.root / 'unit', 0o644)
        (self.root / 'evidence').mkdir()
        self.plan = {'unit': 'himawari.service', 'config': str(self.root / 'config.json'), 'unitPath': str(self.root / 'unit'), 'evidenceRoot': str(self.root / 'evidence'), 'oldConfigSha256': hashlib.sha256(b'old-config').hexdigest(), 'oldUnitSha256': hashlib.sha256(b'old-unit').hexdigest()}
        self.calls = []
        self.saved = remote.service, remote.stop_service, remote.subprocess.run
        remote.service = lambda unit: {'ActiveState': 'active', 'SubState': 'running'}
        remote.stop_service = lambda unit: {'ActiveState': 'inactive', 'SubState': 'dead'}
        remote.subprocess.run = lambda command, **_: self.calls.append(command[1:])

    def tearDown(self):
        remote.service, remote.stop_service, remote.subprocess.run = self.saved
        self.directory.cleanup()

    def preserve(self, unit=b'old-unit'):
        (self.root / 'evidence' / 'original-config.json').write_bytes(b'old-config')
        (self.root / 'evidence' / 'original-unit.service').write_bytes(unit)

    def test_a_handover_that_put_everything_back_itself_only_needs_the_old_release_started(self):
        for evidence_root in (self.plan['evidenceRoot'], str(self.root / 'absent')):
            self.assertEqual(remote.prepare({**self.plan, 'evidenceRoot': evidence_root})['route'], 'start-only')
        self.assertEqual(self.calls, [])

    def test_I120_a_release_that_took_over_is_rolled_back_by_putting_back_the_old_unit_and_config_without_a_restore(self):
        self.preserve()
        for changed in (('config.json',), ('unit',), ('config.json', 'unit')):
            with self.subTest(changed=changed):
                self.calls.clear()
                for name in changed:
                    (self.root / name).write_bytes(b'new')
                self.assertEqual(remote.prepare(self.plan)['route'], 'originals-put-back')
                self.assertEqual(((self.root / 'unit').read_bytes(), (self.root / 'config.json').read_bytes()), (b'old-unit', b'old-config'))
                self.assertEqual(self.calls, [['daemon-reload']])
                self.assertEqual((stat.S_IMODE((self.root / 'config.json').stat().st_mode), stat.S_IMODE((self.root / 'unit').stat().st_mode)), (0o600, 0o644))

    def test_changed_preserved_originals_are_refused_before_anything_is_written(self):
        self.preserve(unit=b'other-unit')
        (self.root / 'unit').write_bytes(b'new-unit')
        with self.assertRaisesRegex(RuntimeError, 'ROLLBACK_ORIGINALS_CHANGED'):
            remote.prepare(self.plan)
        self.assertEqual(((self.root / 'unit').read_bytes(), self.calls), (b'new-unit', []))

    def test_the_handover_step_writes_the_originals_the_rollback_reads(self):
        handover = (HERE / 'packet-template' / 'systemd' / 'S7-handover.py').read_text()
        source = (HERE / 'rollback-remote.py').read_text()
        for name in ('original-config.json', 'original-unit.service'):
            self.assertIn("retain('" + name + "'", handover)
            self.assertIn("evidence / '" + name + "'", source)


class FallbackTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        unit = Path(self.directory.name) / 'unit'
        unit.write_bytes(b'old-unit')
        self.unit = unit
        self.plan = {'unit': 'himawari.service', 'unitPath': str(unit), 'oldUnitSha256': hashlib.sha256(b'old-unit').hexdigest(), 'oldPrefix': '/opt/himawari/releases/old'}
        self.calls = []
        self.saved = remote.service, remote.subprocess.run
        remote.subprocess.run = lambda command, **_: self.calls.append(command[1:])

    def tearDown(self):
        remote.service, remote.subprocess.run = self.saved
        self.directory.cleanup()

    def started(self, plan):
        self.calls.append(['start'])
        return {'serviceAfter': {'SubState': 'running'}}

    def test_I261128_a_stopped_old_release_is_started_after_a_failed_rollback(self):
        remote.service = lambda unit: {'ActiveState': 'failed', 'SubState': 'failed', 'MainPID': '0'}
        result = remote.fallback(self.plan, self.started)
        self.assertEqual((result['started'], self.calls), (True, [['reset-failed', 'himawari.service'], ['start']]))

    def test_a_running_service_is_left_alone(self):
        remote.service = lambda unit: {'ActiveState': 'active', 'SubState': 'running', 'MainPID': '42'}
        self.assertEqual((remote.fallback(self.plan, self.started)['started'], self.calls), (False, []))

    def test_a_unit_that_is_not_the_old_release_is_not_started(self):
        self.unit.write_bytes(b'new-unit')
        remote.service = lambda unit: {'ActiveState': 'inactive', 'SubState': 'dead', 'MainPID': '0'}
        with self.assertRaisesRegex(RuntimeError, 'ROLLBACK_FALLBACK_UNIT_NOT_OLD'):
            remote.fallback(self.plan, self.started)
        self.assertEqual(self.calls, [])

    def test_I261128_every_rollback_failure_ends_with_the_fallback_and_still_reports_failure(self):
        source = (HERE / 'rollback.py').read_text()
        self.assertIn("    try:\n        route = recover(plan, paused)\n    except SystemExit as stopped:\n        keep_old_release_running(plan, stopped)\n    finally:\n        resume_backups(plan, paused)", source)
        asked = []
        with self.assertRaises(SystemExit) as raised:
            orchestrator.keep_old_release_running(self.plan, SystemExit('ROLLBACK_STOPPED REMOTE_PREPARE_FAILED'), lambda plan, mode: asked.append(mode) or {'started': True})
        self.assertEqual(asked, ['fallback'])
        self.assertIn('REMOTE_PREPARE_FAILED', str(raised.exception.code))
        self.assertIn('the old release is running', str(raised.exception.code))

    def test_a_failed_fallback_reports_both_failures(self):
        def refuse(plan, mode):
            raise SystemExit('ROLLBACK_STOPPED REMOTE_FALLBACK_FAILED')
        with self.assertRaises(SystemExit) as raised:
            orchestrator.keep_old_release_running(self.plan, SystemExit('ROLLBACK_STOPPED REMOTE_PREPARE_FAILED'), refuse)
        self.assertEqual(str(raised.exception.code), 'ROLLBACK_STOPPED REMOTE_PREPARE_FAILED and ROLLBACK_STOPPED REMOTE_FALLBACK_FAILED')


class BackupHoldTest(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.states = {}
        self.saved = remote.service, remote.subprocess.run
        remote.service = self.state
        remote.subprocess.run = lambda command, **_: self.calls.append(command[1:])

    def tearDown(self):
        remote.service, remote.subprocess.run = self.saved

    def state(self, unit):
        states = self.states.get(unit, ['inactive'])
        return {'ActiveState': states.pop(0) if len(states) > 1 else states[0]}

    def test_I261213_2367_the_hourly_backup_and_drill_timers_are_stopped_and_a_running_backup_is_waited_out(self):
        self.states = {'himawari-backup.timer': ['active'], 'himawari-backup-drill.timer': ['active'], 'himawari-backup.service': ['activating', 'activating', 'inactive']}
        clock = iter(range(100))
        result = remote.pause_backups({}, wait_seconds=60, now=lambda: next(clock), sleep=lambda seconds: None, clock=lambda: 1797395523.19)
        self.assertEqual(result, {'pausedBackupTimers': ['himawari-backup.timer', 'himawari-backup-drill.timer'], 'pausedAt': 1797395523.19})
        self.assertEqual(self.calls, [['stop', 'himawari-backup.timer', 'himawari-backup-drill.timer']])

    def test_timers_already_stopped_by_the_deploy_are_left_for_the_deploy_to_start(self):
        result = remote.pause_backups({}, wait_seconds=60, now=lambda: 0, sleep=lambda seconds: None, clock=lambda: 1797395523.19)
        self.assertEqual((result, self.calls), ({'pausedBackupTimers': [], 'pausedAt': 1797395523.19}, []))

    def test_a_backup_that_never_finishes_stops_the_rollback_before_it_touches_anything_and_the_timers_come_back(self):
        self.states = {'himawari-backup.timer': ['active'], 'himawari-backup-drill.service': ['activating']}
        clock = iter(range(0, 1000, 30))
        with self.assertRaisesRegex(RuntimeError, 'ROLLBACK_BACKUP_STILL_RUNNING'):
            remote.pause_backups({}, wait_seconds=60, now=lambda: next(clock), sleep=lambda seconds: None)
        self.assertEqual(self.calls, [['stop', 'himawari-backup.timer'], ['start', 'himawari-backup.timer']])

    def test_only_the_timers_this_rollback_stopped_are_started_again(self):
        result = remote.resume_backups({'pausedBackupTimers': ['himawari-backup.timer', 'himawari-prod.service']}, clock=lambda: 1797395551.0)
        self.assertEqual((result, self.calls), ({'resumedBackupTimers': ['himawari-backup.timer'], 'resumedAt': 1797395551.0}, [['start', 'himawari-backup.timer']]))

    def test_the_reported_resume_time_is_read_before_the_timers_start_so_a_backup_they_fire_falls_after_it(self):
        remote.resume_backups({'pausedBackupTimers': ['himawari-backup.timer']}, clock=lambda: self.calls.append(['clock']) or 1797395551.0)
        self.assertEqual(self.calls, [['clock'], ['start', 'himawari-backup.timer']])

    def test_I261213_2367_backups_are_held_before_the_rollback_stops_the_service(self):
        asked = []
        answers = {'pause-backups': {'pausedBackupTimers': ['himawari-backup.timer']}, 'prepare': {'route': 'start-only'}, 'start': {}}
        paused = []
        route = orchestrator.recover({}, paused, lambda plan, mode: asked.append(mode) or answers[mode])
        self.assertEqual((route, asked, paused), ('start-only', ['pause-backups', 'prepare', 'start'], ['himawari-backup.timer']))

    def test_timers_that_cannot_be_started_again_do_not_hide_how_the_rollback_ended(self):
        asked = []

        def refuse(plan, mode):
            asked.append((mode, plan['pausedBackupTimers']))
            raise SystemExit('ROLLBACK_STOPPED REMOTE_RESUME_BACKUPS_FAILED')

        orchestrator.resume_backups({}, ['himawari-backup.timer'], refuse)
        orchestrator.resume_backups({}, [], refuse)
        self.assertEqual(asked, [('resume-backups', ['himawari-backup.timer'])])


class LeaseWaitTest(unittest.TestCase):
    NOW = 1795930233.0

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.database = Path(self.directory.name) / 'product.sqlite'
        self.slept = []

    def tearDown(self):
        self.directory.cleanup()

    def leases(self, *rows, keep_wal=False):
        connection = sqlite3.connect(self.database)
        connection.execute('PRAGMA journal_mode=WAL')
        connection.execute('CREATE TABLE authority_leases(id TEXT PRIMARY KEY, expires_at TEXT, released_at TEXT)')
        connection.executemany('INSERT INTO authority_leases VALUES(?,?,?)', rows)
        connection.commit()
        if keep_wal:
            self.held = connection
            return
        connection.close()
        self.assertFalse(os.path.lexists(str(self.database) + '-wal'))

    def wait(self):
        return remote.wait_out_unreleased_lease(self.database, now=lambda: self.NOW, sleep=self.slept.append)

    def test_I120_a_lease_the_killed_service_left_is_waited_out_before_the_old_release_starts(self):
        self.assertEqual(remote.datetime.datetime.fromtimestamp(self.NOW, remote.datetime.timezone.utc).isoformat(), '2026-11-29T05:30:33+00:00')
        self.leases(('released', '2026-11-29T09:00:00.000Z', '2026-11-29T05:00:00.000Z'), ('killed', '2026-11-29T05:30:54.500Z', None))
        self.assertEqual(self.wait(), {'unreleasedExpiresAt': '2026-11-29T05:30:54.500Z', 'waitedSeconds': 22.5})
        self.assertEqual(self.slept, [22.5])

    def test_I120_the_lease_is_read_through_the_log_a_killed_service_left_behind(self):
        self.leases(('killed', '2026-11-29T05:30:54.500Z', None), keep_wal=True)
        self.assertTrue(os.path.lexists(str(self.database) + '-wal'))
        before = sorted(os.listdir(self.directory.name))
        self.assertEqual(self.wait()['waitedSeconds'], 22.5)
        self.assertEqual(sorted(os.listdir(self.directory.name)), before)
        self.held.close()

    def test_a_lapsed_or_released_lease_or_a_database_without_leases_costs_no_wait(self):
        self.leases(('released', '2026-11-29T09:00:00.000Z', '2026-11-29T05:00:00.000Z'), ('lapsed', '2026-11-29T05:30:05.000Z', None))
        self.assertEqual(self.wait(), {'unreleasedExpiresAt': '2026-11-29T05:30:05.000Z', 'waitedSeconds': 0})
        self.assertEqual(remote.wait_out_unreleased_lease(Path(self.directory.name) / 'missing.sqlite', sleep=self.slept.append), {'unreleasedExpiresAt': None, 'waitedSeconds': 0})
        self.assertEqual(self.slept, [])
        self.assertEqual(sorted(os.listdir(self.directory.name)), ['product.sqlite'])

    def test_a_lease_far_in_the_future_never_holds_the_restart_longer_than_the_limit(self):
        self.leases(('far', '2026-11-29T09:00:00.000Z', None))
        self.assertEqual(self.wait()['waitedSeconds'], 60)
        self.assertEqual(self.slept, [60])

    def test_I120_the_start_waits_for_the_lease_before_it_starts_the_unit(self):
        source = (HERE / 'rollback-remote.py').read_text()
        body = source[source.index('def start(plan'):source.index('def fallback(')]
        self.assertLess(body.index("wait_out_unreleased_lease(plan['database'])"), body.index("'/usr/bin/systemctl', 'start'"))
        self.assertIn("'database': binding['paths']['database']", (HERE / 'rollback.py').read_text())


class HomepageTest(unittest.TestCase):
    def serve(self, statuses):
        replies = list(statuses)

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(replies.pop(0) if len(replies) > 1 else replies[0])
                self.end_headers()

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return 'http://127.0.0.1:' + str(server.server_address[1]) + '/'

    def target(self, url, host=None):
        return {'url': url, 'host': host or url.split('/')[2]}

    def test_homepage_address_comes_from_the_restored_config(self):
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'config.json'
            config.write_text(json.dumps({'publicOrigin': 'https://himawari.siyi.win', 'http': {'listenHost': '127.0.0.1', 'listenPort': 8400}}))
            self.assertEqual(remote.homepage_target(config), {'url': 'http://127.0.0.1:8400/health/ready', 'host': 'himawari.siyi.win'})

    def test_homepage_is_asked_for_under_the_public_host_the_service_accepts(self):
        seen = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                seen.append(self.headers['Host'])
                self.send_response(200 if self.headers['Host'] == 'himawari.siyi.win' else 403)
                self.end_headers()

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'config.json'
            config.write_text(json.dumps({'publicOrigin': 'https://himawari.siyi.win', 'http': {'listenHost': '127.0.0.1', 'listenPort': server.server_address[1]}}))
            self.assertEqual(remote.wait_for_homepage(remote.homepage_target(config), timeout_seconds=1, interval_seconds=0.05), 200)
        self.assertEqual(seen, ['himawari.siyi.win'])

    def test_rollback_waits_until_the_homepage_answers_200(self):
        url = self.serve([503, 503, 200])
        self.assertEqual(remote.wait_for_homepage(self.target(url), timeout_seconds=10, interval_seconds=0.05), 200)

    def test_rollback_fails_when_the_homepage_never_answers_200(self):
        url = self.serve([503])
        with self.assertRaisesRegex(RuntimeError, 'ROLLBACK_HOMEPAGE_NOT_READY:503'):
            remote.wait_for_homepage(self.target(url), timeout_seconds=0.3, interval_seconds=0.05)

    def test_rollback_fails_when_nothing_listens(self):
        with self.assertRaisesRegex(RuntimeError, 'ROLLBACK_HOMEPAGE_NOT_READY:None'):
            remote.wait_for_homepage(self.target('http://127.0.0.1:9/'), timeout_seconds=0.2, interval_seconds=0.05)


class DoorTest(unittest.TestCase):
    PLAN_DOOR = {'unit': 'himawari-door.service', 'socketUnit': 'himawari-door.socket', 'listen': '127.0.0.1:8400'}

    def plan(self, directory, http_section):
        config = Path(directory) / 'config.json'
        config.write_text(json.dumps({'publicOrigin': 'https://himawari.siyi.win', 'http': http_section}))
        return {'config': str(config), 'door': self.PLAN_DOOR}

    def calls(self, active='inactive'):
        seen = []
        original_run, original_service = remote.subprocess.run, remote.service
        remote.subprocess.run = lambda arguments, **_: seen.append(arguments)
        remote.service = lambda unit: {'ActiveState': active}
        self.addCleanup(setattr, remote.subprocess, 'run', original_run)
        self.addCleanup(setattr, remote, 'service', original_service)
        return seen

    def test_the_plan_names_the_door_from_the_instance_file(self):
        instance = json.loads((HERE / 'instances' / 'andy-production.json').read_text())
        self.assertEqual(orchestrator.door_settings(), {'unit': instance['door']['unit'], 'socketUnit': instance['door']['socketUnit'], 'listen': instance['door']['listen']})

    def test_restoring_a_release_that_listens_on_the_doors_port_closes_the_door_first(self):
        seen = self.calls('active')
        with tempfile.TemporaryDirectory() as directory:
            plan = self.plan(directory, {'listenHost': '127.0.0.1', 'listenPort': 8400})
            self.assertIn('closed', remote.make_way_for_the_release(plan))
            self.assertIsNone(remote.open_door_for_the_release(plan))
        self.assertEqual([['/usr/bin/systemctl', 'stop', 'himawari-door.service', 'himawari-door.socket']], seen)

    def test_restoring_a_release_that_listens_on_the_socket_keeps_the_door_and_opens_it_if_closed(self):
        seen = self.calls('inactive')
        with tempfile.TemporaryDirectory() as directory:
            plan = self.plan(directory, {'listenSocketPath': '/run/himawari/active.sock'})
            self.assertIsNone(remote.make_way_for_the_release(plan))
            self.assertEqual('opened', remote.open_door_for_the_release(plan))
        self.assertEqual([['/usr/bin/systemctl', 'start', 'himawari-door.socket', 'himawari-door.service']], seen)

    def test_the_homepage_of_a_release_on_the_socket_is_read_through_the_socket(self):
        import socketserver

        class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
            daemon_threads = True

        class Handler(http.server.BaseHTTPRequestHandler):
            def address_string(self):
                return 'unix'

            def do_GET(self):
                self.send_response(200 if self.headers['Host'] == 'himawari.siyi.win' and self.path == '/health/ready' else 403)
                self.end_headers()

            def log_message(self, *args):
                pass

        with tempfile.TemporaryDirectory() as directory:
            path = directory + '/active.sock'
            server = Server(path, Handler)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)
            plan = self.plan(directory, {'listenSocketPath': path})
            target = remote.homepage_target(plan['config'])
            self.assertEqual({'socket': path, 'path': '/health/ready', 'host': 'himawari.siyi.win'}, target)
            self.assertEqual(200, remote.wait_for_homepage(target, timeout_seconds=2, interval_seconds=0.05))


if __name__ == '__main__':
    unittest.main()
