import argparse
import threading
import ast
import copy
import hashlib
import importlib.util
import json
import os
import pwd
import re
from pathlib import Path
import shlex
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
import types

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
FIXTURES = HERE / 'fixtures'
TWELFTH = json.loads((FIXTURES / 'twelfth-parameters.json').read_text())
TWELFTH_FROZEN = json.loads((FIXTURES / 'twelfth-frozen-sha256.json').read_text())
TWELFTH_COMMIT = TWELFTH['COMMIT']
MEMORY_PAGE_COMMIT = '4ca2d24c4af3dba5868a1d18ea882b371462845b'
REMOVED_FILES = {'acceptance/S6-limited-host-acceptance.sh', 'acceptance/cloud/adaptation-manifest.json', 'acceptance/cloud/adapters/digest-installed-runtime.mjs', 'acceptance/cloud/adapters/failure-scene.py', 'acceptance/cloud/adapters/inspect-bwrap.mjs', 'acceptance/cloud/adapters/probe-authorized-network.mjs', 'acceptance/cloud/adapters/probe-foreground.mjs', 'acceptance/cloud/adapters/probe-linux-worker-loss.mjs', 'acceptance/cloud/adapters/probe-network-boundary.mjs', 'acceptance/cloud/adapters/probe-public-search.mjs', 'acceptance/cloud/adapters/proc-sampler.py', 'acceptance/cloud/adapters/scratch-root-check.mjs', 'acceptance/cloud/adapters/scratch-root.mjs', 'acceptance/cloud/basis-04-inventory.json', 'acceptance/cloud/basis-04/adaptation-manifest.json', 'acceptance/cloud/basis-04/candidate-inputs.json', 'acceptance/cloud/basis-04/check-entry-paths-06.py', 'acceptance/cloud/basis-04/commands-03.json', 'acceptance/cloud/basis-04/digest-installed-runtime.mjs', 'acceptance/cloud/basis-04/probe-authorized-network.mjs', 'acceptance/cloud/basis-04/probe-foreground.mjs', 'acceptance/cloud/basis-04/probe-linux-worker-loss.mjs', 'acceptance/cloud/basis-04/probe-network-boundary.mjs', 'acceptance/cloud/basis-04/proc-sampler.py', 'acceptance/cloud/basis-04/question-12-inputs.json', 'acceptance/cloud/basis-04/run-network-preparation.py', 'acceptance/cloud/basis-04/run-stage-03.py', 'acceptance/cloud/basis-04/scratch-root-check.mjs', 'acceptance/cloud/basis-04/scratch-root.mjs', 'acceptance/cloud/candidate-inputs.json', 'acceptance/cloud/carry-forward-audit.json', 'acceptance/cloud/check-entry-paths-06.py', 'acceptance/cloud/cloud-inputs.draft.json', 'acceptance/cloud/commands-03.json', 'acceptance/cloud/composition-scratch.patch', 'acceptance/cloud/composition-source-contract.json', 'acceptance/cloud/download-question-12.py', 'acceptance/cloud/finalize-cloud-inputs.py', 'acceptance/cloud/prepare-composition-source.py', 'acceptance/cloud/prepare-runtime-tools.py', 'acceptance/cloud/probe-source/packages/runtime-pi/scripts/probe-foreground.mjs', 'acceptance/cloud/probe-source/packages/runtime-sandbox/scripts/probe-authorized-network.mjs', 'acceptance/cloud/probe-source/packages/runtime-sandbox/scripts/probe-linux-worker-loss.mjs', 'acceptance/cloud/probe-source/packages/runtime-sandbox/scripts/probe-network-boundary.mjs', 'acceptance/cloud/probe-source/packages/runtime-sandbox/scripts/probe-public-search.mjs', 'acceptance/cloud/probe-source/packages/runtime-sandbox/scripts/qualify-production.mjs', 'acceptance/cloud/probe-source/scripts/operations/workspace-lifecycle-audit.mjs', 'acceptance/cloud/probe-source/test/qualification/sandbox-install-restart-controller.py', 'acceptance/cloud/probe-source/test/qualification/sandbox-install-restart-http.mjs', 'acceptance/cloud/probe-source/test/qualification/sandbox-install-restart-model.mjs', 'acceptance/cloud/probe-source/test/qualification/sandbox-install-restart-probe.mjs', 'acceptance/cloud/question-12-inputs.json', 'acceptance/cloud/r2l6-source-manifest.json', 'acceptance/cloud/run-cloud-acceptance.sh', 'acceptance/cloud/run-network-preparation.py', 'acceptance/cloud/run-question12-downloads.sh', 'acceptance/cloud/run-stage-03.py', 'acceptance/cloud/verify-failure-scene-fixtures.py', 'acceptance/helpers/check-p5-scratch-cleanup.py', 'acceptance/helpers/run-hermes-rehearsal.py', 'acceptance/helpers/test-composition-source-copy.py', 'acceptance/helpers/test-resource-retention.py', 'acceptance/helpers/validate-r2l6-installed.mjs', 'install/S9-clean-transport.md', 'install/S9-clean-transport.py', 'install/verify-s9-clean-transport-fixtures.py', 'measurement/OWNED-SHA256SUMS', 'measurement/P11-single-read.md', 'measurement/S6-service-read.py', 'measurement/probe/bootstrap.mjs', 'measurement/probe/observe.mjs', 'measurement/probe/read-driver.mjs', 'measurement/probe/run-service-probe.py', 's0-db/verify-catalog-runtime-switch.mjs', 'signing/catalog-binding-report.md', 'signing/cloud-capability-manifest.mjs', 'signing/cloud-protected-prepare.mjs', 'signing/cloud-seal.mjs', 'signing/cloud-system-tool-bindings.mjs', 'signing/collect-system-tools.mjs', 'signing/finalize-binding-inputs.py', 'signing/prepare-twelfth-snapshot.sh', 'signing/publish-runtime-protection.mjs', 'signing/publish-signing-materials.py', 'signing/sign-twelfth.sh', 'signing/validate-r2l6-installed.mjs', 'signing/verify-capability-manifest.mjs', 'signing/verify-finalize-capability-check.py'}
ADDED_FILES = {'acceptance/S6-computer-check.mjs', 'install/source-cache.mjs', 'install/verify-source-cache-fixtures.mjs', 'maintenance/copy-check.mjs', 'maintenance/verify-migrate-fixtures.mjs', 'systemd/verify-startup-readiness-fixtures.mjs', 'systemd/S7-handover.py'}
RENAMED_FILES = {'systemd/fixtures/verify-doctor-fixtures.mjs': 'systemd/fixtures/verify-doctor.test.mjs', 'inputs/workspace-grant-binding.py': 'signing/workspace-grant-binding.py'}
INTENDED_CHANGES = {
    'acceptance/OWNED-SHA256SUMS',
    'acceptance/helpers/collect-installer-dependencies.mjs',
    'inputs/bindings.draft.json',
    'inputs/check-packet-consistency.py',
    'inputs/finalize-bindings.py',
    'inputs/verify-finalize-bindings.py',
    'inputs/verify-packet-consistency.py',
    'install/P0-readonly-preflight.md',
    'install/P12-rollback.md',
    'install/P5-new-prefix.md',
    'install/S1-publish-and-install.py',
    'install/collect-installer-dependencies.mjs',
    'install/twelfth-artifact-install.mjs',
    'maintenance/OWNED-SHA256SUMS',
    'maintenance/P-readback-design.md',
    'maintenance/S9-control-files.py',
    'maintenance/S9-rollback.md',
    'maintenance/maintenance-common.mjs',
    'maintenance/production-shape-config-template.json',
    'maintenance/raw-copy-recovery.mjs',
    'maintenance/run-maintenance.mjs',
    'maintenance/run-user-control-rollback.sh',
    'maintenance/run-user-maintenance.sh',
    'maintenance/verify-fixtures.mjs',
    'maintenance/verify-raw-copy-fixtures.mjs',
    'maintenance/verify-s9-control-fixtures.py',
    'maintenance/verify-sidecar-tidy-fixtures.mjs',
    's0-db/read-s0-db.mjs',
    'signing/workspace-grant-binding.py',
    'steps/README.md',
    'steps/packet-common.py',
    'steps/run-local-step.py',
    'steps/run-step.py',
    'steps/run-user-step.sh',
    'steps/transport-packet.py',
    'steps/verify-steps.py',
    'systemd/OWNED-SHA256SUMS',
    'systemd/P9-switch-start-readback.md',
    'systemd/S2-stop-and-inspect.py',
    'systemd/S7-startup-readback.mjs',
    'systemd/S7-switch-start-readback.py',
    'systemd/himawari-prod.service.draft',
    'systemd/pair-supervisor.mjs',
    'systemd/run-user-s7.sh',
    'systemd/verify-switch-config-fixtures.py',
}
INSTANCE = json.loads((HERE / 'instances' / 'andy-production.json').read_text())


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


packet_maker = load('make_packet', 'make-packet.py')
checks_runner = load('run_packet_checks', 'run-packet-checks.py')


def production_facts(running='eleventh', date='2026-10-26', public_fetch=102400, context_window=1000000, max_tokens=32768, **changes):
    compact = date.replace('-', '')
    prefix = '/opt/himawari/releases/' + date + '-' + running
    facts = {
        'hostname': 'vmi3618928',
        'machine': 'x86_64',
        'serviceUid': 999,
        'serviceGid': 988,
        'nodeSha256': 'e6ec2c188d83d813f81f2de8aea084d74dce603ac1abedd0a30ad941b10087b2',
        'active': 'active',
        'execStart': ['ExecStart=/opt/himawari/node/bin/node --no-global-search-paths /opt/himawari/operations/' + running + '-' + compact + '/pair-supervisor.mjs --prefix ' + prefix + ' --config /etc/himawari/config.json --worker-token-file /var/lib/himawari/state/secrets/worker-token.json'],
        'staticRoot': prefix + '/share/control-center',
        'modelCount': 1,
        'model': {'contextWindow': context_window, 'maxTokens': max_tokens},
        'publicFetchMaximumBytes': public_fetch,
        'budgetsPresent': False,
        'configSha256': 'c' * 64,
        'unitSha256': 'd' * 64,
        'newPathsExist': [],
    }
    facts.update(changes)
    return facts


def static_root_configuration(packet):
    source = (packet / 'systemd' / 'S7-switch-start-readback.py').read_text()
    function = next(node for node in ast.parse(source).body if isinstance(node, ast.FunctionDef) and node.name == 'static_root_configuration')
    namespace = {'copy': copy, 'json': json}
    exec(compile(ast.Module(body=[function], type_ignores=[]), 'S7-switch-start-readback.py', 'exec'), namespace)
    return namespace['static_root_configuration']


def startup_phases(packet):
    startup_phases.ready = None
    source = (packet / 'systemd' / 'S7-switch-start-readback.py').read_text()
    tree = ast.parse(source)
    nodes = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in ('startup_phases', 'both_services_ready', 'journal_message') or isinstance(node, ast.Assign) and [target.id for target in node.targets if isinstance(target, ast.Name)] == ['startup_phase_baseline_ms']]
    namespace = {'json': json}
    exec(compile(ast.Module(body=nodes, type_ignores=[]), 'S7-switch-start-readback.py', 'exec'), namespace)
    startup_phases.ready = namespace['both_services_ready']
    return namespace['startup_phases'], namespace['startup_phase_baseline_ms']


def startup_journal(invocation, offsets):
    start = 1_793_200_000_000_000
    rows = [{'_SYSTEMD_INVOCATION_ID': invocation, '__REALTIME_TIMESTAMP': str(start + offset * 1000), 'MESSAGE': json.dumps(message)} for offset, message in offsets]
    rows.append({'_SYSTEMD_INVOCATION_ID': 'other', '__REALTIME_TIMESTAMP': str(start), 'MESSAGE': json.dumps({'event': 'pair.child_spawned'})})
    rows.append({'_SYSTEMD_INVOCATION_ID': invocation, '__REALTIME_TIMESTAMP': str(start + 1000), 'MESSAGE': 'plain text line'})
    return ''.join(json.dumps(row) + '\n' for row in rows).encode()


def production_config(old_prefix, public_fetch, context_window=1000000, max_tokens=32768):
    return {
        'http': {'host': '127.0.0.1', 'port': 8400, 'staticRoot': old_prefix + '/share/control-center'},
        'runPolicy': {'publicFetch': {'maximumBytes': public_fetch}},
        'modelDescriptors': [{'ref': 'deepseek-primary', 'role': 'primary', 'contextWindow': context_window, 'maxTokens': max_tokens}],
    }


class RenderedPacket(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)

    def tearDown(self):
        self.directory.cleanup()

    def render(self, **changes):
        packet = self.root / ('packet-' + str(len(list(self.root.iterdir()))))
        packet_maker.render(packet, {**TWELFTH, **changes})
        return packet


class HandoverScriptTest(RenderedPacket):
    TAG = '[ADR 0351]'

    def handover(self):
        path = self.render() / 'systemd' / 'S7-handover.py'
        source = path.read_text()
        compile(source, str(path), 'exec')
        names = {'fail', 'generation_view', 'standing_by', 'warmed_up', 'serving'}
        constants = {'STANDBY_STEPS', 'WARM_STEPS', 'FAILURE_TERMS', 'NON_FATAL_EVENTS'}
        nodes = [node for node in ast.parse(source).body if isinstance(node, ast.FunctionDef) and node.name in names or isinstance(node, ast.Assign) and {target.id for target in node.targets if isinstance(target, ast.Name)} & constants]
        namespace = {'json': json}
        exec(compile(ast.Module(body=nodes, type_ignores=[]), str(path), 'exec'), namespace)
        return namespace

    def journal(self, *events):
        entries = []
        for at, pid, message in events:
            entries.append(({'__REALTIME_TIMESTAMP': str(at * 1000000), '_PID': str(pid)}, message))
        return entries

    def supervisor(self, event, **fields):
        return {'component': 'pair-supervisor', 'event': event, **fields}

    def standby_journal(self, *extra):
        return self.journal(
            (1, 100, self.supervisor('pair.handover_received', requestId='r1', action='start-next')),
            (1, 100, self.supervisor('pair.child_spawned', name='worker', generation='new', pid=201)),
            (1, 100, self.supervisor('pair.child_spawned', name='agent', generation='new', pid=202)),
            (1, 100, self.supervisor('pair.next_started', requestId='r1', generation='new', current='old')),
            (2, 202, {'component': 'agent-service', 'event': 'startup.step', 'step': 'standby'}),
            (2, 102, {'component': 'agent-service', 'event': 'sqlite.authority_renew'}),
            (3, 202, {'component': 'agent-service', 'event': 'startup.step', 'step': 'sandbox-host-prepared'}),
            *extra,
        )

    def test_it_waits_until_both_new_processes_have_warmed_up_while_the_old_release_serves(self):
        handover = self.handover()
        view = handover['generation_view'](self.standby_journal(), 'r1')
        self.assertEqual(view['pids'], {'worker': 201, 'agent': 202})
        self.assertFalse(handover['standing_by'](view))
        warmed = handover['generation_view'](self.standby_journal((4, 201, {'component': 'execution-worker', 'event': 'startup.step', 'step': 'qualified'})), 'r1')
        self.assertTrue(handover['standing_by'](warmed))
        self.assertEqual(warmed['failures'], [])

    def standby_wait(self, *model_events):
        handover = self.handover()
        path = self.render() / 'systemd' / 'S7-handover.py'
        tree = ast.parse(path.read_text())
        awaited = next(node for node in ast.walk(tree) if isinstance(node, ast.Call) and getattr(node.func, 'id', None) == 'wait_for' and getattr(node.args[-1], 'value', None) == 'STANDBY')
        nodes = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in {'granted_leaving_seconds', 'wait_for'}]
        every = self.standby_journal(
            (4, 201, {'component': 'execution-worker', 'event': 'startup.step', 'step': 'qualified'}),
            *model_events,
        )

        class Clock:
            now = 0.0

            def monotonic(self):
                return self.now

            def sleep(self, seconds):
                self.now += seconds

        clock = Clock()
        namespace = {**handover, 'time': clock, 'ready_budget_seconds': 90, 'started': 0, 'next_request': 'r1',
                     'journal_since': lambda started: [entry for entry in every if int(entry[0]['__REALTIME_TIMESTAMP']) <= clock.now * 1e6]}
        exec(compile(ast.Module(body=nodes, type_ignores=[]), str(path), 'exec'), namespace)
        return eval(compile(ast.Expression(body=awaited), str(path), 'eval'), namespace), clock.now

    def test_the_old_release_is_not_told_to_leave_before_the_new_one_has_computed_a_vector(self):
        view, waited_until = self.standby_wait((11, 202, {'component': 'agent-service', 'event': 'startup.step', 'step': 'memory-embedding-warm'}))
        self.assertGreaterEqual(waited_until, 11)
        self.assertIn('memory-embedding-warm', view['steps']['agent'])

    def test_a_new_release_whose_embedding_model_fails_or_never_loads_does_not_replace_the_old_one(self):
        with self.assertRaisesRegex(RuntimeError, 'STANDBY_FAILED:.*memory.embedding_warm_up_failed'):
            self.standby_wait((11, 202, {'component': 'agent-service', 'event': 'memory.embedding_warm_up_failed', 'code': 'EMBEDDING_ARTIFACT_DIGEST_MISMATCH'}))
        with self.assertRaisesRegex(RuntimeError, 'STANDBY_DEADLINE_EXCEEDED'):
            self.standby_wait()

    def test_a_new_agent_that_opened_the_database_before_the_old_one_left_stops_the_handover(self):
        handover = self.handover()
        view = handover['generation_view'](self.standby_journal((4, 202, {'component': 'agent-service', 'event': 'startup.step', 'step': 'state-opened'})), 'r1')
        with self.assertRaisesRegex(RuntimeError, 'NEW_RELEASE_TOOK_OVER_BEFORE_THE_OLD_ONE_LEFT'):
            handover['standing_by'](view)

    def test_the_old_pair_exiting_is_expected_and_a_failing_new_pair_is_not(self):
        handover = self.handover()
        retired = self.standby_journal(
            (4, 201, {'component': 'execution-worker', 'event': 'startup.step', 'step': 'qualified'}),
            (5, 100, self.supervisor('pair.retiring', requestId='r2', generation='old', current='new')),
            (5, 100, self.supervisor('pair.child_exit', name='agent', generation='old', pid=102, code=0)),
            (5, 102, {'component': 'agent-service', 'event': 'service.stopped'}),
            (6, 100, self.supervisor('pair.child_exit', name='worker', generation='old', pid=101, code=0)),
            (6, 100, self.supervisor('pair.retired', generation='old', current='new')),
            (7, 201, {'component': 'execution-worker', 'event': 'service.ready'}),
            (8, 202, {'component': 'agent-service', 'event': 'service.ready'}),
        )
        view = handover['generation_view'](retired, 'r1')
        self.assertEqual(view['failures'], [])
        self.assertTrue(handover['serving'](view))
        self.assertEqual(view['retiringAt'], 5)
        broken = handover['generation_view'](self.standby_journal((4, 100, self.supervisor('pair.next_failed', generation='new', name='agent'))), 'r1')
        self.assertEqual([failure['event'] for failure in broken['failures']], ['pair.next_failed'])
        crashed = handover['generation_view'](self.standby_journal((4, 202, {'component': 'agent-service', 'event': 'startup.failed', 'code': 'X'})), 'r1')
        self.assertEqual([failure['event'] for failure in crashed['failures']], ['startup.failed'])

    def takeover_wait(self, *leaving_events, ready_at):
        handover = self.handover()
        path = self.render() / 'systemd' / 'S7-handover.py'
        nodes = [node for node in ast.parse(path.read_text()).body if isinstance(node, ast.FunctionDef) and node.name in {'granted_leaving_seconds', 'wait_for'}]
        every = self.standby_journal(
            (4, 100, self.supervisor('pair.retiring', requestId='r2', generation='old', current='new', handoverStop=True)),
            *leaving_events,
            (ready_at - 3, 100, self.supervisor('pair.retired', generation='old', current='new')),
            (ready_at, 201, {'component': 'execution-worker', 'event': 'service.ready'}),
            (ready_at, 202, {'component': 'agent-service', 'event': 'service.ready'}),
        )

        class Clock:
            now = 4.0

            def monotonic(self):
                return self.now

            def sleep(self, seconds):
                self.now += seconds

        clock = Clock()
        namespace = {**handover, 'time': clock, 'ready_budget_seconds': 90,
                     'journal_since': lambda started: [entry for entry in every if int(entry[0]['__REALTIME_TIMESTAMP']) <= clock.now * 1e6]}
        exec(compile(ast.Module(body=nodes, type_ignores=[]), str(path), 'exec'), namespace)
        view = namespace['wait_for'](0, 'r1', handover['serving'], 'TAKEOVER')
        return view, clock.now

    def test_the_old_release_may_use_the_time_it_was_granted_to_finish_its_answer_without_failing_the_deploy(self):
        extended = (34, 100, self.supervisor('pair.retire_extended', generation='old', waitMs=90000))
        view, waited_until = self.takeover_wait(extended, ready_at=123)
        self.assertEqual(view['ready'], {'agent', 'worker'})
        self.assertGreaterEqual(waited_until, 123)
        with self.assertRaisesRegex(RuntimeError, 'TAKEOVER_DEADLINE_EXCEEDED'):
            self.takeover_wait(extended, ready_at=190)

    def test_a_takeover_without_granted_time_still_fails_at_the_ready_budget(self):
        with self.assertRaisesRegex(RuntimeError, 'TAKEOVER_DEADLINE_EXCEEDED'):
            self.takeover_wait(ready_at=123)

    def observation(self, fallback_events, answers=True):
        handover = self.handover()
        path = self.render() / 'systemd' / 'S7-handover.py'
        node = next(node for node in ast.parse(path.read_text()).body if isinstance(node, ast.FunctionDef) and node.name == 'observe')
        sent = []
        serving_new = self.journal(
            (1, 100, self.supervisor('pair.next_started', requestId='r1', generation='new', current='old')),
            (1, 100, self.supervisor('pair.child_spawned', name='worker', generation='new', pid=201)),
            (1, 100, self.supervisor('pair.child_spawned', name='agent', generation='new', pid=202)),
            (9, 100, self.supervisor('pair.next_started', requestId='r9', generation='back', current='new')),
            (9, 100, self.supervisor('pair.child_spawned', name='worker', generation='back', pid=301)),
            (9, 100, self.supervisor('pair.child_spawned', name='agent', generation='back', pid=302)),
            *fallback_events,
        )

        class Clock:
            now = 0.0

            def time(self):
                return self.now

            def monotonic(self):
                return self.now

            def sleep(self, seconds):
                self.now += seconds

        namespace = {**handover, 'time': Clock(), 'ready_budget_seconds': 30, 'old_prefix': '/opt/himawari/releases/old', 'evidence': Path('/evidence'),
                     'request': lambda action, **fields: sent.append((action, fields)) or 'r9', 'journal_since': lambda started: serving_new,
                     'show': lambda: {'ActiveState': 'active'}, 'answers_on': lambda socket_path: answers}
        exec(compile(ast.Module(body=[node], type_ignores=[]), str(path), 'exec'), namespace)
        return namespace['observe']('r1', '/run/himawari/active.sock'), sent

    def warm_fallback(self):
        return (
            (10, 302, {'component': 'agent-service', 'event': 'startup.step', 'step': 'standby'}),
            (10, 302, {'component': 'agent-service', 'event': 'startup.step', 'step': 'sandbox-host-prepared'}),
            (11, 301, {'component': 'execution-worker', 'event': 'startup.step', 'step': 'qualified'}),
        )

    def test_after_taking_over_the_old_release_comes_back_warm_on_its_own_configuration_and_the_watch_ends_when_it_is_ready(self):
        result, sent = self.observation(self.warm_fallback())
        self.assertEqual(sent, [('start-next', {'prefix': '/opt/himawari/releases/old', 'config': '/evidence/original-config.json'})])
        self.assertTrue(result['healthy'])
        self.assertTrue(result['fallbackReady'])

    def test_a_new_release_that_stops_answering_while_the_old_one_is_warm_is_handed_back(self):
        result, sent = self.observation(self.warm_fallback(), answers=False)
        self.assertFalse(result['healthy'])
        self.assertTrue(result['fallbackReady'])
        self.assertEqual(result['fallbackRequest'], 'r9')

    def test_an_old_release_that_cannot_stand_by_again_does_not_fail_a_healthy_new_one(self):
        result, sent = self.observation(((10, 302, {'component': 'agent-service', 'event': 'startup.failed', 'code': 'X'}),))
        self.assertTrue(result['healthy'])
        self.assertFalse(result['fallbackReady'])
        self.assertEqual([failure['event'] for failure in result['fallbackFailures']], ['startup.failed'])


    def snapshot(self, installed, output=b''):
        handover = self.handover()
        path = self.render() / 'systemd' / 'S7-handover.py'
        source = path.read_text()
        node = next(node for node in ast.parse(source).body if isinstance(node, ast.FunctionDef) and node.name == 'fallback_snapshot')
        calls = []

        class Settings:
            def exists(self):
                return installed

        namespace = {**handover, 'backup_settings': Settings(), 'backup_tool': Path('/usr/local/sbin/himawari-backup'), 'ready_budget_seconds': 42.5,
                     'run': lambda argv, name: calls.append((argv, name)) or output}
        exec(compile(ast.Module(body=[node], type_ignores=[]), str(path), 'exec'), namespace)
        return namespace['fallback_snapshot'], calls, source

    def test_the_database_is_synced_to_the_backup_replica_just_before_the_old_release_hands_over(self):
        take, calls, source = self.snapshot(True, b'BACKUP_SNAPSHOT {"bytes": 4096, "path": "/r/product.sqlite", "seconds": 0.4}\n')
        self.assertEqual(take(), {'bytes': 4096, 'path': '/r/product.sqlite', 'seconds': 0.4})
        self.assertEqual(calls, [(['/usr/bin/python3', '-I', Path('/usr/local/sbin/himawari-backup'), 'snapshot', '--wait-seconds', 42], 's7-handover-snapshot')])
        self.assertLess(source.index("orchestration['snapshot'] = fallback_snapshot()"), source.index("request('retire-current')\n    live = "))

    def test_I120_the_handover_runs_maintenance_exactly_as_the_step_runner_does_including_umask_022(self):
        rendered = self.render()
        path = rendered / 'systemd' / 'S7-handover.py'
        source = path.read_text()
        names = {'run', 'run_maintenance', 'retain'}
        nodes = [node for node in ast.parse(source).body if isinstance(node, ast.FunctionDef) and node.name in names]
        seen = []

        class Completed:
            returncode = 0
            stdout = b''
            stderr = b''

        def fake_run(argv, **options):
            before = os.umask(0o077)
            options['preexec_fn']()
            seen.append({'argv': argv, 'cwd': options['cwd'], 'umask': os.umask(before)})
            return Completed()

        operations = Path('/opt/himawari/operations/stage')
        namespace = {'os': os, 'Path': Path, 'subprocess': types.SimpleNamespace(run=fake_run), 'ENVIRONMENT': {}, 'operations': operations,
                     'node': Path('/opt/himawari/node/bin/node'), 'orchestration': {'commands': []}, 'service_uid': 1, 'service_gid': 1,
                     'fail': lambda code: (_ for _ in ()).throw(RuntimeError(code))}
        exec(compile(ast.Module(body=nodes, type_ignores=[]), str(path), 'exec'), namespace)
        namespace['retain'] = lambda name, data, **_: name
        namespace['run_maintenance']('S7_CONFIG_STAGE', 's7-config-stage')
        step_source = (rendered / 'steps' / 'run-step.py').read_text()
        step_nodes = [node for node in ast.parse(step_source).body if isinstance(node, ast.FunctionDef) and node.name == 'command_for' or isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'MAINTENANCE_ACTIONS' for target in node.targets)]
        step_namespace = {'common': types.SimpleNamespace(STAGE=Path('/stage'), OPERATIONS=operations, require=lambda ok, code: None)}
        exec(compile(ast.Module(body=step_nodes, type_ignores=[]), 'run-step.py', 'exec'), step_namespace)
        expected = step_namespace['command_for']('S7_CONFIG_APPLY', Path('/stage'), operations)
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0]['argv'][:-1], expected[:-1])
        self.assertEqual(seen[0]['argv'][-1], 'S7_CONFIG_STAGE')
        self.assertEqual(seen[0]['cwd'], operations)
        self.assertEqual(seen[0]['umask'], 0o022)
        self.assertIn('os.umask(0o022)', step_source)
        self.assertEqual(source.count('run-maintenance.mjs'), 1)

    def staged_configuration(self, mutate=None):
        path = self.render() / 'systemd' / 'S7-handover.py'
        source = path.read_text()
        node = next(node for node in ast.parse(source).body if isinstance(node, ast.FunctionDef) and node.name == 'verify_staged_configuration')
        scratch = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, scratch)
        evidence = scratch / 'evidence'
        evidence.mkdir()
        configuration = scratch / 'config.json'
        configuration.write_bytes(b'{"new": true}\n')
        digest = lambda data: hashlib.sha256(data).hexdigest()
        binding_bytes = b'{"binding": 1}'
        applied = {'path': str(configuration), 'beforeSha256': 'a' * 64, 'afterSha256': digest(configuration.read_bytes()), 'bytes': len(configuration.read_bytes())}
        applied_bytes = (json.dumps(applied, indent=2) + '\n').encode()
        (evidence / 's7-config-apply.json').write_bytes(applied_bytes)
        staged = {'passed': True, 'action': 'S7_CONFIG_STAGE', 'bindingSha256': digest(binding_bytes),
                  'configuration': {'path': str(evidence / 's7-config-apply.json'), 'sha256': digest(applied_bytes), 'bytes': len(applied_bytes)}}
        if mutate:
            mutate(staged, evidence, configuration)
        (evidence / 's7_config_stage-result.json').write_text(json.dumps(staged))
        namespace = {'json': json, 'evidence': evidence, 'configuration': configuration, 'service_uid': 0, 'binding_bytes': binding_bytes,
                     'binding': {'service': {'oldConfigSha256': 'a' * 64}}, 'sha': digest, 'regular': lambda filename, *_: Path(filename).read_bytes(),
                     'fail': lambda code: (_ for _ in ()).throw(RuntimeError(code))}
        exec(compile(ast.Module(body=[node], type_ignores=[]), str(path), 'exec'), namespace)
        return namespace['verify_staged_configuration']

    def test_I120_the_handover_reads_the_staged_configuration_through_the_evidence_file_the_maintenance_step_retains(self):
        self.assertEqual(self.staged_configuration()()['beforeSha256'], 'a' * 64)

    def test_I120_a_live_configuration_that_differs_from_what_was_staged_stops_the_handover(self):
        verify = self.staged_configuration(lambda staged, evidence, configuration: configuration.write_bytes(b'{"other": true}\n'))
        with self.assertRaises(RuntimeError) as raised:
            verify()
        self.assertEqual(str(raised.exception), 'CONFIGURATION_STAGE_NOT_VERIFIED')

    def test_I120_a_changed_staged_evidence_file_stops_the_handover(self):
        verify = self.staged_configuration(lambda staged, evidence, configuration: (evidence / 's7-config-apply.json').write_text('{}'))
        with self.assertRaises(RuntimeError) as raised:
            verify()
        self.assertEqual(str(raised.exception), 'CONFIGURATION_STAGE_EVIDENCE_CHANGED')

    def carried_migrations(self, report, mode=0o640, target=TWELFTH['CURRENT_SCHEMA'] + 1):
        path = self.render(TARGET_SCHEMA=target) / 'systemd' / 'S7-handover.py'
        source = path.read_text()
        evidence = self.root / 'evidence'
        evidence.mkdir()
        if report is not None:
            (evidence / 's1-copy-check.json').write_text(json.dumps(report))
            (evidence / 's1-copy-check.json').chmod(mode)
        configuration = self.root / 'config.json'
        configuration.write_text(json.dumps({'runtimeDirectory': '/state/runtime/new'}))
        nodes = [node for node in ast.parse(source).body if isinstance(node, ast.FunctionDef) and node.name in {'migration_rehearsal', 'hand_over_rehearsal', 'regular', 'fail'}]
        calls = []
        namespace = {'json': json, 'Path': Path, 'stat': stat, 'evidence': evidence, 'configuration': configuration, 'run': lambda argv, name, **options: calls.append((argv, name, options))}
        exec(compile(ast.Module(body=nodes, type_ignores=[]), str(path), 'exec'), namespace)
        original = namespace['regular']
        namespace['regular'] = lambda filename, uid, mode: original(filename, os.getuid(), mode)
        return namespace, calls, source

    def copy_check_report(self, **change):
        return {'schemaVersion': 'himawari.' + TWELFTH['LABEL'] + '-copy-check.v1', 'passed': True, 'currentSchema': TWELFTH['CURRENT_SCHEMA'], 'targetSchema': TWELFTH['CURRENT_SCHEMA'] + 1, 'olderRelease': 'keeps-working', 'rehearsal': {'migrationIds': ['20261222000001'], 'schemaFingerprint': 'f' * 64}, 'migrationMs': 12, **change}

    def test_the_migrations_that_ran_on_the_copy_are_given_to_the_waiting_release_as_the_service_user_before_the_old_one_leaves(self):
        handover, calls, source = self.carried_migrations(self.copy_check_report())
        rehearsal = handover['migration_rehearsal']()
        self.assertEqual(handover['hand_over_rehearsal'](rehearsal), {'migrationIds': ['20261222000001'], 'schemaFingerprint': 'f' * 64, 'migrationMsOnCopy': 12})
        [(argv, name, options)] = calls
        self.assertEqual([str(part) for part in argv], ['/usr/bin/tee', '/state/runtime/new/agent-service.migration-rehearsal.json'])
        self.assertEqual((options['service'], options['umask'], json.loads(options['stdin'])), (True, 0o077, {'migrationIds': ['20261222000001'], 'schemaFingerprint': 'f' * 64}))
        written = source.index("orchestration['migration'] = hand_over_rehearsal(rehearsal)")
        self.assertLess(source.index("standby = wait_for("), written)
        self.assertLess(written, source.index("request('retire-current')\n    live = "))
        layout = (HERE.parents[1] / 'packages/platform-node/src/state-root-layout.ts').read_text()
        self.assertIn('"agent-service.migration-rehearsal.json"', layout)

    def test_a_deploy_without_migrations_hands_over_nothing(self):
        handover, calls, _ = self.carried_migrations(None, target=TWELFTH['CURRENT_SCHEMA'])
        self.assertIsNone(handover['migration_rehearsal']())
        self.assertIsNone(handover['hand_over_rehearsal'](None))
        self.assertEqual(calls, [])

    def test_a_missing_failed_or_other_copy_check_never_lets_migrations_through(self):
        for report, mode in ((self.copy_check_report(passed=False), 0o640), (self.copy_check_report(targetSchema=TWELFTH['CURRENT_SCHEMA'] + 2), 0o640), (self.copy_check_report(schemaVersion='himawari.other-copy-check.v1'), 0o640), (self.copy_check_report(), 0o666)):
            with self.subTest(report=report, mode=mode), self.assertRaises(RuntimeError):
                shutil.rmtree(self.root / 'evidence', ignore_errors=True)
                handover, _, _ = self.carried_migrations(report, mode)
                handover['migration_rehearsal']()
        shutil.rmtree(self.root / 'evidence')
        handover, _, _ = self.carried_migrations(None)
        with self.assertRaises(FileNotFoundError):
            handover['migration_rehearsal']()

    def test_the_takeover_reports_the_migrations_the_new_release_ran(self):
        handover = self.handover()
        self.assertIsNone(handover['generation_view'](self.standby_journal(), 'r1')['migrated'])
        view = handover['generation_view'](self.standby_journal((6, 202, {'component': 'agent-service', 'event': 'startup.migrated', 'migrations': ['20261222000001'], 'runMs': 9})), 'r1')
        self.assertEqual((view['migrated'], view['failures']), ({'migrations': ['20261222000001'], 'runMs': 9}, []))

    def test_a_host_without_the_backup_tool_hands_over_and_says_there_is_no_snapshot(self):
        take, calls, source = self.snapshot(False)
        self.assertEqual(take(), {'skipped': 'backup-not-installed'})
        self.assertEqual(calls, [])

    def test_a_snapshot_that_does_not_report_itself_stops_the_handover_before_the_old_release_leaves(self):
        take, calls, source = self.snapshot(True, b'something else\n')
        with self.assertRaises(RuntimeError) as raised:
            take()
        self.assertIn('SNAPSHOT_NOT_REPORTED', str(raised.exception))


class StartupPhaseTest(RenderedPacket):
    TAG = '[PG-5]'

    def journal(self, sandbox_services_ms):
        step = lambda name: {'component': 'agent-service', 'event': 'startup.step', 'step': name}
        return startup_journal('start', [
            (0, {'component': 'pair-supervisor', 'event': 'pair.child_spawned', 'name': 'worker'}),
            (25, {'component': 'pair-supervisor', 'event': 'pair.child_spawned', 'name': 'agent'}),
            (8361, step('state-opened')),
            (9019, step('workspace-synced')),
            (9019 + sandbox_services_ms, step('sandbox-services-created')),
            (9019 + sandbox_services_ms + 8400, {'component': 'execution-worker', 'event': 'service.ready'}),
            (9019 + sandbox_services_ms + 8450, step('worker-connected')),
            (9019 + sandbox_services_ms + 9800, {'component': 'agent-service', 'event': 'service.ready'}),
        ])

    def test_the_switch_report_times_every_startup_phase_and_warns_on_one_twice_its_usual_time(self):
        phases, baseline = startup_phases(self.render())
        self.assertEqual(baseline, {'sandbox-services-created': 6000, 'state-opened': 8200})
        slow = phases(self.journal(18824), 'start', baseline)
        self.assertEqual([(phase['step'], phase['durationMs']) for phase in slow['phases']], [
            ('state-opened', 8361), ('workspace-synced', 658), ('sandbox-services-created', 18824),
            ('execution-worker-ready', 8400), ('worker-connected', 50), ('agent-service-ready', 1350),
        ])
        self.assertEqual(slow['phases'][-1]['sinceSpawnMs'], 37643)
        self.assertEqual(slow['warnings'], [{'step': 'sandbox-services-created', 'durationMs': 18824, 'sinceSpawnMs': 27843, 'baselineMs': 6000}])
        self.assertEqual(phases(self.journal(12000), 'start', baseline)['warnings'], [])
        self.assertEqual(phases(self.journal(18824), 'missing', baseline), {'invocationId': 'missing', 'phases': [], 'warnings': [], 'runtimeDigests': []})

    def test_the_switch_report_warns_when_the_runtime_check_had_to_hash_files_again(self):
        phases, baseline = startup_phases(self.render())
        digest = lambda reused, hashed, retried: (9100, {'component': 'platform-node', 'event': 'sandbox_runtime.digest_completed', 'reused': reused, 'hashed': hashed, 'durationMs': 1100, 'retriedWithoutCache': retried})
        spawn = (0, {'component': 'pair-supervisor', 'event': 'pair.child_spawned', 'name': 'worker'})
        good = phases(startup_journal('start', [spawn, digest(30879, 0, False)]), 'start', baseline)
        self.assertEqual(good['warnings'], [])
        missed = phases(startup_journal('start', [spawn, (9000, {'component': 'platform-node', 'event': 'sandbox_runtime.fingerprint_cache_missed', 'reused': 0, 'hashed': 5})]), 'start', baseline)
        self.assertEqual([warning['step'] for warning in missed['warnings']], ['runtime-fingerprint-cache-missed'])
        self.assertEqual(good['runtimeDigests'][0]['reused'], 30879)
        for reused, hashed, retried in [(0, 30879, False), (10, 1, False), (30879, 0, True)]:
            bad = phases(startup_journal('start', [spawn, digest(reused, hashed, retried)]), 'start', baseline)
            self.assertEqual([warning['step'] for warning in bad['warnings']], ['runtime-fingerprint-cache'], (reused, hashed, retried))

    def test_the_s6_step_is_the_computer_check_and_only_rollback_scripts_still_name_the_old_runtime_protection(self):
        packet = self.render()
        runner = (packet / 'steps' / 'run-step.py').read_text()
        self.assertIn("'S6_COMPUTER_CHECK': [node, '--no-global-search-paths', str(stage / 'acceptance/S6-computer-check.mjs')]", runner)
        scripts = [path for path in packet.rglob('*') if path.is_file() and path.suffix in ('.sh', '.py', '.mjs')]
        self.assertEqual([path.name for path in scripts if 'runtime-fingerprints' in path.read_text()], [])
        self.assertEqual(sorted(path.name for path in scripts if 'runtime-protection.json' in path.read_text()), ['S2-stop-and-inspect.py', 'S9-control-files.py'])
        unit = (packet / 'systemd' / 'himawari-prod.service.draft').read_text()
        self.assertNotIn('ExecStartPre', unit)
        self.assertNotIn('HIMAWARI_RUNTIME_PROTECTION_FILE', unit)

    def test_an_unnamed_readback_error_keeps_its_original_message_and_location_in_the_failure_line(self):
        packet = self.render()
        source = (packet / 'systemd' / 'S7-startup-readback.mjs').read_text()
        call = 'process.stdout.write(JSON.stringify(await inspect(process.argv[2], process.argv[3], process.argv[4])) + "\\n");'
        self.assertIn(call, source)
        flat = re.sub(r'^import \{[^}]*\} from "\./[^"]+";\n', '', source, flags=re.M)
        self.assertNotIn('from "./', flat)
        broken = flat.replace(call, 'throw new Error("ENOENT: no such file or directory, open \'/x/y\'");')
        named = flat.replace(call, 'throw new Error("TWELFTH_STARTUP_PID_INVALID");')
        path = packet / 'systemd' / 'readback-under-test.mjs'
        secret = flat.replace(call, 'throw new Error("fetch https://u:p@h.example/x?token=abc failed key sk_live_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 at /opt/himawari/state");')
        path.write_text(secret)
        leaked = subprocess.run([shutil.which('node'), str(path), '--preflight'], capture_output=True, text=True, cwd=packet)
        message = json.loads(leaked.stderr.strip().splitlines()[-1])['errorMessage']
        self.assertEqual(message, 'fetch <url> failed key <redacted> at /opt/himawari/state')
        for text, expected in [(broken, None), (named, 'TWELFTH_STARTUP_PID_INVALID')]:
            path.write_text(text)
            result = subprocess.run([shutil.which('node'), str(path), '--preflight'], capture_output=True, text=True, cwd=packet)
            self.assertEqual(result.returncode, 1, result.stderr)
            line = json.loads(result.stderr.strip().splitlines()[-1])
            if expected:
                self.assertEqual(line, {'passed': False, 'code': expected})
            else:
                self.assertEqual(line['code'], 'TWELFTH_STARTUP_INSPECTION_FAILED')
                self.assertEqual((line['errorName'], line['errorMessage']), ('Error', "ENOENT: no such file or directory, open '/x/y'"))
                self.assertTrue(line['frames'] and all(frame.startswith('at ') for frame in line['frames']))

    def test_a_rerun_moves_aside_the_evidence_files_an_earlier_run_left_instead_of_failing(self):
        import tempfile
        packet = self.render()
        source = (packet / 'maintenance' / 'maintenance-common.mjs').read_text()
        start = source.index('export function retainedJson')
        function = source[start:source.index('\n}\n', start) + 3]
        safe_start = source.index('function safeFile')
        safe = source[safe_start:source.index('\n}\n', safe_start) + 3]
        runner = (packet / 'maintenance' / 'run-maintenance.mjs').read_text()
        self.assertIn('supersede: action.startsWith("S9_")', runner)
        self.assertEqual(runner[runner.index('async function main'):].count('retainedJson('), 1)

        def run(body):
            with tempfile.TemporaryDirectory() as directory:
                evidence = Path(directory).resolve()
                module = evidence / 'retained-under-test.mjs'
                module.write_text('\n'.join([
                    'import assert from "node:assert/strict";',
                    'import { createHash } from "node:crypto";',
                    'import path from "node:path";',
                    'import { existsSync, linkSync, readFileSync, lstatSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";',
                    f'const evidenceRoot = {json.dumps(str(evidence))};',
                    'const fixed = { uid: process.getuid() };',
                    'const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");',
                    safe, function, body,
                ]).replace('__PKT_LABEL_UPPER__', 'TWENTYFIFTH'))
                result = subprocess.run([shutil.which('node'), str(module)], capture_output=True, text=True, cwd=evidence)
                runs = {item.name: json.loads(item.read_text())['run'] for item in evidence.glob('s9_*') if item.is_file() and not item.is_symlink()}
                return result, runs

        started = 's9_raw_restore51-started.json'
        result, runs = run('\n'.join(f'retainedJson("{started}", {{ run: {n} }}, {{ supersede: true }});' for n in (1, 2, 3)))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(runs, {started: 3, started + '.superseded-1': 1, started + '.superseded-2': 2})

        result, runs = run('\n'.join(f'retainedJson("{started}", {{ run: {n} }});' for n in (1, 2)))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('EEXIST', result.stderr)
        self.assertEqual(runs, {started: 1})

        result, runs = run('\n'.join([
            f'writeFileSync(path.join(evidenceRoot, "other.json"), "{{}}");',
            f'symlinkSync(path.join(evidenceRoot, "other.json"), path.join(evidenceRoot, "{started}"));',
            f'retainedJson("{started}", {{ run: 2 }}, {{ supersede: true }});',
        ]))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('MAINTENANCE_FILE_UNSAFE', result.stderr)
        self.assertEqual(runs, {})

    def test_the_switch_is_healthy_once_both_services_are_ready_without_runtime_protection_audits(self):
        source = (self.render() / 'systemd' / 'S7-switch-start-readback.py').read_text()
        self.assertNotIn('content_audit', source, '[I-261212-5e7x]')
        self.assertIn('if both_services_ready(messages):', source)
        startup_phases(self.render())
        ready = startup_phases.ready
        spawn = {'component': 'pair-supervisor', 'event': 'pair.child_spawned', 'name': 'worker'}
        agent = {'component': 'agent-service', 'event': 'service.ready'}
        worker = {'component': 'execution-worker', 'event': 'service.ready'}
        self.assertTrue(ready([spawn, 'plain text', agent, worker]), '[I-261212-5e7x]')
        self.assertFalse(ready([spawn, agent]))
        self.assertFalse(ready([spawn, worker]))
        self.assertFalse(ready([{'component': 'platform-node', 'event': 'service.ready'}, worker]))

    def test_a_missing_or_malformed_phase_baseline_is_refused(self):
        self.assertEqual(json.loads(packet_maker.startup_phase_baseline(INSTANCE))['sandbox-services-created'], 6000)
        for invalid in (None, {}, {'State Opened': 1}, {'state-opened': 0}, {'state-opened': 1.5}, ['state-opened']):
            with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_STARTUP_PHASE_BASELINE_INVALID'):
                packet_maker.startup_phase_baseline({**INSTANCE, 'startupPhaseBaselineMs': invalid})

    def test_the_switch_report_carries_the_phases_on_success_and_failure(self):
        readback = (self.render() / 'systemd' / 'S7-switch-start-readback.py').read_text()
        final = readback[readback.index('finally:'):]
        self.assertIn("orchestration['startupPhases'] = startup_phases(captured.stdout, orchestration['startInvocationId'], startup_phase_baseline_ms)", final)
        self.assertIn("'startupPhases': orchestration.get('startupPhases')", final)


class StopCheckTest(RenderedPacket):
    def stop_step(self):
        packet = self.render()
        spec = importlib.util.spec_from_file_location('rendered_stop_step', packet / 'systemd/S2-stop-and-inspect.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def started(self, *command, cwd=None):
        child = subprocess.Popen(command, cwd=cwd, stdout=subprocess.PIPE, text=True)
        self.addCleanup(child.stdout.close)
        self.addCleanup(child.wait)
        self.addCleanup(child.kill)
        self.assertEqual(child.stdout.readline().strip(), 'ready')
        return child

    def test_I120_a_process_that_only_runs_files_from_the_old_release_does_not_block_the_stop(self):
        stop = self.stop_step()
        state = self.root / 'state'
        state.mkdir()
        old_release = Path(TWELFTH['OLD_PREFIX'])
        other = self.started(sys.executable, '-c', 'import sys, time; print("ready", flush=True); time.sleep(60)', str(old_release / 'lib/himawari-agent/host-main.js'), cwd=self.root)
        survey = stop.open_file_survey(roots=(state,))
        self.assertEqual(survey['holders'], [])
        self.assertIn(str(old_release), ' '.join(Path('/proc/' + str(other.pid) + '/cmdline').read_text().split('\0')))

    def test_I120_a_process_holding_the_database_open_blocks_the_stop(self):
        stop = self.stop_step()
        state = self.root / 'state'
        (state / 'data').mkdir(parents=True)
        database = state / 'data' / 'product.sqlite'
        database.write_bytes(b'')
        holder = self.started(sys.executable, '-c', 'import sys, time; handle = open(sys.argv[1], "rb"); print("ready", flush=True); time.sleep(60)', str(database))
        survey = stop.open_file_survey(roots=(state,))
        self.assertIn({'pid': holder.pid, 'path': str(database)}, survey['holders'])

    def test_the_stop_decision_reads_open_files_and_the_service_cgroup_only(self):
        source = (HERE / 'packet-template' / 'systemd' / 'S2-stop-and-inspect.py').read_text()
        decision = source[source.index('first = open_file_survey()'):source.index("report['passed'] = bool(processes_absent)")]
        self.assertNotIn('process_survey()', decision)
        self.assertIn("not group['processes']", decision)


COPY_CHECK_DRIVER = """
import { copyCheck } from "%s";
import { copyFileSync, readFileSync } from "node:fs";
import { retiredNamesInUse } from "%s";
const settings = JSON.parse(process.argv[2]);
class Database {
  constructor(filename, options) { this.filename = filename; this.options = options; }
  async backup(target) { copyFileSync(this.filename, target); }
  close() {}
}
const verifyTransition = (before, after) => {
  if (!after.startsWith(before)) throw Object.assign(new Error("rows changed"), { code: "CONTENT_CHANGED" });
};
try {
  console.log(JSON.stringify(await copyCheck({ ...settings, driver: () => Database, readContent: (file) => readFileSync(file, "utf8"), verifyTransition, retiredNamesInUse: async () => retiredNamesInUse })));
} catch (error) {
  console.log(JSON.stringify({ failed: error.code ?? String(error), message: error.message }));
}
"""

COPY_READER = """
import { productionSettings } from "%s";
import { sqliteDriver } from "%s";
import { historyTables } from "%s";
import { chmodSync, copyFileSync, readdirSync } from "node:fs";
import path from "node:path";
const file = process.argv[2];
const Database = sqliteDriver();
const running = new Database(file);
running.pragma("journal_mode=WAL");
running.exec("CREATE TABLE schema_metadata(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE schema_migration_ledger(sequence INTEGER PRIMARY KEY,name TEXT,phase TEXT,digest TEXT,applied_at TEXT); CREATE TABLE capability_declarations(id TEXT,version TEXT,status TEXT,revision INTEGER,integrity TEXT,record_json TEXT); CREATE TABLE product_state_records(key TEXT PRIMARY KEY,revision INTEGER,value_json TEXT); CREATE TABLE execution_environment_release_receipts(environment_id TEXT,basis TEXT,stop_fence INTEGER,accepted_at TEXT,proof_json TEXT,authority_json TEXT); INSERT INTO schema_metadata VALUES('current_sequence','1'),('minimum_writer_sequence','1');");
for (const table of historyTables) running.exec(`CREATE TABLE "${table}"(id TEXT PRIMARY KEY);`);
running.exec("INSERT INTO schema_migration_ledger VALUES(1,'first','expand','a','b')");
running.pragma("wal_checkpoint(TRUNCATE)");
running.exec("INSERT INTO schema_migration_ledger VALUES(2,'second','expand','a','b')");
chmodSync(file, 0o600);
const beside = readdirSync(path.dirname(file)).filter((name) => name.startsWith("product.sqlite-")).sort();
copyFileSync(file, `${file}.main`);
const main = new Database(`${file}.main`);
const inTheMainFile = main.prepare("SELECT count(*) AS count FROM schema_migration_ledger").get().count;
main.close();
console.log(JSON.stringify({ besideTheCopy: beside, inTheMainFile, read: productionSettings.readContent(file).ledger.length }));
running.close();
"""

COPY_CHECK_CLI = """#!/usr/bin/env python3
import json, os, sys
behaviour = json.loads(%r)
command, config = ' '.join(sys.argv[1:3]), sys.argv[4]
database = os.path.join(os.path.dirname(config), 'state', 'data', 'product.sqlite')
content = open(database).read()
with open(behaviour['seen'], 'a') as seen:
    seen.write(json.dumps({'release': behaviour['release'], 'command': command, 'database': content, 'config': json.load(open(config))}) + chr(10))
migrated = '+migrated' in content
answer = behaviour.get(command + (' after' if migrated else ' before'), behaviour.get(command))
if 'error' in answer:
    print(json.dumps({'error': {'code': answer['error']}}), file=sys.stderr)
    sys.exit(1)
if command == 'db migrate':
    open(database, 'w').write(answer.pop('writes', content + '+migrated'))
print('{"event": "mutation.plan"}')
print(json.dumps(answer))
"""


class CopyCheckTest(RenderedPacket):
    TAG = '[ADR 0351]'
    TARGET = TWELFTH['TARGET_SCHEMA']
    OPENED = {'quickCheck': 'ok', 'schemaSequence': TARGET}

    def applied(self, **change):
        return {'id': '20261222000001', 'milliseconds': 12.4, 'retires': [], 'olderReleaseBreaks': [], **change}

    def check(self, migrate=None, applied=None, new=None, old=None, old_source='', **settings):
        packet = self.render()
        state = self.root / 'state'
        (state / 'data').mkdir(parents=True)
        (state / 'data' / 'product.sqlite').write_text('production rows')
        configuration = production_config(TWELFTH['OLD_PREFIX'], TWELFTH['ORIGINAL_PUBLIC_FETCH_BYTES'], TWELFTH['ORIGINAL_CONTEXT_WINDOW'], TWELFTH['ORIGINAL_MAX_TOKENS'])
        configuration['modelDescriptors'][0]['ref'] = TWELFTH['MODEL_REF']
        configuration.update({'stateRoot': str(state), 'runtimeDirectory': str(state / 'runtime'), 'cacheDirectory': str(state / 'cache'), 'memory': {'storagePath': str(state / 'data' / 'memory')}})
        config_path = self.root / 'config.json'
        config_path.write_text(json.dumps(configuration))
        seen = self.root / 'seen'
        migrated = {'currentSequence': self.TARGET, 'applied': applied if applied is not None else [self.applied()], 'schemaFingerprint': 'f' * 64, **(migrate or {})}
        for release, behaviour in (('new', {'db migrate': migrated, 'db open-check': self.OPENED, **(new or {})}), ('old', {'db open-check': self.OPENED, **(old or {})})):
            (self.root / release / 'bin').mkdir(parents=True)
            command = self.root / release / 'bin' / 'himawari'
            command.write_text(COPY_CHECK_CLI % json.dumps({'seen': str(seen), 'release': release, **behaviour}))
            command.chmod(0o755)
        module = self.root / 'old' / 'lib/himawari-agent/node_modules/@himawari-agent/persistence-sqlite/dist/memory.js'
        module.parent.mkdir(parents=True)
        module.write_text(old_source)
        (module.parent / 'migration-engine.js').write_text('name: "old_notes"')
        runuser = self.root / 'runuser'
        runuser.write_text('#!/bin/bash\n[[ "$1" == -u && "$3" == -- ]] || exit 9\nshift 3\nexec "$@"\n')
        runuser.chmod(0o755)
        values = {'configuration': str(config_path), 'stateRoot': str(state), 'database': str(state / 'data' / 'product.sqlite'), 'uid': os.getuid(), 'gid': os.getgid(), 'account': 'himawari-prod', 'prefix': str(self.root / 'new'), 'oldPrefix': str(self.root / 'old'), 'node': shutil.which('node'), 'runuser': str(runuser), 'currentSchema': self.TARGET - 1, 'targetSchema': self.TARGET, 'takeoverBudgetMs': 90000, **settings}
        driver = self.root / 'driver.mjs'
        driver.write_text(COPY_CHECK_DRIVER % ((packet / 'maintenance' / 'copy-check.mjs').as_uri(), (HERE.parents[1] / 'packages/persistence-sqlite/src/schema-shape.ts').as_uri()))
        child = subprocess.run(['node', str(driver), json.dumps(values)], capture_output=True, text=True, check=False)
        self.assertEqual(child.returncode, 0, child.stderr)
        self.assertEqual([path.name for path in self.root.iterdir() if path.name.startswith('copy-check-')], [])
        self.assertEqual((state / 'data' / 'product.sqlite').read_text(), 'production rows')
        calls = [json.loads(line) for line in seen.read_text().splitlines()] if seen.exists() else []
        return json.loads(child.stdout.strip().splitlines()[-1]), calls, state

    def test_the_new_release_migrates_a_copy_and_the_running_one_opens_it_before_and_after(self):
        result, calls, state = self.check()
        self.assertEqual({key: result.get(key) for key in ('passed', 'olderRelease', 'rehearsal', 'migrationMs')}, {'passed': True, 'olderRelease': 'keeps-working', 'rehearsal': {'migrationIds': ['20261222000001'], 'schemaFingerprint': 'f' * 64}, 'migrationMs': 12}, result)
        self.assertEqual([(call['release'], call['command'], call['database']) for call in calls], [
            ('old', 'db open-check', 'production rows'),
            ('new', 'db migrate', 'production rows'),
            ('old', 'db open-check', 'production rows+migrated'),
            ('new', 'db open-check', 'production rows+migrated'),
        ])
        for call in calls:
            copied = call['config']
            self.assertNotEqual(copied['stateRoot'], str(state))
            self.assertTrue(copied['memory']['storagePath'].startswith(copied['stateRoot'] + '/'))
            self.assertTrue(copied['runtimeDirectory'].startswith(copied['stateRoot'] + '/'))
            self.assertEqual('staticRoot' in copied['http'], call['release'] == 'old')

    def test_a_deploy_that_leaves_the_schema_alone_copies_nothing(self):
        result, calls, _ = self.check(currentSchema=self.TARGET)
        self.assertEqual((result['passed'], result['olderRelease'], calls), (True, 'same-schema', []))

    def test_a_running_release_without_the_check_is_reported_as_unable_to_tell(self):
        result, calls, _ = self.check(old={'db open-check': {'error': 'ADMIN_ARGUMENT_INVALID'}}, applied=[self.applied(olderReleaseBreaks=['table old_notes is gone'])])
        self.assertEqual((result.get('passed'), result.get('olderRelease')), (True, 'cannot-tell'), result)
        self.assertEqual([call['release'] for call in calls], ['old', 'new', 'new'])

    def test_a_running_release_that_cannot_open_the_unchanged_copy_fails_the_check_itself(self):
        result, _, _ = self.check(old={'db open-check': {'error': 'SQLITE_STATE_ROOT_LOCKED'}})
        self.assertEqual(result['failed'], 'COPY_CHECK_OLDER_RELEASE_UNREADABLE')

    def test_a_running_release_that_cannot_open_the_migrated_copy_stops_the_deploy(self):
        result, _, _ = self.check(old={'db open-check after': {'error': 'SQLITE_MIGRATION_UNKNOWN_APPLIED'}})
        self.assertEqual(result['failed'], 'COPY_CHECK_OLDER_RELEASE_SHUT_OUT')
        self.assertIn('SQLITE_MIGRATION_UNKNOWN_APPLIED', result['message'])

    def test_a_migration_that_takes_something_away_stops_the_deploy_and_says_to_split_it(self):
        result, _, _ = self.check(applied=[self.applied(olderReleaseBreaks=['column threads.note is gone'])])
        self.assertEqual(result['failed'], 'COPY_CHECK_OLDER_RELEASE_SHUT_OUT')
        self.assertIn('column threads.note is gone', result['message'])
        self.assertIn('two releases', result['message'])

    def test_a_retired_table_the_running_release_still_reads_stops_the_deploy(self):
        retiring = [self.applied(retires=['old_notes'])]
        result, _, _ = self.check(applied=retiring, old_source='database.prepare("SELECT id FROM old_notes")')
        self.assertEqual(result['failed'], 'COPY_CHECK_OLDER_RELEASE_STILL_USES')
        self.assertIn('old_notes in persistence-sqlite/dist/memory.js', result['message'])

    def test_a_retired_table_the_running_release_no_longer_mentions_passes(self):
        result, _, _ = self.check(applied=[self.applied(retires=['old_notes'])], old_source='database.prepare("SELECT id FROM notes")')
        self.assertEqual((result.get('passed'), result.get('olderRelease')), (True, 'keeps-working'), result)

    def test_a_migration_longer_than_the_takeover_may_last_stops_the_deploy(self):
        result, _, _ = self.check(applied=[self.applied(milliseconds=60000), self.applied(milliseconds=30000)])
        self.assertEqual(result['failed'], 'COPY_CHECK_MIGRATION_TOO_SLOW')

    def test_a_migration_that_changes_what_was_there_stops_the_deploy(self):
        result, _, _ = self.check(migrate={'writes': 'other rows+migrated'})
        self.assertEqual(result['failed'], 'CONTENT_CHANGED')

    def test_I120_a_migration_that_stops_short_fails_before_the_stop(self):
        result, _, _ = self.check(migrate={'currentSequence': self.TARGET - 1})
        self.assertEqual(result['failed'], 'COPY_CHECK_SCHEMA_NOT_REACHED')

    def test_a_damaged_copy_fails(self):
        result, _, _ = self.check(new={'db open-check': {**self.OPENED, 'quickCheck': 'corrupt'}})
        self.assertEqual(result['failed'], 'COPY_CHECK_DATABASE_UNHEALTHY')

    def test_the_copy_is_read_with_the_files_the_running_release_left_beside_it(self):
        packet = self.render(SERVICE_UID=os.getuid(), SERVICE_GID=os.getgid())
        common = packet / 'maintenance' / 'maintenance-common.mjs'
        installed = 'const sqliteDriverRoot = `${newPrefix}/lib/himawari-agent`;'
        self.assertIn(installed, common.read_text())
        common.write_text(common.read_text().replace(installed, 'const sqliteDriverRoot = ' + json.dumps(str(HERE.parents[1])) + ';'))
        reader = self.root / 'reader.mjs'
        reader.write_text(COPY_READER % ((packet / 'maintenance' / 'copy-check.mjs').as_uri(), common.as_uri(), (packet / 's0-db' / 'read-s0-db.mjs').as_uri()))
        child = subprocess.run(['node', str(reader), str(self.root / 'product.sqlite')], capture_output=True, text=True, check=False)
        self.assertEqual(child.returncode, 0, child.stderr)
        self.assertEqual(json.loads(child.stdout), {'besideTheCopy': ['product.sqlite-shm', 'product.sqlite-wal'], 'inTheMainFile': 1, 'read': 2})

    def test_the_copy_check_is_a_step_that_runs_while_the_service_runs(self):
        self.assertIn("'S1_COPY_CHECK'", (HERE / 'packet-template' / 'steps' / 'verify-steps.py').read_text())
        self.assertIn("if action not in {'S1_COPY_CHECK', 'S2_STOP',", (HERE / 'packet-template' / 'steps' / 'run-step.py').read_text())
        self.assertIn("'S1_COPY_CHECK': [node, '--no-global-search-paths', str(operations / 'maintenance/copy-check.mjs')]", (HERE / 'packet-template' / 'steps' / 'run-step.py').read_text())


class TemplateTest(RenderedPacket):
    TAG = '[PG-1]'

    def test_twelfth_parameters_rebuild_the_frozen_twelfth_packet_except_intended_changes(self):
        packet = self.render()
        packet_maker.regenerate_hashes(packet)
        rendered = {RENAMED_FILES.get(name, name): digest for name, digest in ((path.relative_to(packet).as_posix(), hashlib.sha256(path.read_bytes()).hexdigest()) for path in packet.rglob('*') if path.is_file())}
        self.assertEqual(set(rendered), (set(TWELFTH_FROZEN) - REMOVED_FILES) | ADDED_FILES)
        self.assertEqual({name for name in rendered if name not in ADDED_FILES and rendered[name] != TWELFTH_FROZEN[name]}, INTENDED_CHANGES)

    def test_every_placeholder_is_filled(self):
        packet = self.render()
        for path in packet.rglob('*'):
            self.assertNotIn('__PKT_', path.relative_to(packet).as_posix())
            if path.is_file():
                self.assertNotIn('__PKT_', path.read_text(), path)
        self.assertTrue((packet / 'install' / 'twelfth-artifact-install.mjs').is_file())

    def test_startup_readback_expects_the_public_mode_the_loaded_configuration_sets(self):
        source = (self.render() / 'systemd' / 'S7-startup-readback.mjs').read_text()
        self.assertNotRegex(source, r'publicMode,\s*false')
        self.assertIn('assert.equal(agentReady[0].publicMode, configuration.publicMode, "TWELFTH_STARTUP_PUBLIC_MODE_CHANGED");', source)

    def run_readiness(self, packet, *arguments):
        return subprocess.run(['node', str(packet / 'systemd' / 'verify-startup-readiness-fixtures.mjs'), *arguments], capture_output=True, text=True, check=False)

    def startup_journal(self, ready_ms):
        directory = self.root / ('journal-' + str(ready_ms))
        directory.mkdir()
        start = 1793200000000000
        rows = [
            {'__REALTIME_TIMESTAMP': str(start), 'MESSAGE': json.dumps({'event': 'pair.child_spawned', 'name': 'worker'})},
            {'__REALTIME_TIMESTAMP': str(start + 40000), 'MESSAGE': json.dumps({'event': 'pair.child_spawned', 'name': 'agent'})},
            {'__REALTIME_TIMESTAMP': str(start + ready_ms * 1000), 'MESSAGE': json.dumps({'component': 'agent-service', 'event': 'service.ready'})},
            {'__REALTIME_TIMESTAMP': str(start + ready_ms * 1000 + 50000), 'MESSAGE': json.dumps({'component': 'execution-worker', 'event': 'service.ready'})},
        ]
        path = directory / 'journal.jsonl'
        path.write_text(''.join(json.dumps(row) + '\n' for row in rows))
        return str(path)

    def test_startup_readback_refuses_a_start_slower_than_the_budget(self):
        packet = self.render()
        fixtures = self.run_readiness(packet)
        self.assertEqual(fixtures.returncode, 0, fixtures.stdout + fixtures.stderr)
        self.assertIn('STARTUP_READINESS_FIXTURES_PASSED 6 budgetMs=15000', fixtures.stdout)
        quick = self.run_readiness(packet, self.startup_journal(9000))
        self.assertEqual(quick.returncode, 0, quick.stderr)
        self.assertEqual(json.loads(quick.stdout), {'startupReadyMs': 9050, 'startupReadyBudgetMs': 15000})
        for ready_ms in (29350, 35000, 55000):
            slow = self.run_readiness(packet, self.startup_journal(ready_ms))
            self.assertNotEqual(slow.returncode, 0)
            self.assertIn('TWELFTH_STARTUP_READY_TOO_SLOW:' + str(ready_ms + 50), slow.stderr)

    def test_startup_budget_leaves_the_worker_wait_a_margin(self):
        worker = lambda wait: 'const DEFAULT_STARTUP_WAIT_TIMEOUT_MS = ' + wait + ';\n'
        self.assertEqual(packet_maker.startup_ready_budget(INSTANCE, worker('105_000')), 90000)
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_STARTUP_BUDGET_LEAVES_NO_MARGIN budgetMs=90000 marginMs=15000 workerWaitMs=45000'):
            packet_maker.startup_ready_budget(INSTANCE, worker('45_000'))
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_WORKER_STARTUP_WAIT_NOT_READABLE'):
            packet_maker.startup_ready_budget(INSTANCE, 'const STARTUP_WAIT = 45_000;\n')
        for key, invalid in (('startupReadyBudgetSeconds', None), ('startupReadyBudgetSeconds', 0), ('startupReadyMarginSeconds', -1), ('startupReadyMarginSeconds', 1.5), ('startupReadyBudgetSeconds', '30')):
            with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_STARTUP_BUDGET_INVALID'):
                packet_maker.startup_ready_budget({**INSTANCE, key: invalid}, worker('105_000'))

    def test_a_missing_parameter_is_refused(self):
        parameters = dict(TWELFTH)
        del parameters['COMMIT']
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_PARAMETER_MISSING COMMIT'):
            packet_maker.render(self.root / 'packet', parameters)

    def test_the_label_comes_from_the_commit_so_it_never_runs_out(self):
        commit = '43d847670fd6' + '0' * 28
        self.assertEqual(packet_maker.release_label(commit), 'c43d847670fd6')
        self.assertEqual(packet_maker.retry_label('c43d847670fd6'), 'c43d847670fd6r2')
        self.assertEqual(packet_maker.retry_label('c43d847670fd6r2'), 'c43d847670fd6r3')
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_COMMIT_INVALID'):
            packet_maker.release_label('HEAD')
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_LABEL_NOT_DERIVABLE'):
            packet_maker.retry_label('hotfix')

    def test_a_release_after_ninetyninth_still_gets_a_label(self):
        derived = packet_maker.interpret_discovery(production_facts(running='ninetyninth'), INSTANCE, 'c43d847670fd6')
        self.assertEqual((derived['LABEL'], derived['OLD_LABEL']), ('c43d847670fd6', 'ninetyninth'))
        after = packet_maker.interpret_discovery(production_facts(running='c43d847670fd6'), INSTANCE, 'c90b48bc14a01')
        self.assertEqual((after['LABEL'], after['OLD_LABEL']), ('c90b48bc14a01', 'c43d847670fd6'))
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_LABEL_INVALID'):
            packet_maker.interpret_discovery(production_facts(running='c43d847670fd6'), INSTANCE, 'c43d847670fd6')

    def test_discovery_derives_the_running_release(self):
        derived = packet_maker.interpret_discovery(production_facts(), INSTANCE)
        self.assertEqual(derived['OLD_LABEL'], 'eleventh')
        for key in ('OLD_PREFIX', 'OLD_OPERATIONS', 'OLD_QUALIFICATION', 'ORIGINAL_CONTEXT_WINDOW', 'ORIGINAL_MAX_TOKENS', 'ORIGINAL_PUBLIC_FETCH_BYTES'):
            self.assertEqual(derived[key], TWELFTH[key], key)

    def test_discovery_accepts_a_production_config_whose_static_root_was_already_removed(self):
        derived = packet_maker.interpret_discovery(production_facts(staticRoot=None), INSTANCE)
        self.assertEqual(derived['OLD_PREFIX'], TWELFTH['OLD_PREFIX'])

    def test_discovery_refuses_a_production_state_the_template_does_not_fit(self):
        cases = [
            ({'active': 'failed'}, 'PACKET_SERVICE_NOT_ACTIVE'),
            ({'staticRoot': '/opt/himawari/releases/2026-10-20-tenth/share/control-center'}, 'PACKET_STATIC_ROOT_NOT_RUNNING_RELEASE'),
            ({'budgetsPresent': True}, 'PACKET_CONFIG_BUDGETS_PRESENT'),
            ({'model': None, 'modelCount': 0}, 'PACKET_CONFIG_MODEL_LIMITS_NOT_READABLE'),
            ({'newPathsExist': ['/opt/himawari/releases/2026-10-26-twelfth']}, 'PACKET_TARGET_PATHS_EXIST'),
            ({'execStart': ['ExecStart=/usr/bin/node /srv/other.mjs']}, 'PACKET_RUNNING_UNIT_NOT_RECOGNIZED'),
        ]
        cases += [
            ({'machine': 'riscv64'}, 'PACKET_ARCHITECTURE_UNSUPPORTED'),
            ({'serviceUid': None}, 'PACKET_SERVICE_ACCOUNT_NOT_READABLE'),
            ({'serviceGid': 0}, 'PACKET_SERVICE_ACCOUNT_NOT_READABLE'),
            ({'nodeSha256': 'abc'}, 'PACKET_NODE_DIGEST_NOT_READABLE'),
            ({'hostname': ''}, 'PACKET_HOSTNAME_NOT_READABLE'),
        ]
        for changes, code in cases:
            with self.subTest(code=code), self.assertRaisesRegex(packet_maker.PacketError, code):
                packet_maker.interpret_discovery(production_facts(**changes), INSTANCE)

    def test_a_label_an_earlier_attempt_left_behind_is_skipped(self):
        asked = []

        def discover(instance, label, date):
            asked.append(label)
            taken = ['/opt/himawari/releases/' + date + '-' + label] if label == 'c43d847670fd6' else []
            return production_facts(newPathsExist=taken)

        with unittest.mock.patch.object(packet_maker, 'discover', discover):
            derived = packet_maker.free_label(INSTANCE, '2026-10-26', 'c43d847670fd6')
        self.assertEqual(asked, ['c43d847670fd6', 'c43d847670fd6r2'])
        self.assertEqual(derived['LABEL'], 'c43d847670fd6r2')
        self.assertEqual(derived['OLD_LABEL'], 'eleventh')

    def test_a_free_label_is_used_as_derived(self):
        with unittest.mock.patch.object(packet_maker, 'discover', lambda instance, label, date: production_facts()):
            self.assertEqual(packet_maker.free_label(INSTANCE, '2026-10-26', 'twelfth')['LABEL'], 'twelfth')

    def test_machine_facts_come_from_the_target_not_the_instance_file(self):
        for key in ('serviceUid', 'serviceGid'):
            self.assertNotIn(key, INSTANCE['fixedByTemplate'])
        self.assertNotIn('address', INSTANCE['host'])
        arm = production_facts(hostname='tokyo-a1', machine='aarch64', serviceUid=1001, serviceGid=1002, nodeSha256='a' * 64)
        derived = packet_maker.interpret_discovery(arm, INSTANCE)
        self.assertEqual({key: derived[key] for key in ('HOSTNAME', 'NODE_ARCH', 'SERVICE_UID', 'SERVICE_GID', 'NODE_SHA256')}, {'HOSTNAME': 'tokyo-a1', 'NODE_ARCH': 'arm64', 'SERVICE_UID': 1001, 'SERVICE_GID': 1002, 'NODE_SHA256': 'a' * 64})

    def test_the_target_address_comes_from_the_command_line_or_the_environment(self):
        with unittest.mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop('HIMAWARI_PACKET_HOST', None)
            with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_HOST_UNKNOWN'):
                packet_maker.load_instance('andy-production')
            self.assertEqual(packet_maker.load_instance('andy-production', '203.0.113.7')['host']['address'], '203.0.113.7')
            os.environ['HIMAWARI_PACKET_HOST'] = '198.51.100.9'
            self.assertEqual(packet_maker.load_instance('andy-production')['host']['address'], '198.51.100.9')
            self.assertEqual(packet_maker.load_instance('andy-production', '203.0.113.7')['host']['address'], '203.0.113.7')
            with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_HOST_UNKNOWN'):
                packet_maker.load_instance('andy-production', 'root@host; rm -rf /')

    def test_fd_pins_follow_the_target_architecture(self):
        x64, arm = packet_maker.fd_parameters('x64'), packet_maker.fd_parameters('arm64')
        self.assertEqual(x64, {key: TWELFTH[key] for key in ('FD_TRIPLE', 'FD_ARCHIVE_SHA256', 'FD_BINARY_SHA256')})
        self.assertEqual(arm['FD_TRIPLE'], 'aarch64-unknown-linux-musl')
        self.assertNotEqual(arm['FD_ARCHIVE_SHA256'], x64['FD_ARCHIVE_SHA256'])
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_FD_NOT_PINNED'):
            packet_maker.fd_parameters('riscv64')


    def test_a_unit_written_by_first_install_is_recognized(self):
        prefix = '/opt/himawari/releases/2026-11-25-0a1b2c3d'
        facts = production_facts(
            execStart=['ExecStart=/opt/himawari/node/bin/node --no-global-search-paths /opt/himawari/operations/first-install/pair-supervisor.mjs --prefix ' + prefix + ' --config /etc/himawari/config.json --worker-token-file /var/lib/himawari/state/secrets/worker-token.json'],
            staticRoot=prefix + '/share/control-center',
        )
        derived = packet_maker.interpret_discovery(facts, INSTANCE, 'twelfth')
        self.assertEqual((derived['OLD_LABEL'], derived['OLD_PREFIX'], derived['OLD_OPERATIONS']), ('firstinstall', prefix, '/opt/himawari/operations/first-install'))

    def test_an_expected_hostname_pinned_in_the_instance_is_still_enforced(self):
        pinned = {**INSTANCE, 'host': {**INSTANCE['host'], 'expectedHostname': 'hermes-home'}}
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_HOST_UNEXPECTED'):
            packet_maker.interpret_discovery(production_facts(), pinned)

    def test_a_commit_label_renders_a_packet_that_passes_its_consistency_check(self):
        packet = self.render(LABEL='c43d847670fd6')
        packet_maker.regenerate_hashes(packet)
        problems = self.consistency_problems(packet)
        self.assertEqual([problem for problem in problems if not problem.startswith('CANDIDATE_ARCHIVE_MISSING')], [])

    def test_a_commit_label_is_found_again_in_the_rendered_npm_observer(self):
        for label in ('c86f877cf15fc', 'c86f877cf15fcr2', 'ninetyeighth'):
            packet = self.render(LABEL=label)
            self.assertEqual(packet_maker.npm_observer_label(packet), label)

    def test_every_script_that_reads_a_label_back_accepts_every_label_make_packet_gives(self):
        label = packet_maker.retry_label(packet_maker.release_label('86f877cf15fc' + '0' * 28))
        self.assertRegex(label, '^' + packet_maker.LABEL_SHAPE.pattern + '$')
        here = Path(packet_maker.__file__).parent
        readers = []
        for path in sorted(here.glob('*.py')):
            if path.name.startswith('test_'):
                continue
            for pattern in re.findall(r"r?'(--approved-\([^']*\)-[a-z0-9-]+)'", path.read_text()):
                readers.append((path.name, pattern))
        self.assertTrue(readers)
        for name, pattern in readers:
            flag = re.sub(r'\(.*\)', label, pattern, count=1)
            with self.subTest(script=name, pattern=pattern):
                self.assertIsNotNone(re.search(pattern, flag))

    def test_regenerated_hashes_satisfy_the_packet_consistency_check(self):
        packet = self.render()
        (packet / 'systemd' / 'S2-stop-and-inspect.py').write_text((packet / 'systemd' / 'S2-stop-and-inspect.py').read_text() + '\n')
        packet_maker.regenerate_hashes(packet)
        problems = self.consistency_problems(packet)
        self.assertEqual([problem for problem in problems if not problem.startswith('CANDIDATE_ARCHIVE_MISSING')], [])

    def test_the_packet_runs_no_web_walkthrough(self):
        maker = Path(packet_maker.__file__).read_text()
        builder = sorted(path.name for path in (Path(packet_maker.__file__).parent / 'hermes').iterdir())
        self.assertNotRegex(maker, r'(?i)walkthrough|browser-acceptance')
        self.assertFalse([name for name in builder if 'walkthrough' in name])

    def test_old_config_digest_is_set_and_reset_in_both_holders(self):
        packet = self.render()
        packet_maker.set_old_config(packet, 'e' * 64)
        for holder in packet_maker.OLD_CONFIG_HOLDERS:
            self.assertIn("OLD_CONFIG_SHA = '" + 'e' * 64 + "'\n", (packet / holder).read_text())
        packet_maker.set_old_config(packet, None)
        for holder in packet_maker.OLD_CONFIG_HOLDERS:
            self.assertEqual((packet / holder).read_text().count(packet_maker.OLD_CONFIG_PENDING + '\n'), 1)

    def test_candidate_values_fill_every_pending_draft_field(self):
        packet = self.render()
        materials = self.root / 'materials'
        materials.mkdir()
        (materials / ('linux-x64-abi127-' + TWELFTH_COMMIT + '-1-1.tar.gz')).write_bytes(b'archive')
        (materials / 'context.json').write_text(json.dumps({'testedSha': TWELFTH_COMMIT}))
        (materials / TWELFTH['BUNDLE_NAME']).write_bytes(b'bundle')
        (materials / 'source-build-inputs.json').write_text(json.dumps({'passed': True, 'sourceHead': TWELFTH_COMMIT, 'sourceTreeDigestBefore': 'a' * 64, 'sourceTreeDigestAfter': 'a' * 64, 'sourceWritesPerformed': False, 'permissionChangesPerformed': False, 'records': [{'mode': 0o644}, {'mode': 0o755}]}))
        packet_maker.fill_draft(packet, packet_maker.candidate_values(packet, TWELFTH_COMMIT, materials))
        draft = json.loads((packet / 'inputs' / 'bindings.draft.json').read_text())
        self.assertNotIn('PENDING:', json.dumps(draft))
        self.assertEqual(draft['candidate']['testedCommit'], TWELFTH_COMMIT)
        self.assertEqual(draft['installationInputs']['sourceModeCounts'], {'0644': 1, '0755': 1})

    def consistency_problems(self, packet):
        child = subprocess.run([sys.executable, '-I', str(packet / 'inputs' / 'check-packet-consistency.py'), str(packet)], capture_output=True, text=True, check=False)
        return json.loads(child.stdout)['problems']


class DerivedExpectationsTest(RenderedPacket):
    TAG = '[PG-2]'

    def setUp(self):
        super().setUp()
        patcher = unittest.mock.patch.object(packet_maker, 'check_migration_replay')
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_schema_comes_from_production_and_the_commit(self):
        self.assertEqual(packet_maker.target_schema(TWELFTH_COMMIT), 56)
        derived = packet_maker.schema_parameters({'COMMIT': TWELFTH_COMMIT, 'TARGET_SCHEMA': 56}, {'schema': {'current': 56, 'minimumWriter': 56}})
        self.assertEqual(derived, {'CURRENT_SCHEMA': 56, 'PREVIOUS_SCHEMA': 55, 'MIGRATION_LEDGER': '[]'})
        packet = self.render(**derived)
        draft = (packet / 'inputs' / 'bindings.draft.json').read_text()
        self.assertIn('"recovery56Id": "twelfth-20261026-raw-schema56"', draft)
        self.assertIn('"targetSchema": 56', draft)
        self.assertIn('s3-copy-after56.json', (packet / 'maintenance' / 'run-maintenance.mjs').read_text())

    def test_a_newer_commit_plans_the_migration_from_the_engine(self):
        self.assertEqual(packet_maker.target_schema(MEMORY_PAGE_COMMIT), 57)
        derived = packet_maker.schema_parameters({'COMMIT': MEMORY_PAGE_COMMIT, 'TARGET_SCHEMA': 57}, {'schema': {'current': 56, 'minimumWriter': 56}})
        self.assertEqual(json.loads(derived['MIGRATION_LEDGER']), [{'sequence': 57, 'name': 'memory_page', 'phase': 'expand'}])
        two = packet_maker.schema_parameters({'COMMIT': MEMORY_PAGE_COMMIT, 'TARGET_SCHEMA': 57}, {'schema': {'current': 54, 'minimumWriter': 54}})
        self.assertEqual([row['sequence'] for row in json.loads(two['MIGRATION_LEDGER'])], [55, 56, 57])
        packet = self.render(COMMIT=MEMORY_PAGE_COMMIT, TARGET_SCHEMA=57, **derived)
        common = (packet / 'maintenance' / 'maintenance-common.mjs').read_text()
        self.assertIn('export const currentSchema = 56;', common)
        self.assertIn('export const targetSchema = 57;', common)
        self.assertIn('[{"sequence":57,"name":"memory_page","phase":"expand"}].map', common)
        maintenance = (packet / 'maintenance' / 'run-maintenance.mjs').read_text()
        for expected in ('s3-copy-after56.json', 's7-config-apply-after57.json', '"s7-migrate" + targetSchema'):
            self.assertIn(expected, maintenance)
        self.assertIn('[50, 51, 55, 56, 56, 57].includes(currentSchema)', (packet / 'maintenance' / 'raw-copy-recovery.mjs').read_text())
        readback = (packet / 'systemd' / 'S7-switch-start-readback.py').read_text()
        self.assertIn("for value, schema in [(state, 56), (upgraded_state, 57)]:", readback)
        self.assertIn('"targetSchema": 57', (packet / 'inputs' / 'bindings.draft.json').read_text())

    def test_a_migration_that_rewrites_preserved_history_is_refused_before_any_build(self):
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_MIGRATION_TOUCHES_PRESERVED_TABLES 0030_run_model_selection.sql runs'):
            packet_maker.schema_parameters({'COMMIT': MEMORY_PAGE_COMMIT, 'TARGET_SCHEMA': 30}, {'schema': {'current': 29, 'minimumWriter': 29}})

    def test_the_owner_lost_rebuild_that_copies_every_row_back_is_allowed_and_anything_else_is_not(self):
        sql = (packet_maker.REPO / packet_maker.MIGRATIONS / '0083_model_invocation_owner_lost.sql').read_text()
        tables = ['model_budget_allocations', 'model_invocation_identities']
        name = '0083_model_invocation_owner_lost.sql'
        self.assertEqual(packet_maker.rebuilds_keeping_rows(name, sql, tables), tables)
        self.assertEqual(packet_maker.rebuilds_keeping_rows('0099_other.sql', sql, tables), [])
        self.assertEqual(packet_maker.rebuilds_keeping_rows(name, sql + '\nDELETE FROM model_budget_allocations;', tables), [])
        self.assertEqual(packet_maker.rebuilds_keeping_rows(name, sql + '\nDROP TABLE model_budget_allocations;', tables), [])
        self.assertEqual(packet_maker.rebuilds_keeping_rows(name, '-- ' + sql, tables), [])
        self.assertEqual(packet_maker.rebuilds_keeping_rows(name, sql + '\nUPDATE saved_model_budget_allocations SET id = id;', tables), [])
        self.assertEqual(packet_maker.rebuilds_keeping_rows(name, sql.replace('INSERT INTO model_invocation_identities SELECT * FROM saved_model_invocation_identities;', ''), tables), [])

    def test_the_owner_lost_rebuild_is_allowed_through_the_migration_ledger_as_the_packet_maker_reads_it_from_git(self):
        self.assertEqual(packet_maker.migration_ledger('HEAD', 82, 83), [{'sequence': 83, 'name': 'model_invocation_owner_lost', 'phase': 'expand'}])

    def test_the_thread_origin_backfill_is_allowed_only_with_its_exact_text_and_the_ignored_history_column(self):
        name = '20261115045512_thread_origin.sql'
        sql = packet_maker.git('show', 'HEAD:' + packet_maker.MIGRATIONS + '/' + name)
        self.assertEqual(packet_maker.added_column_backfills(name, sql, ['threads']), ['threads'])
        self.assertEqual(packet_maker.added_column_backfills(name, sql + '\nDELETE FROM threads;', ['threads']), [])
        self.assertEqual(packet_maker.added_column_backfills('other.sql', sql, ['threads']), [])
        self.assertEqual(packet_maker.added_column_backfills(name, sql, ['messages']), [])
        self.assertEqual(packet_maker.history_ignored_columns(), {'thread_origin': {'threads': ('origin',)}, 'run_answer_visible': {'runs': ('answer_visible',)}, 'run_handover_pause': {'run_coordination_checkpoints': ('handover_pause_json',)}})
        with unittest.mock.patch.dict(packet_maker.ADDED_COLUMN_BACKFILLS, {'0099_old_style.sql': (hashlib.sha256(sql.strip().encode()).hexdigest(), {'threads': 'origin'})}):
            with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_ADDED_COLUMN_BACKFILL_NAME_INVALID'):
                packet_maker.added_column_backfills('0099_old_style.sql', sql, ['threads'])

    def test_I261210_2nm3_the_run_answer_visible_column_is_allowed_only_with_its_exact_text_and_the_ignored_history_column(self):
        name = '20261210004401_run_answer_visible.sql'
        sql = packet_maker.git('show', 'HEAD:' + packet_maker.MIGRATIONS + '/' + name)
        self.assertEqual(packet_maker.added_column_backfills(name, sql, ['runs']), ['runs'])
        self.assertEqual(packet_maker.added_column_backfills(name, sql + '\nUPDATE runs SET status = 1;', ['runs']), [])
        self.assertEqual(packet_maker.added_column_backfills(name, sql, ['threads']), [])
        position = packet_maker.target_migration_ids('HEAD').index('20261210004401') + 1
        self.assertEqual(packet_maker.migration_ledger('HEAD', position - 1, position), [{'sequence': position, 'name': 'run_answer_visible', 'phase': 'expand'}])

    def test_I261214_dt9k_the_memory_batch_budget_rebuild_keeps_every_account_row_and_anything_else_is_refused(self):
        name = '20261214040056_memory_batch_budget.sql'
        sql = (packet_maker.REPO / packet_maker.MIGRATIONS / name).read_text()
        tables = ['model_budget_accounts']
        self.assertEqual(packet_maker.rebuilds_keeping_rows(name, sql, tables), tables)
        self.assertEqual(packet_maker.rebuilds_keeping_rows('0099_other.sql', sql, tables), [])
        self.assertEqual(packet_maker.rebuilds_keeping_rows(name, sql + '\nDELETE FROM model_budget_accounts;', tables), [])
        self.assertEqual(packet_maker.rebuilds_keeping_rows(name, sql.replace('INSERT INTO model_budget_accounts SELECT * FROM saved_model_budget_accounts;', ''), tables), [])

    def test_I261217_4lui_the_round_title_budget_rebuild_keeps_every_account_row_and_anything_else_is_refused(self):
        name = '20261217114721_round_title_budget.sql'
        sql = (packet_maker.REPO / packet_maker.MIGRATIONS / name).read_text()
        tables = ['model_budget_accounts']
        self.assertEqual(packet_maker.rebuilds_keeping_rows(name, sql, tables), tables)
        self.assertEqual(packet_maker.rebuilds_keeping_rows(name, sql + '\nUPDATE model_budget_accounts SET status = 1;', tables), [])
        self.assertEqual(packet_maker.rebuilds_keeping_rows(name, sql.replace('INSERT INTO model_budget_accounts SELECT * FROM saved_model_budget_accounts;', ''), tables), [])

    def test_I261210_2nm3_every_migration_applied_after_the_preserved_table_check_existed_can_be_packed(self):
        applied_before_the_check = {'0007', '0015', '0018', '0022', '0024', '0025', '0026', '0029', '0030', '0032', '0033', '0040', '0043', '0049', '0051', '20261124212416'}
        identifiers = packet_maker.target_migration_ids('HEAD')
        refused = []
        for position, identifier in enumerate(identifiers, start=1):
            if identifier in applied_before_the_check:
                continue
            try:
                packet_maker.migration_ledger('HEAD', position - 1, position)
            except packet_maker.PacketError as error:
                refused.append(str(error))
        self.assertEqual(refused, [])

    def test_history_fixtures_pass_in_a_packet_whose_ledger_applies_thread_origin(self):
        ledger = json.dumps([{'sequence': 57, 'id': '20261115045512', 'name': 'thread_origin', 'phase': 'expand'}], separators=(',', ':'))
        for packet in (self.render(MIGRATION_LEDGER=ledger, TARGET_SCHEMA=57), self.render()):
            scratch = self.root / ('fixture-temp-' + packet.name)
            scratch.mkdir()
            result = subprocess.run([shutil.which('node'), str(packet / 'maintenance' / 'verify-fixtures.mjs')], capture_output=True, text=True, cwd=HERE.parents[1], env={**os.environ, 'HIMAWARI_TEST_TEMP_ROOT': str(scratch)}, check=False)
            self.assertEqual(result.returncode, 0, result.stderr[-2000:])
            self.assertTrue(json.loads(result.stdout.strip().splitlines()[-1])['passed'])

    def test_the_instance_file_cannot_switch_history_comparison_off(self):
        self.assertNotIn('historyComparison', INSTANCE)
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_HISTORY_COMPARISON_SWITCH_REMOVED'):
            packet_maker.base_parameters({**INSTANCE, 'historyComparison': {'mode': 'off'}}, TWELFTH_COMMIT, '2026-11-15', {'LABEL': 'thirtieth'})

    def test_andy_production_rolls_a_failed_deploy_back_and_keep_stays_available(self):
        self.assertEqual(packet_maker.deploy_failure_choice(INSTANCE), 'rollback')
        self.assertEqual(packet_maker.deploy_failure_choice({}), 'rollback')
        self.assertEqual(packet_maker.deploy_failure_choice({'onDeployFailure': 'keep'}), 'keep')
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_ON_DEPLOY_FAILURE_INVALID'):
            packet_maker.deploy_failure_choice({'onDeployFailure': 'ignore'})

    def test_material_cache_settings_come_from_the_instance_file(self):
        self.assertEqual(json.loads(packet_maker.material_cache(INSTANCE)), INSTANCE['materialCache'])
        self.assertEqual(json.loads(packet_maker.material_cache({'materialCache': {'minBytes': 5, 'maxBytes': 9}})), {'minBytes': 5, 'maxBytes': 9})
        self.assertIsNone(json.loads(packet_maker.material_cache({})))
        for broken in ({'minBytes': 0, 'maxBytes': 9}, {'minBytes': 10, 'maxBytes': 9}, {'minBytes': '1', 'maxBytes': 9}, {'minBytes': 1}, {'minBytes': 1, 'maxBytes': 9, 'path': '/tmp'}, 'on'):
            with self.subTest(broken=broken), self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_MATERIAL_CACHE_INVALID'):
                packet_maker.material_cache({'materialCache': broken})

    def test_history_is_compared_only_while_the_service_is_stopped(self):
        packet = self.render()
        runner = (packet / 'maintenance' / 'run-maintenance.mjs').read_text()
        common = (packet / 'maintenance' / 'maintenance-common.mjs').read_text()
        for gone in ('compareHistoryRows', 'verifyHistoryAgainstRecoveryPoint', 'startupRecoveryColumns', 'historyComparison', 'HISTORY_COMPARISON'):
            self.assertNotIn(gone, runner + common)
        for gone in ('S7_DB_STATUS', 'S8_READBACK', 's8-database-readback'):
            self.assertNotIn(gone, runner)
        switch = (packet / 'systemd' / 'S7-switch-start-readback.py').read_text()
        self.assertIn("if upgraded_state['history'] != state['history']:", switch)
        self.assertNotIn('history_comparison', switch)
        restore = runner[runner.index('const reference = retained.reference;'):]
        self.assertTrue(restore.splitlines()[1].strip().startswith('verifyHistoryUnchanged(reference, state)'))

    def test_a_schema_the_template_cannot_reach_is_refused_before_any_build(self):
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_COMMIT_OLDER_THAN_PRODUCTION_SCHEMA'):
            packet_maker.schema_parameters({'COMMIT': TWELFTH_COMMIT, 'TARGET_SCHEMA': 56}, {'schema': {'current': 57, 'minimumWriter': 57}})
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_S0_SCHEMA_INVALID'):
            packet_maker.schema_parameters({'COMMIT': TWELFTH_COMMIT, 'TARGET_SCHEMA': 56}, {'schema': {'current': 56, 'minimumWriter': 57}})
        for floor in (0, None, '56'):
            with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_S0_SCHEMA_INVALID'):
                packet_maker.schema_parameters({'COMMIT': TWELFTH_COMMIT, 'TARGET_SCHEMA': 56}, {'schema': {'current': 56, 'minimumWriter': floor}})
        derived = packet_maker.schema_parameters({'COMMIT': TWELFTH_COMMIT, 'TARGET_SCHEMA': 56}, {'schema': {'current': 56, 'minimumWriter': 50}})
        self.assertEqual(derived['CURRENT_SCHEMA'], 56)

    def test_twelfth_incident_hand_kept_original_public_fetch_is_reproduced(self):
        stale = self.render(ORIGINAL_PUBLIC_FETCH_BYTES=32768)
        with self.assertRaisesRegex(RuntimeError, 'TWELFTH_SWITCH_ORIGINAL_PUBLIC_FETCH_CHANGED'):
            static_root_configuration(stale)(production_config(TWELFTH['OLD_PREFIX'], 102400))

    def test_config_expectations_follow_what_production_has(self):
        for public_fetch in (32768, 102400):
            with self.subTest(public_fetch=public_fetch):
                derived = packet_maker.interpret_discovery(production_facts(public_fetch=public_fetch), INSTANCE)
                packet = self.render(**{key: derived[key] for key in packet_maker.DISCOVERED_KEYS})
                switched = static_root_configuration(packet)(production_config(TWELFTH['OLD_PREFIX'], public_fetch))
                self.assertEqual(switched['runPolicy']['publicFetch']['maximumBytes'], INSTANCE['configTargets']['publicFetchMaximumBytes'])
                self.assertNotIn('staticRoot', switched['http'])
                without_static_root = production_config(TWELFTH['OLD_PREFIX'], public_fetch)
                del without_static_root['http']['staticRoot']
                self.assertEqual(static_root_configuration(packet)(without_static_root), switched)
                fixtures = subprocess.run([sys.executable, '-I', str(packet / 'systemd' / 'verify-switch-config-fixtures.py'), shutil.which('node')], capture_output=True, text=True, check=False)
                self.assertEqual(fixtures.returncode, 0, fixtures.stdout + fixtures.stderr)

    def test_the_switch_retires_the_capability_manifest_and_starts_without_a_prepare_step(self):
        packet = self.render()
        source = (packet / 'systemd' / 'S7-switch-start-readback.py').read_text()
        self.assertIn("expected.pop('capabilityDeployment', None)", source)
        self.assertIn("or switched['ExecStartPre'] or", source)
        for removed in ('catalog_report_changed', 'catalog_not_strict', 'new_refs', 'qualification', 'cloud-protected-prepare'):
            self.assertNotIn(removed, source)
        fixtures = subprocess.run([sys.executable, '-I', str(packet / 'systemd' / 'verify-switch-config-fixtures.py'), shutil.which('node')], capture_output=True, text=True, check=False)
        self.assertEqual(fixtures.returncode, 0, fixtures.stdout + fixtures.stderr)
        self.assertNotIn('SWITCH_CATALOG_FIXTURES_PASSED', fixtures.stdout)

    def test_adr_0351_the_switch_moves_the_service_from_the_port_to_the_socket_the_door_forwards_to(self):
        socket_path = INSTANCE['door']['socket']
        packet = self.render(TARGET_HTTP_SOCKET_JSON=json.dumps(socket_path))
        original = production_config(TWELFTH['OLD_PREFIX'], TWELFTH['ORIGINAL_PUBLIC_FETCH_BYTES'])
        original['http'].update(listenHost='127.0.0.1', listenPort=8400)
        switched = static_root_configuration(packet)(original)
        self.assertEqual(socket_path, switched['http']['listenSocketPath'])
        self.assertNotIn('listenPort', switched['http'])
        self.assertNotIn('listenHost', switched['http'])
        fixtures = subprocess.run([sys.executable, '-I', str(packet / 'systemd' / 'verify-switch-config-fixtures.py'), shutil.which('node')], capture_output=True, text=True, check=False)
        self.assertEqual(fixtures.returncode, 0, fixtures.stdout + fixtures.stderr)
        scratch = self.root / 'fixture-temp-door-socket'
        scratch.mkdir()
        result = subprocess.run([shutil.which('node'), str(packet / 'maintenance' / 'verify-fixtures.mjs')], capture_output=True, text=True, cwd=HERE.parents[1], env={**os.environ, 'HIMAWARI_TEST_TEMP_ROOT': str(scratch)}, check=False)
        self.assertEqual(result.returncode, 0, result.stderr[-2000:])

    def test_adr_0351_each_release_gets_its_own_runtime_directory_so_two_releases_can_run_side_by_side(self):
        runtime = '/var/lib/himawari/state/runtime/twelfth-20261026'
        packet = self.render(TARGET_HTTP_SOCKET_JSON=json.dumps(INSTANCE['door']['socket']), TARGET_RUNTIME_DIRECTORY_JSON=json.dumps(runtime))
        original = production_config(TWELFTH['OLD_PREFIX'], TWELFTH['ORIGINAL_PUBLIC_FETCH_BYTES'])
        original['http'].update(listenHost='127.0.0.1', listenPort=8400)
        self.assertEqual(runtime, static_root_configuration(packet)(original)['runtimeDirectory'])
        fixtures = subprocess.run([sys.executable, '-I', str(packet / 'systemd' / 'verify-switch-config-fixtures.py'), shutil.which('node')], capture_output=True, text=True, check=False)
        self.assertEqual(fixtures.returncode, 0, fixtures.stdout + fixtures.stderr)
        scratch = self.root / 'fixture-temp-runtime-directory'
        scratch.mkdir()
        result = subprocess.run([shutil.which('node'), str(packet / 'maintenance' / 'verify-fixtures.mjs')], capture_output=True, text=True, cwd=HERE.parents[1], env={**os.environ, 'HIMAWARI_TEST_TEMP_ROOT': str(scratch)}, check=False)
        self.assertEqual(result.returncode, 0, result.stderr[-2000:])
        self.assertIsNone(json.loads(TWELFTH['TARGET_RUNTIME_DIRECTORY_JSON']))

    def test_I120_the_switch_compares_with_the_authority_read_at_the_stop_as_the_maintenance_steps_do(self):
        for name, parameters in (('upgrade', {}),):
            with self.subTest(render=name):
                packet = self.render(**parameters)
                source = (packet / 'systemd' / 'S7-switch-start-readback.py').read_text()
                self.assertEqual(source.count("binding['authority']"), 1, 'the frozen authority may only be read to derive the authority at the stop')
                self.assertIn("stopped_authority = authority_at_stop(binding['authority'], json_file(evidence / 's3-copy-before" + str(TWELFTH['CURRENT_SCHEMA']) + ".json', " + str(TWELFTH['SERVICE_UID']) + ", 0o600).get('authority'))", source)
                self.assertIn("('s3_copy51-result.json', 'S3_COPY51')", source)
                self.assertIn("(maintenance_reports['S3_COPY51'][0], 'before', 's3-copy-before" + str(TWELFTH['CURRENT_SCHEMA']) + ".json')", source)
                for expected in ("value['authority'] != stopped_authority", "preflight['catalog']['authority'] != stopped_authority", "startup['currentEpoch'] != stopped_authority['authorityEpoch'] or startup['currentFencingToken'] <= stopped_authority['fencingToken']"):
                    self.assertIn(expected, source)
                fixtures = subprocess.run([sys.executable, '-I', str(packet / 'systemd' / 'verify-switch-config-fixtures.py'), shutil.which('node')], capture_output=True, text=True, check=False)
                self.assertEqual(fixtures.returncode, 0, fixtures.stdout + fixtures.stderr)
                self.assertIn('SWITCH_STOPPED_AUTHORITY_FIXTURES_PASSED cases=11', fixtures.stdout)
        maintenance = (PACKET_TEMPLATE / 'maintenance/maintenance-common.mjs').read_text()
        self.assertIn('return { ...binding, authority: sameHolderSinceFreeze(observed, binding.authority, "__PKT_LABEL_UPPER___MAINTENANCE_STOPPED_AUTHORITY_CHANGED") };', maintenance)

    def test_p3_1_an_approved_embedding_switch_replaces_only_the_embedding_and_its_dimensions(self):
        target = {'ref': 'local-embedding', 'role': 'embedding', 'provider': 'local-onnx', 'model': 'jina-embeddings-v5-text-small-retrieval-int8', 'version': 'onnx-int8-v1', 'disclosure': 'local_only', 'secretRef': None, 'capabilities': ['embedding'], 'cost': {'input': 0, 'output': 0, 'cacheRead': 0, 'cacheWrite': 0}, 'dimensions': 1024, 'artifactSha256': 'd' * 64}
        packet = self.render(TARGET_EMBEDDING_JSON=packet_maker.embedding_target(target))
        original = production_config(TWELFTH['OLD_PREFIX'], TWELFTH['ORIGINAL_PUBLIC_FETCH_BYTES'], TWELFTH['ORIGINAL_CONTEXT_WINDOW'], TWELFTH['ORIGINAL_MAX_TOKENS'])
        original['modelDescriptors'].append({'ref': 'qwen-embedding', 'role': 'embedding', 'provider': 'vercel-ai-gateway', 'model': 'alibaba/qwen3-embedding-8b', 'dimensions': 4096, 'secretRef': 'vercel-gateway'})
        original['memory'] = {'adapter': 'mem0-oss', 'dimensions': 4096, 'minimumSimilarity': 0.6}
        original['runPolicy']['proactive'] = {'modelRef': 'deepseek-primary', 'memoryMinimumSimilarity': 0.45}
        switched = static_root_configuration(packet)(original)
        self.assertEqual(switched['modelDescriptors'][1], target)
        self.assertEqual(switched['modelDescriptors'][0]['ref'], 'deepseek-primary')
        self.assertEqual(switched['memory'], {'dimensions': 1024})
        self.assertEqual(switched['runPolicy']['proactive'], {'modelRef': 'deepseek-primary'})
        fixtures = subprocess.run([sys.executable, '-I', str(packet / 'systemd' / 'verify-switch-config-fixtures.py'), shutil.which('node')], capture_output=True, text=True, check=False)
        self.assertEqual(fixtures.returncode, 0, fixtures.stdout + fixtures.stderr)
        self.assertIn('cases=13', fixtures.stdout)
        without = copy.deepcopy(original)
        without['modelDescriptors'].pop()
        with self.assertRaisesRegex(RuntimeError, 'TWELFTH_SWITCH_ORIGINAL_EMBEDDING_DESCRIPTOR_CHANGED'):
            static_root_configuration(packet)(without)
        unchanged = static_root_configuration(self.render())(copy.deepcopy(original))
        self.assertEqual(unchanged['modelDescriptors'][1], original['modelDescriptors'][1])
        self.assertEqual(unchanged['memory'], {key: value for key, value in original['memory'].items() if key != 'adapter'})

    SPEECH_TARGET = {'adapter': 'dashscope-qwen-tts', 'magpieModelRef': 'deepseek-primary', 'provider': 'dashscope-intl', 'model': 'qwen3-tts-flash', 'voice': 'Serena', 'languageType': 'Chinese', 'firstAudioTimeoutMs': 1500, 'maximumCharacters': 600}

    def test_an_approved_speech_target_adds_only_the_speech_section(self):
        packet = self.render(TARGET_SPEECH_JSON=packet_maker.speech_target(self.SPEECH_TARGET))
        original = production_config(TWELFTH['OLD_PREFIX'], TWELFTH['ORIGINAL_PUBLIC_FETCH_BYTES'], TWELFTH['ORIGINAL_CONTEXT_WINDOW'], TWELFTH['ORIGINAL_MAX_TOKENS'])
        switched = static_root_configuration(packet)(copy.deepcopy(original))
        self.assertEqual(switched['speech'], self.SPEECH_TARGET)
        self.assertEqual({key: value for key, value in switched.items() if key not in ('speech', 'http', 'runPolicy', 'modelDescriptors')}, {key: value for key, value in original.items() if key not in ('http', 'runPolicy', 'modelDescriptors')})
        replaced = static_root_configuration(packet)({**copy.deepcopy(original), 'speech': {**self.SPEECH_TARGET, 'voice': 'Cherry'}})
        self.assertEqual(replaced['speech'], self.SPEECH_TARGET)
        fixtures = subprocess.run([sys.executable, '-I', str(packet / 'systemd' / 'verify-switch-config-fixtures.py'), shutil.which('node')], capture_output=True, text=True, check=False)
        self.assertEqual(fixtures.returncode, 0, fixtures.stdout + fixtures.stderr)
        self.assertNotIn('speech', static_root_configuration(self.render())(copy.deepcopy(original)))

    COMPUTERS_TARGET = {'browser': {'maxOutputBytes': 8388608, 'maxTextChars': 20000, 'responseReserveMs': 5000, 'stepImageQuality': 50, 'navigationTimeoutMs': 60000, 'actionTimeoutMs': 5000, 'settleMs': 500, 'handOver': {'waitSeconds': 600, 'controlSeconds': 600, 'warnSeconds': 60}}}

    def test_a_computers_target_turns_on_user_computers_and_the_browser_only(self):
        additions = json.loads(packet_maker.run_policy_target(self.COMPUTERS_TARGET))
        paths = json.loads((HERE.parent.parent / 'scripts/operations/computers/settings.json').read_text())['paths']
        self.assertEqual(additions, {'userComputers': {'socketPath': paths['socket'], 'projectModelSocketPath': paths['projectRelaySocket']}, 'browser': self.COMPUTERS_TARGET['browser']})
        packet = self.render(TARGET_RUN_POLICY_JSON=packet_maker.run_policy_target(self.COMPUTERS_TARGET))
        original = production_config(TWELFTH['OLD_PREFIX'], TWELFTH['ORIGINAL_PUBLIC_FETCH_BYTES'], TWELFTH['ORIGINAL_CONTEXT_WINDOW'], TWELFTH['ORIGINAL_MAX_TOKENS'])
        switched = static_root_configuration(packet)(copy.deepcopy(original))
        self.assertEqual(switched['runPolicy']['userComputers'], additions['userComputers'])
        self.assertEqual(switched['runPolicy']['browser'], additions['browser'])
        self.assertEqual({key: value for key, value in switched['runPolicy'].items() if key not in ('userComputers', 'browser', 'publicFetch')}, {key: value for key, value in original['runPolicy'].items() if key != 'publicFetch'})
        fixtures = subprocess.run([sys.executable, '-I', str(packet / 'systemd' / 'verify-switch-config-fixtures.py'), shutil.which('node')], capture_output=True, text=True, check=False)
        self.assertEqual(fixtures.returncode, 0, fixtures.stdout + fixtures.stderr)
        self.assertNotIn('userComputers', static_root_configuration(self.render())(copy.deepcopy(original))['runPolicy'])

    def test_a_computers_target_outside_the_supported_shape_is_refused(self):
        self.assertEqual(packet_maker.run_policy_target(None), '{}')
        browser = self.COMPUTERS_TARGET['browser']
        for candidate in (
            'computers', {}, {'browser': browser, 'socketPath': '/tmp/x'}, {'browser': {**browser, 'extra': 1}},
            {'browser': {key: value for key, value in browser.items() if key != 'maxTextChars'}},
            {'browser': {**browser, 'maxOutputBytes': -1}}, {'browser': {**browser, 'maxTextChars': 1.5}}, {'browser': {**browser, 'responseReserveMs': True}},
            {'browser': {key: value for key, value in browser.items() if key != 'stepImageQuality'}},
            {'browser': {key: value for key, value in browser.items() if key != 'handOver'}},
            {'browser': {**browser, 'handOver': {**browser['handOver'], 'warnSeconds': 600}}},
            {'browser': {**browser, 'handOver': {**browser['handOver'], 'waitSeconds': 0}}},
            {'browser': {**browser, 'handOver': {**browser['handOver'], 'extra': 1}}},
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_COMPUTERS_TARGET_INVALID'):
                packet_maker.run_policy_target(candidate)

    APP_CONNECTIONS_TARGET = [{'name': 'github', 'title': 'GitHub', 'serverUrl': 'https://api.githubcopilot.com/mcp/', 'clientId': 'Iv23fixture', 'clientSecret': {'ref': 'github-app-client', 'version': 'v1'}, 'trustsReadOnlyLabels': True}]
    APP_CONNECTION_SECRET = {'ref': 'github-app-client', 'version': 'v1', 'purpose': 'app-connection-client', 'scope': 'agent'}

    def test_an_app_connections_target_adds_the_connection_and_its_secret_reference_only(self):
        additions = json.loads(packet_maker.run_policy_target(self.COMPUTERS_TARGET, self.APP_CONNECTIONS_TARGET))
        self.assertEqual(additions['appConnections'], [{'name': 'github', 'title': 'GitHub', 'serverUrl': 'https://api.githubcopilot.com/mcp/', 'clientId': 'Iv23fixture', 'clientSecretRef': 'github-app-client', 'trustsReadOnlyLabels': True}])
        self.assertEqual(set(additions), {'userComputers', 'browser', 'appConnections'})
        self.assertEqual(json.loads(packet_maker.run_policy_target(None, self.APP_CONNECTIONS_TARGET)), {'appConnections': additions['appConnections']})
        self.assertEqual(json.loads(packet_maker.secret_references_target(self.APP_CONNECTIONS_TARGET)), [self.APP_CONNECTION_SECRET])
        self.assertEqual(packet_maker.secret_references_target(None), '[]')
        packet = self.render(
            TARGET_RUN_POLICY_JSON=packet_maker.run_policy_target(None, self.APP_CONNECTIONS_TARGET),
            TARGET_SECRET_REFERENCES_JSON=packet_maker.secret_references_target(self.APP_CONNECTIONS_TARGET),
        )
        model_secret = {'ref': 'vercel-gateway', 'version': 'v1', 'purpose': 'model-gateway', 'scope': 'deployment:one'}
        original = {**production_config(TWELFTH['OLD_PREFIX'], TWELFTH['ORIGINAL_PUBLIC_FETCH_BYTES'], TWELFTH['ORIGINAL_CONTEXT_WINDOW'], TWELFTH['ORIGINAL_MAX_TOKENS']), 'secretReferences': [model_secret]}
        switched = static_root_configuration(packet)(copy.deepcopy(original))
        self.assertEqual(switched['runPolicy']['appConnections'], additions['appConnections'])
        self.assertEqual(switched['secretReferences'], [*original['secretReferences'], self.APP_CONNECTION_SECRET])
        self.assertEqual({key: value for key, value in switched['runPolicy'].items() if key not in ('appConnections', 'publicFetch')}, {key: value for key, value in original['runPolicy'].items() if key != 'publicFetch'})
        redeployed = static_root_configuration(packet)({**copy.deepcopy(original), 'secretReferences': [{**self.APP_CONNECTION_SECRET, 'version': 'v0'}, model_secret]})
        self.assertEqual(redeployed['secretReferences'], [model_secret, self.APP_CONNECTION_SECRET])
        fixtures = subprocess.run([sys.executable, '-I', str(packet / 'systemd' / 'verify-switch-config-fixtures.py'), shutil.which('node')], capture_output=True, text=True, check=False)
        self.assertEqual(fixtures.returncode, 0, fixtures.stdout + fixtures.stderr)
        unchanged = static_root_configuration(self.render())(copy.deepcopy(original))
        self.assertNotIn('appConnections', unchanged['runPolicy'])
        self.assertEqual(unchanged['secretReferences'], original['secretReferences'])

    def test_an_app_connections_target_outside_the_supported_shape_is_refused(self):
        valid = self.APP_CONNECTIONS_TARGET[0]
        for candidate in (
            [], {}, 'github', [valid, valid], [{**valid, 'name': 'GitHub'}], [{**valid, 'serverUrl': 'http://api.githubcopilot.com/mcp/'}],
            [{**valid, 'clientId': 'has space'}], [{**valid, 'clientSecret': 'plain-secret-value'}], [{**valid, 'clientSecret': {'ref': '../x', 'version': 'v1'}}],
            [{**valid, 'trustsReadOnlyLabels': 'yes'}], [{**valid, 'extra': 1}], [{key: value for key, value in valid.items() if key != 'title'}],
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_APP_CONNECTIONS_TARGET_INVALID'):
                packet_maker.run_policy_target(None, candidate)

    APPLE_PUSH_TARGET = {'teamId': 'TEAM123456', 'keyId': 'KEY1234567', 'topics': ['win.example.app'], 'environments': ['development', 'production'], 'secret': {'ref': 'apple-push', 'version': 'v1'}}
    APPLE_PUSH_SECRET = {'ref': 'apple-push', 'version': 'v1', 'purpose': 'apple-push', 'scope': 'agent'}

    def test_an_apple_push_target_adds_only_apple_push_and_its_secret_reference(self):
        additions = json.loads(packet_maker.run_policy_target(None, None, self.APPLE_PUSH_TARGET))
        self.assertEqual(additions, {'applePush': {'secretRef': 'apple-push', 'teamId': 'TEAM123456', 'keyId': 'KEY1234567', 'topics': ['win.example.app'], 'environments': ['development', 'production']}})
        self.assertNotIn('webPush', json.loads(packet_maker.run_policy_target(self.COMPUTERS_TARGET, self.APP_CONNECTIONS_TARGET, self.APPLE_PUSH_TARGET)))
        self.assertEqual(json.loads(packet_maker.secret_references_target(self.APP_CONNECTIONS_TARGET, self.APPLE_PUSH_TARGET)), [self.APP_CONNECTION_SECRET, self.APPLE_PUSH_SECRET])
        packet = self.render(
            TARGET_RUN_POLICY_JSON=packet_maker.run_policy_target(None, None, self.APPLE_PUSH_TARGET),
            TARGET_SECRET_REFERENCES_JSON=packet_maker.secret_references_target(None, self.APPLE_PUSH_TARGET),
        )
        original = production_config(TWELFTH['OLD_PREFIX'], TWELFTH['ORIGINAL_PUBLIC_FETCH_BYTES'], TWELFTH['ORIGINAL_CONTEXT_WINDOW'], TWELFTH['ORIGINAL_MAX_TOKENS'])
        switched = static_root_configuration(packet)(copy.deepcopy(original))
        self.assertEqual(switched['runPolicy']['applePush'], additions['applePush'])
        self.assertNotIn('webPush', switched['runPolicy'])
        self.assertEqual(switched['secretReferences'], [*(original.get('secretReferences') or []), self.APPLE_PUSH_SECRET])
        fixtures = subprocess.run([sys.executable, '-I', str(packet / 'systemd' / 'verify-switch-config-fixtures.py'), shutil.which('node')], capture_output=True, text=True, check=False)
        self.assertEqual(fixtures.returncode, 0, fixtures.stdout + fixtures.stderr)

    def test_an_apple_push_target_outside_the_supported_shape_is_refused(self):
        valid = self.APPLE_PUSH_TARGET
        for candidate in (
            {}, 'apple', {**valid, 'teamId': 'team'}, {**valid, 'keyId': 'KEY12345678'}, {**valid, 'topics': []}, {**valid, 'topics': ['a.b', 'a.b']},
            {**valid, 'topics': ['bad topic']}, {**valid, 'environments': ['staging']}, {**valid, 'secret': 'inline-key'}, {**valid, 'secret': {'ref': '../x', 'version': 'v1'}},
            {**valid, 'signingKey': 'x'}, {key: value for key, value in valid.items() if key != 'keyId'},
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_APPLE_PUSH_TARGET_INVALID'):
                packet_maker.run_policy_target(None, None, candidate)
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_SECRET_REFERENCE_DUPLICATE'):
            packet_maker.secret_references_target(self.APP_CONNECTIONS_TARGET, {**valid, 'secret': {'ref': 'github-app-client', 'version': 'v1'}})

    def test_an_operator_target_adds_only_the_operator_flag(self):
        self.assertEqual(json.loads(packet_maker.run_policy_target(None, None, None, True)), {'operator': True})
        self.assertEqual(json.loads(packet_maker.run_policy_target(self.COMPUTERS_TARGET, None, None, True))['operator'], True)
        self.assertNotIn('operator', json.loads(packet_maker.run_policy_target(self.COMPUTERS_TARGET)))
        self.assertEqual(packet_maker.run_policy_target(None), '{}')
        packet = self.render(TARGET_RUN_POLICY_JSON=packet_maker.run_policy_target(None, None, None, True))
        original = production_config(TWELFTH['OLD_PREFIX'], TWELFTH['ORIGINAL_PUBLIC_FETCH_BYTES'], TWELFTH['ORIGINAL_CONTEXT_WINDOW'], TWELFTH['ORIGINAL_MAX_TOKENS'])
        switched = static_root_configuration(packet)(copy.deepcopy(original))
        self.assertIs(switched['runPolicy']['operator'], True)
        for candidate in (False, 'yes', 1, {}, []):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_OPERATOR_TARGET_INVALID'):
                packet_maker.run_policy_target(None, None, None, candidate)

    def test_a_speech_target_outside_the_supported_shape_is_refused(self):
        self.assertEqual(packet_maker.speech_target(None), 'null')
        self.assertEqual(json.loads(packet_maker.speech_target(self.SPEECH_TARGET)), self.SPEECH_TARGET)
        valid = self.SPEECH_TARGET
        missing_voice = {key: value for key, value in valid.items() if key != 'voice'}
        for candidate in (
            {**valid, 'adapter': 'openai-tts'}, {**valid, 'provider': 'dashscope/../x'}, {**valid, 'provider': 'Upper'},
            {**valid, 'voice': 'has space'}, {**valid, 'languageType': 'zh-CN'}, {**valid, 'firstAudioTimeoutMs': 100},
            {**valid, 'firstAudioTimeoutMs': 1500.0}, {**valid, 'maximumCharacters': 601}, {**valid, 'maximumCharacters': True},
            {**valid, 'endpoint': 'https://example.com'}, missing_voice, 'speech',
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_SPEECH_TARGET_INVALID'):
                packet_maker.speech_target(candidate)

    VOICE_CALL_TARGET = {'judgeTimeoutMs': 5000, 'frontWaitSeconds': 180, 'quietSeconds': 180}

    def test_a_voice_call_target_adds_only_the_voice_section_and_its_host_key(self):
        voice_call, secrets = packet_maker.voice_call_target(self.VOICE_CALL_TARGET)
        front = json.loads((HERE.parents[1] / 'scripts/voice-front/front.json').read_text())
        self.assertEqual(voice_call['host'], {'app': front['app'], 'classNames': ['VoiceFront', 'VoiceFrontFar'], 'preferFirstSeconds': front['machine']['preferFirstSeconds'], 'startupSeconds': front['machine']['startupSeconds'], 'method': 'serve', 'secretRef': 'voice-front-host'})
        self.assertEqual(voice_call['session'], {'voice': front['session']['voice'], 'promptLanguage': front['session']['prompt_language'], 'decode': front['session']['decode']})
        self.assertEqual(voice_call['monthlyCreditMicros'], front['monthlyCapUsd'] * 1_000_000)
        self.assertEqual(secrets, [{'ref': 'voice-front-host', 'version': 'v1', 'purpose': 'voice-front-host', 'scope': 'agent'}])
        packet = self.render(TARGET_VOICE_CALL_JSON=json.dumps(voice_call), TARGET_SECRET_REFERENCES_JSON=packet_maker.secret_references_target(None, None, self.VOICE_CALL_TARGET))
        original = production_config(TWELFTH['OLD_PREFIX'], TWELFTH['ORIGINAL_PUBLIC_FETCH_BYTES'], TWELFTH['ORIGINAL_CONTEXT_WINDOW'], TWELFTH['ORIGINAL_MAX_TOKENS'])
        switched = static_root_configuration(packet)(copy.deepcopy(original))
        self.assertEqual(switched['voiceCall'], voice_call)
        self.assertEqual([entry for entry in switched['secretReferences'] if entry not in original.get('secretReferences', [])], secrets)
        fixtures = subprocess.run([sys.executable, '-I', str(packet / 'systemd' / 'verify-switch-config-fixtures.py'), shutil.which('node')], capture_output=True, text=True, check=False)
        self.assertEqual(fixtures.returncode, 0, fixtures.stdout + fixtures.stderr)
        scratch = self.root / 'fixture-temp-voice-call'
        scratch.mkdir()
        maintenance = subprocess.run([shutil.which('node'), str(packet / 'maintenance' / 'verify-fixtures.mjs')], capture_output=True, text=True, cwd=HERE.parents[1], env={**os.environ, 'HIMAWARI_TEST_TEMP_ROOT': str(scratch)}, check=False)
        self.assertEqual(maintenance.returncode, 0, maintenance.stderr[-2000:])
        self.assertNotIn('voiceCall', static_root_configuration(self.render())(copy.deepcopy(original)))

    def test_a_voice_call_target_outside_the_supported_shape_is_refused(self):
        self.assertEqual(packet_maker.voice_call_target(None), (None, []))
        valid = self.VOICE_CALL_TARGET
        for candidate in ({**valid, 'judgeTimeoutMs': 100}, {**valid, 'quietSeconds': 5}, {**valid, 'frontWaitSeconds': True}, {**valid, 'model': 'x'}, {'quietSeconds': 180}, 'voice', []):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_VOICE_CALL_TARGET_INVALID'):
                packet_maker.voice_call_target(candidate)

    def test_p3_1_an_embedding_target_outside_the_local_policy_is_refused(self):
        valid = {'ref': 'local-embedding', 'role': 'embedding', 'provider': 'local-onnx', 'model': 'jina-embeddings-v5-text-small-retrieval-int8', 'version': 'v', 'disclosure': 'local_only', 'secretRef': None, 'capabilities': ['embedding'], 'cost': {'input': 0, 'output': 0, 'cacheRead': 0, 'cacheWrite': 0}, 'dimensions': 1024, 'artifactSha256': 'a' * 64}
        gateway = {**{key: value for key, value in valid.items() if key != 'artifactSha256'}, 'provider': 'vercel-ai-gateway', 'model': 'alibaba/qwen3-embedding-8b', 'disclosure': 'external_remote', 'secretRef': 'vercel-gateway', 'dimensions': 4096}
        self.assertEqual(packet_maker.embedding_target(None), 'null')
        self.assertEqual(json.loads(packet_maker.embedding_target(valid)), valid)
        self.assertEqual(json.loads(packet_maker.embedding_target(gateway)), gateway)
        missing_cost = {key: value for key, value in valid.items() if key != 'cost'}
        for candidate in (
            {**valid, 'secretRef': 'vercel-gateway'}, {**valid, 'disclosure': 'external_remote'}, {**valid, 'artifactSha256': 'short'},
            {**valid, 'artifactSha256': '0' * 64}, {**valid, 'role': 'primary'}, {**valid, 'dimensions': 0}, {**valid, 'dimensions': 768},
            {**valid, 'unknown': 1}, {**valid, 'model': "it's"}, {**valid, 'model': 'unknown-model'}, missing_cost,
            {**valid, 'cost': {**valid['cost'], 'input': 1}}, {**valid, 'capabilities': ['text']},
            {**gateway, 'artifactSha256': 'a' * 64}, {**gateway, 'secretRef': None}, {**gateway, 'dimensions': 768},
            {**valid, 'artifactSha256': int('1' * 64)}, {**valid, 'version': 'has space'},
            {**valid, 'capabilities': ['embedding', 3]}, {**gateway, 'cost': {**gateway['cost'], 'input': -1}}, {**gateway, 'cost': {**gateway['cost'], 'input': True}},
            {**gateway, 'disclosure': 'public'}, {**gateway, 'secretRef': 'bad ref'},
            {**valid, 'allowedDataClassifications': ['private', 'private']}, {**valid, 'capabilities': ['embedding', 'embedding']},
            {**valid, 'capabilities': ['embedding', 'image input']}, {**gateway, 'cost': {**gateway['cost'], 'input': float('inf')}},
            {**gateway, 'cost': {**gateway['cost'], 'input': 10 ** 400}}, {**valid, 'allowedDataClassifications': ['private', ['nested']]},
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_EMBEDDING_TARGET_INVALID'):
                packet_maker.embedding_target(candidate)

    def test_p3_1_packet_embedding_profiles_match_the_runtime_profiles(self):
        source = (HERE.parents[1] / 'packages/application/src/embedding-profiles.ts').read_text()
        found = {}
        for block in re.findall(r'Object\.freeze\(\{(.*?)\}\)', source, re.S):
            model = re.search(r'model: "([^"]+)"', block)
            provider = re.search(r'provider: (\w+)', block)
            dims = re.search(r'dimensions: Object\.freeze\(\[([\d, ]+)\]\)', block)
            if model and provider and dims:
                name = {'GATEWAY_EMBEDDING_PROVIDER': 'vercel-ai-gateway', 'LOCAL_ONNX_EMBEDDING_PROVIDER': 'local-onnx'}[provider.group(1)]
                found[(name, model.group(1))] = tuple(int(value) for value in dims.group(1).split(','))
        self.assertEqual(found, packet_maker.EMBEDDING_PROFILES)


class TemplateNeutralityTest(unittest.TestCase):
    TAG = '[PG-7]'

    def setUp(self):
        self.neutral = load('check_template_neutral', 'check-template-neutral.py')
        self.directory = tempfile.TemporaryDirectory()
        self.template = Path(self.directory.name) / 'packet-template'
        self.builder = Path(self.directory.name) / 'hermes'
        shutil.copytree(HERE / 'packet-template', self.template)
        shutil.copytree(HERE / 'hermes', self.builder)

    def tearDown(self):
        self.directory.cleanup()

    def test_the_template_and_the_builder_scripts_carry_no_machine_values(self):
        self.assertEqual(self.neutral.violations(), [])

    def test_each_kind_of_machine_value_put_back_into_the_template_is_refused(self):
        target = self.template / 'systemd/S2-stop-and-inspect.py'
        original = target.read_text()
        cases = {
            'SERVICE_UID = 999': 'service account number',
            "'--reuid=1001'": 'service account number in setpriv',
            "NODE = 'e6ec2c188d83d813f81f2de8aea084d74dce603ac1abedd0a30ad941b10087b2'": 'node binary fingerprint',
            "KEY = '/var/lib/himawari/qualification/first-20261007/key.pem'": 'qualification directory of the first install',
            "HOST = 'vmi3618928'": 'target host name',
            "ADDRESS = '84.247.157.41'": 'target address',
            "BUILDER = 'hermes-home'": 'builder host name',
            "MACHINE = 'x86_64'": 'cpu architecture',
            "PLATFORM = 'linux-x64'": 'cpu architecture',
            "ABI = 'linux-arm64-abi127'": 'node abi number',
        }
        for line, name in cases.items():
            with self.subTest(name=name, line=line):
                target.write_text(original + '\n' + line + '\n')
                found = self.neutral.violations(self.template, self.builder)
                self.assertTrue(any(item.startswith('systemd/S2-stop-and-inspect.py:') and item.endswith(name) for item in found), found)
        target.write_text(original)
        self.assertEqual(self.neutral.violations(self.template, self.builder), [])

    def test_a_builder_script_with_a_fixed_machine_is_refused_too(self):
        script = self.builder / 'build-candidate.sh'
        script.write_text(script.read_text() + '\nreport=$out/report/build-linux-x64\n')
        self.assertTrue(any(item.startswith('hermes/build-candidate.sh:') for item in self.neutral.violations(self.template, self.builder)))

    def test_the_command_exits_non_zero_when_a_value_is_bound(self):
        clean = subprocess.run([sys.executable, '-I', str(HERE / 'check-template-neutral.py')], capture_output=True, text=True, check=False)
        self.assertEqual((clean.returncode, clean.stdout.strip()), (0, 'TEMPLATE_NEUTRAL'))


class ProductionOnlyAcceptanceTest(unittest.TestCase):
    TAG = '[I-261210-lo65]'
    SCRIPT = HERE / 'packet-template/steps/run-step.py'
    WORKFLOWS = HERE.parent.parent / '.github/workflows'
    S6_COMMAND = re.compile(r"'(S6_[A-Z0-9_]+)': \[[^\]]*?str\(stage / '([^']+)'\)")

    def commands(self, text):
        return {name: script for name, script in self.S6_COMMAND.findall(text)}

    def unrun(self, text):
        workflows = ''.join(path.read_text() for path in sorted(self.WORKFLOWS.glob('*.yml')))
        return sorted(name for name, script in self.commands(text).items() if Path(script).name not in workflows)

    def test_every_s6_command_also_runs_before_merge(self):
        commands = self.commands(self.SCRIPT.read_text())
        self.assertEqual(commands, {'S6_COMPUTER_CHECK': 'acceptance/S6-computer-check.mjs'})
        self.assertEqual(self.unrun(self.SCRIPT.read_text()), [])

    def test_an_s6_command_that_only_runs_in_production_is_refused(self):
        line = "        'S6_R2L6_CONSOLE': [node, str(stage / 'acceptance/sandbox-install-restart-probe.mjs')],\n"
        text = self.SCRIPT.read_text().replace("        'S6_COMPUTER_CHECK':", line + "        'S6_COMPUTER_CHECK':", 1)
        self.assertEqual(self.unrun(text), ['S6_R2L6_CONSOLE'])


class ArmTargetTest(RenderedPacket):
    TAG = '[PG-6]'
    ARM = {'SERVICE_UID': 1001, 'SERVICE_GID': 1002, 'NODE_SHA256': 'a' * 64, 'NODE_ARCH': 'arm64', 'HOSTNAME': 'tokyo-a1', 'ADDRESS': '192.0.2.7', 'PYTHON_SHA256': 'b' * 64, 'PYTHON_BYTES': 123, 'BUILDER_HOSTNAME': 'tokyo-a1', 'REHEARSAL_HOSTNAME': ''}

    def test_a_packet_for_another_machine_carries_none_of_the_old_machine_values(self):
        packet = self.render(**self.ARM)
        old = (TWELFTH['HOSTNAME'], TWELFTH['ADDRESS'], TWELFTH['NODE_SHA256'], TWELFTH['PYTHON_SHA256'], 'first-20261007', 'hermes-home')
        for path in packet.rglob('*'):
            relative = path.relative_to(packet).as_posix()
            if path.is_file():
                text = path.read_text()
                for value in old:
                    self.assertNotIn(value, text, path.relative_to(packet).as_posix() + ' ' + value)
        self.assertIn('process.arch === "arm64"', (packet / 'install/twelfth-artifact-install.mjs').read_text())
        self.assertIn('hostname() === ""', (packet / 'install/twelfth-artifact-install.mjs').read_text())
        self.assertIn('"nodeSha256": "' + 'a' * 64 + '"', (packet / 'install/p5-materials.json').read_text())

    def test_the_python_archive_digest_is_the_one_the_commit_locks_for_that_architecture(self):
        lock = {'python': {'version': '3.12.10', 'artifacts': {'linux-x64': {'sha256': 'c' * 64}, 'linux-arm64': {'sha256': 'd' * 64}}}}
        with unittest.mock.patch.object(packet_maker, 'git', return_value=json.dumps(lock)):
            self.assertEqual(packet_maker.python_material_sha('e' * 40, 'x64'), 'c' * 64)
            self.assertEqual(packet_maker.python_material_sha('e' * 40, 'arm64'), 'd' * 64)
            with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_PYTHON_MATERIAL_NOT_LOCKED'):
                packet_maker.python_material_sha('e' * 40, 'riscv64')
        lock['python']['version'] = '3.13.0'
        with unittest.mock.patch.object(packet_maker, 'git', return_value=json.dumps(lock)):
            self.assertEqual(packet_maker.python_material_version('e' * 40), '3.13.0')
            self.assertEqual(packet_maker.python_archive_name('3.13.0'), 'python-3.13.0.tar.gz')
        lock['python']['version'] = 'latest'
        with unittest.mock.patch.object(packet_maker, 'git', return_value=json.dumps(lock)), self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_PYTHON_VERSION_UNSUPPORTED'):
            packet_maker.python_material_version('e' * 40)

    def test_the_arm_builder_is_the_target_itself_and_never_the_rehearsal_host(self):
        settings = packet_maker.load_builder('arm64', 'tokyo-a1', '192.0.2.7')
        self.assertEqual((settings['hostname'], settings['address']), ('tokyo-a1', '192.0.2.7'))
        with unittest.mock.patch.object(packet_maker, 'python_material_sha', return_value='b' * 64), unittest.mock.patch.object(packet_maker, 'python_material_version', return_value='3.12.10'):
            same = packet_maker.builder_parameters('e' * 40, {'HOSTNAME': 'tokyo-a1', 'NODE_ARCH': 'arm64'}, settings)
            self.assertEqual((same['BUILDER_HOSTNAME'], same['REHEARSAL_HOSTNAME']), ('tokyo-a1', ''))
        for arch in ('riscv64', 'x64'):
            with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_BUILDER_UNKNOWN_ARCHITECTURE'):
                packet_maker.load_builder(arch, 'x', 'y')

    def test_the_arm_builder_reaches_the_target_over_ssh_as_the_build_account(self):
        hermes = packet_maker.Hermes('thirteenth-1234abcd-20261027t010203', packet_maker.load_builder('arm64', 'tokyo-a1', '192.0.2.7'))
        command = hermes.ssh_argv('true')
        self.assertEqual((command[0], command[-2], command[-1]), ('ssh', 'himawari-build@192.0.2.7', 'true'))
        upload = hermes.upload_argv('/tmp/a', '/remote/b')
        self.assertEqual((upload[0], upload[-2], upload[-1]), ('scp', '/tmp/a', 'himawari-build@192.0.2.7:/remote/b'))


class ServiceAccountContractTest(unittest.TestCase):
    def first_install_account(self):
        line = next(line for line in (HERE.parents[1] / 'scripts/install/first-install.sh').read_text().splitlines() if 'useradd' in line and '"$service_user"' in line)
        home = re.search(r'--home-dir "([^"]+)"', line).group(1).replace('$state_parent', '/var/lib/himawari')
        shell = re.search(r'--shell (\S+)', line).group(1)
        return home, shell

    def test_first_install_gives_the_service_account_the_state_root_as_home(self):
        self.assertEqual(self.first_install_account(), ('/var/lib/himawari/state', '/usr/sbin/nologin'))


class FirstInstallUnitTest(unittest.TestCase):
    def test_I120_a_first_installed_service_can_hand_over_like_one_a_deploy_installed(self):
        install = (HERE.parents[1] / 'scripts/install/first-install.sh').read_text()
        first = next(line for line in install.splitlines() if line.startswith('ExecStart='))
        first = first.replace('$config_dir', '/etc/himawari')
        deployed = next(line for line in (HERE / 'packet-template/systemd/himawari-prod.service.draft').read_text().splitlines() if line.startswith('ExecStart='))
        handover = re.search(r'--handover-file (\S+)', deployed).group(0)
        self.assertIn(handover, first)
        handover_source = (HERE / 'packet-template/systemd/S7-handover.py').read_text()
        self.assertIn("handover_argument = '--handover-file ' + str(handover_file)", handover_source)
        self.assertIn(handover.split(' ', 1)[1], handover_source)


class WorkspaceGrantExpiryTest(unittest.TestCase):
    def setUp(self):
        self.binding = load('workspace_grant_binding', 'packet-template/inputs/workspace-grant-binding.py')

    def test_I120_an_existing_grant_expiry_without_milliseconds_or_in_another_zone_is_read_as_utc(self):
        from datetime import datetime, timezone
        expected = datetime(2099, 1, 1, tzinfo=timezone.utc)
        for value in ['2099-01-01T00:00:00Z', '2099-01-01T00:00:00.000Z', '2099-01-01T09:00:00+09:00', '2098-12-31T19:00:00.000000-05:00']:
            self.assertEqual(self.binding.utc(value), expected, value)

    def test_an_expiry_without_a_zone_or_in_another_shape_is_rejected(self):
        for value in ['2099-01-01T00:00:00', '2099-01-01', 'tomorrow', 1, None]:
            with self.assertRaisesRegex(RuntimeError, 'G90_ZONED_TIMESTAMP_REQUIRED'):
                self.binding.utc(value)


class ProductionRehearsalTest(unittest.TestCase):
    def grant(self, **changes):
        grant = {'routeKey': 'coding', 'grantId': 'directory:himawari-prod-workspace-20261015', 'capabilityRef': 'himawari.pi-coding', 'capabilityVersion': '1.0.0', 'revision': 1, 'stateRevision': 1, 'hostId': 'host:tokyo', 'canonicalRootId': '1:2', 'displayPath': '/var/lib/himawari/workspace', 'device': '1', 'inode': '2', 'pathPolicy': 'same_filesystem_no_links', 'mountPolicy': 'fixed_device', 'expiresAt': '2099-01-01T00:00:00Z', 'revokedAt': None, 'readAllowed': True, 'hostMatchesRoute': True, 'rootMatchesSnapshot': True, 'currentlyUsable': True, 'metadataSha256': 'a' * 64}
        grant.update(changes)
        return grant

    def inputs(self, grant):
        frozen = {'workspace': {'decisionRef': 'G90', 'routeKey': 'coding', 'grantId': 'directory:himawari-prod-workspace-20261015', 'canonicalPath': '/var/lib/himawari/workspace', 'subdirectories': ['files', 'repos']}, 'paths': {'oldPrefix': '/opt/himawari/releases/2026-11-25-db0859f5'}, 'service': {'oldConfigSha256': 'b' * 64}, 'host': {'uid': 1, 'gid': 1}, 'identity': {}, 'authority': {}}
        s0 = {'identity': {'hostId': 'host:tokyo'}, 'authorization': {'directoryGrants': [grant]}}
        return frozen, s0

    def test_I120_one_rehearsal_lists_every_problem_the_deploy_would_hit_on_production_data(self):
        binding = load('workspace_grant_binding_rehearsal', 'packet-template/inputs/workspace-grant-binding.py')
        frozen, s0 = self.inputs(self.grant(expiresAt='next year'))
        with tempfile.TemporaryDirectory() as directory:
            configuration = Path(directory) / 'config.json'
            configuration.write_text('{"runPolicy": {}}')
            _, problems = binding.check_production_authorization(frozen, s0, configuration_path=str(configuration), service_uid=os.getuid(), service_gid=os.getgid())
        self.assertEqual(problems, ['G90_ZONED_TIMESTAMP_REQUIRED', 'G90_ZONED_TIMESTAMP_REQUIRED', 'ORIGINAL_CONFIGURATION_CHANGED'])

    def test_I120_the_rehearsal_reads_the_original_configuration_as_the_service_account_owns_it(self):
        binding = load('workspace_grant_binding_owner', 'packet-template/inputs/workspace-grant-binding.py')
        frozen, s0 = self.inputs(self.grant())
        with tempfile.TemporaryDirectory() as directory:
            configuration = Path(directory) / 'config.json'
            configuration.write_text('{"runPolicy": {"coding": {"workerInstanceId": "worker-1"}}}')
            configuration.chmod(0o600)
            frozen['service']['oldConfigSha256'] = binding.digest(configuration.read_bytes())
            check = lambda uid: binding.check_production_authorization(frozen, s0, configuration_path=str(configuration), service_uid=uid, service_gid=os.getgid())[1]
            owned = check(os.getuid())
            someone_else = check(os.getuid() + 1)
        self.assertFalse([problem for problem in owned if 'CONFIGURATION' in problem], owned)
        self.assertIn('ORIGINAL_CONFIGURATION_UNREADABLE:G90_VERIFICATION_FILE_UNSAFE', someone_else)

    def test_the_freeze_rehearsal_checks_the_grant_and_the_config_change_on_production_data(self):
        self.assertIn("'inputs/workspace-grant-binding.py'", (HERE / 'make-packet.py').read_text())
        self.assertIn('module.check_production_authorization(', packet_maker.REHEARSAL_DRIVER)
        self.assertNotIn('new_capability_refs', packet_maker.REHEARSAL_DRIVER)
        self.assertIn('common.staticRootConfiguration(original)', packet_maker.MAINTENANCE_REHEARSAL_DRIVER)
        self.assertNotIn('routeIdentity', packet_maker.MAINTENANCE_REHEARSAL_DRIVER)
        self.assertIn('rehearse_production_data(packet, instance, parameters)', (HERE / 'make-packet.py').read_text())

    def test_I120_freeze_refuses_the_packet_with_every_problem_the_rehearsal_found_on_the_target(self):
        with tempfile.TemporaryDirectory() as directory:
            packet = Path(directory) / 'packet'
            packet_maker.render(packet, {**TWELFTH, 'BUILDER_HOSTNAME': socket.gethostname()})
            frozen, s0 = self.inputs(self.grant(expiresAt='next year'))
            frozen['service']['oldUnitSha256'] = 'c' * 64
            (packet / 'inputs/bindings.json').write_text(json.dumps(frozen))
            (packet / 'inputs/s0-db-readback.json').write_text(json.dumps(s0))
            configuration = Path(directory) / 'config.json'
            configuration.write_text('{"runPolicy": {}}')
            unit = Path(directory) / 'himawari-prod.service'
            unit.write_text('[Service]\n')
            instance = {'fixedByTemplate': {'serviceAccount': pwd.getpwuid(os.getuid()).pw_name, 'config': str(configuration), 'unit': 'himawari-rehearsal-absent.service', 'unitPath': str(unit), 'nodePath': shutil.which('node')}}
            parameters = {'HOSTNAME': socket.gethostname()}

            def local(_instance, remote, stdin_bytes, timeout=300):
                return subprocess.run(['/bin/bash', '-c', remote], input=stdin_bytes, capture_output=True, check=True).stdout

            with unittest.mock.patch.object(packet_maker, 'run_remote', local):
                with self.assertRaises(packet_maker.PacketError) as raised:
                    packet_maker.rehearse_production_data(packet, instance, parameters)
            problems = str(raised.exception).split(' ')
            self.assertEqual(problems[0], 'PACKET_PRODUCTION_REHEARSAL_FAILED')
            for expected in ['G90_ZONED_TIMESTAMP_REQUIRED', 'ORIGINAL_CONFIGURATION_CHANGED', 'ORIGINAL_UNIT_CHANGED_BEFORE_SWITCH', 'staticRootConfiguration:TWELFTH_MAINTENANCE_ORIGINAL_STATIC_ROOT_CHANGED']:
                self.assertIn(expected, problems)
            self.assertFalse(any(problem.startswith('STOPPED_ORIGINAL_SERVICE_PROPERTIES_CHANGED') for problem in problems), problems)


class DeployScriptErrorLineTest(unittest.TestCase):
    TRAP = """trap 'echo "SCRIPT_COMMAND_FAILED file=${BASH_SOURCE[0]} line=$LINENO exit=$? command=$BASH_COMMAND" >&2' ERR"""

    def scripts(self):
        found = sorted((HERE / 'packet-template').rglob('*.sh')) + [HERE / 'rollback.sh']
        self.assertGreaterEqual(len(found), 5)
        return found

    def header(self, path):
        lines = path.read_text().splitlines()
        index = next(index for index, line in enumerate(lines) if line.startswith('set -'))
        return lines[index:index + 2]

    def test_I120_every_deploy_script_turns_on_the_shared_error_line(self):
        for path in self.scripts():
            with self.subTest(script=path.name):
                self.assertEqual(self.header(path), ['set -Eeuo pipefail', self.TRAP])

    def test_I120_a_failure_inside_any_child_script_or_function_prints_the_failing_line(self):
        for path in self.scripts():
            with self.subTest(script=path.name), tempfile.TemporaryDirectory() as directory:
                child = Path(directory) / 'child.sh'
                child.write_text('\n'.join(self.header(path) + ['inner() {', '  false', '}', 'inner']) + '\n')
                parent = Path(directory) / 'parent.sh'
                parent.write_text('\n'.join(self.header(path) + ['run_child() {', '  /bin/bash "$1"', '}', 'run_child ' + str(child)]) + '\n')
                result = subprocess.run(['/bin/bash', str(parent)], capture_output=True, text=True, env={'PATH': '/usr/bin:/bin'})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('SCRIPT_COMMAND_FAILED file=' + str(child) + ' line=4 exit=1 command=false', result.stderr)
                self.assertIn('SCRIPT_COMMAND_FAILED file=' + str(parent) + ' line=4 exit=1 command=/bin/bash "$1"', result.stderr)


class ArmHostPathsTest(unittest.TestCase):
    TAG = '[PG-6]'
    OPTIONAL_LIB64 = '...["/lib64"].filter(existsSync)'

    def test_the_lib64_entry_resolves_on_hosts_with_it_and_disappears_on_hosts_without_it(self):
        node = shutil.which('node')
        if node is None:
            self.skipTest('node is not installed')
        script = 'import { existsSync } from "node:fs"; import { realpath } from "node:fs/promises"; const entries = ["/usr/lib", ' + self.OPTIONAL_LIB64 + ', "/proc"]; const resolved = await Promise.all(entries.map((p) => realpath(p))); process.stdout.write(JSON.stringify({ entries, resolved }));'
        child = subprocess.run([node, '--input-type=module', '-e', script], capture_output=True, text=True, check=False)
        self.assertEqual(child.returncode, 0, child.stderr)
        listed = json.loads(child.stdout)['entries']
        self.assertEqual('/lib64' in listed, os.path.lexists('/lib64'))


class MigrateFixtureSeedTest(unittest.TestCase):
    TAG = '[PG-6]'

    def test_the_migrate_fixture_seeds_the_migrations_production_has_not_left_pending(self):
        source = (HERE / 'packet-template/maintenance/verify-migrate-fixtures.mjs').read_text()
        self.assertNotIn('migrations.slice(0, from)', source)
        self.assertIn('const pendingNames = new Set(common.migrationExpectedLedger.map((row) => row.name));', source)
        self.assertIn('persistence.applyMigrations(seeded, productionApplied);', source)
        self.assertIn('.map((migration, index) => ({ ...migration, sequence: index + 1 }))', source)


FAKE_SSH = '#!/bin/bash\nexec bash -c "${@: -1}"\n'
FAKE_SCP = '#!/bin/bash\nremote="${@: -1}"; remote="${remote#*:}"; local="${@: -2:1}"; cp "$local" "$remote.upload-tmp" && mv "$remote.upload-tmp" "$remote"\n'


class HermesCommandTest(unittest.TestCase):
    TAG = '[PG-1]'

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        ssh = self.root / 'ssh'
        ssh.write_text(FAKE_SSH)
        ssh.chmod(0o755)
        self.scp = self.root / 'scp'
        self.scp.write_text(FAKE_SCP)
        self.scp.chmod(0o755)
        self.environment = {'HIMAWARI_PACKET_SSH': str(ssh), 'HIMAWARI_PACKET_SCP': str(self.scp), 'HIMAWARI_HERMES_POLL_SECONDS': '0.05'}
        os.environ.update(self.environment)
        self.hermes = packet_maker.Hermes('thirteenth-1234abcd-20261027t010203', packet_maker.load_builder('arm64', 'tokyo-a1', '192.0.2.7'))
        self.hermes.work = str(self.root / 'work' / self.hermes.run_id)
        self.hermes.scripts = str(self.root / 'scripts' / self.hermes.run_id)

    def tearDown(self):
        for key in self.environment:
            os.environ.pop(key, None)
        self.directory.cleanup()

    def test_detached_steps_report_success_and_failure(self):
        self.hermes.install_scripts()
        self.assertTrue((Path(self.hermes.scripts) / 'build-candidate.sh').is_file())
        self.hermes.start('ok', "echo 'quoted value' > " + str(self.root / 'out.txt'))
        self.hermes.wait('ok')
        self.assertEqual((self.root / 'out.txt').read_text(), 'quoted value\n')
        self.hermes.start('broken', 'echo BUILD_LOG_LINE; exit 7')
        with self.assertRaisesRegex(packet_maker.PacketError, '(?s)PACKET_HERMES_STEP_FAILED broken exit=7.*BUILD_LOG_LINE'):
            self.hermes.wait('broken')

    def test_wait_keeps_polling_while_the_exit_file_is_still_empty(self):
        self.hermes.install_scripts()
        log_root = Path(self.hermes.work + '-inputs')
        log_root.mkdir(parents=True, exist_ok=True)
        exit_file = log_root / 'late.exit'
        exit_file.write_text('')
        (log_root / 'late.log').write_text('')
        writer = threading.Timer(0.3, lambda: exit_file.write_text('0\n'))
        writer.start()
        try:
            self.hermes.wait('late')
        finally:
            writer.join()

    def test_an_upload_area_the_target_refuses_is_found_before_any_build(self):
        refusing = self.root / 'refusing-scp'
        refusing.write_text('#!/bin/bash\nremote="${@: -1}"; remote="${remote#*:}"; case "$remote" in ' + str(self.root / 'scripts') + '/*) exec ' + shlex.quote(str(self.scp)) + ' "$@" ;; *) echo "scp: $remote: Permission denied" >&2; exit 1 ;; esac\n')
        refusing.chmod(0o755)
        with unittest.mock.patch.dict(os.environ, {'HIMAWARI_PACKET_SCP': str(refusing)}):
            with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_HERMES_UPLOAD_AREA_REFUSED .*Permission denied'):
                self.hermes.probe_uploads()
        self.hermes.probe_uploads()
        self.assertEqual(list(Path(self.hermes.scripts).iterdir()), [])
        self.assertEqual(list(Path(self.hermes.work + '-inputs').iterdir()), [])

    def test_every_upload_in_prepare_order_finds_its_remote_directory(self):
        self.hermes.probe_uploads()
        self.hermes.install_scripts()
        bundle = self.root / 'source-1234abc.bundle'
        bundle.write_bytes(b'bundle')
        self.hermes.upload(bundle, self.hermes.work + '-inputs/' + bundle.name)
        packet = self.root / 'packet'
        (packet / 'materials').mkdir(parents=True)
        for name in ('linux-x64-abi127-fixture-1.tar.gz', 'context.json'):
            (packet / 'materials' / name).write_bytes(b'x')
        (packet / 'packet-parameters.json').write_text(json.dumps({'ARTIFACT_NAME': 'linux-x64-abi127-fixture-1.tar.gz'}))
        self.hermes.upload_check_materials(packet)
        self.assertTrue((Path(self.hermes.work) / 'materials' / 'context.json').is_file())
        self.assertTrue((Path(self.hermes.work + '-inputs') / bundle.name).is_file())

    def test_materials_are_fetched_and_digests_checked(self):
        remote = Path(self.hermes.work) / 'materials'
        remote.mkdir(parents=True)
        (remote / 'context.json').write_text('{}')
        (Path(self.hermes.work) / 'SHA256SUMS').write_text(hashlib.sha256(b'{}').hexdigest() + '  context.json\n')
        local = self.root / 'local'
        local.mkdir()
        self.hermes.fetch_materials(local)
        self.assertEqual((local / 'context.json').read_text(), '{}')
        (remote / 'context.json').write_text('{"changed": true}')
        (local / 'context.json').unlink()
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_HERMES_FETCH_DIGEST'):
            self.hermes.fetch_materials(local)


class PacketChecksRunnerTest(unittest.TestCase):
    TAG = '[PG-4]'

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.packet = self.root / 'packet'
        (self.packet / 'materials').mkdir(parents=True)
        self.archive = self.packet / 'materials' / 'linux-x64-abi127-fixture-1.tar.gz'
        self.archive.write_bytes(b'artifact')
        (self.packet / 'materials' / 'context.json').write_text('{}')
        self.source = self.root / 'source'
        (self.source / 'scripts').mkdir(parents=True)
        self.logs = self.root / 'logs'
        self.logs.mkdir()
        self.node = self.root / 'node'
        self.node.write_text('#!/bin/bash\necho "ARGS $*"\necho "UMASK $(umask)"\n')
        self.node.chmod(0o755)

    def tearDown(self):
        self.directory.cleanup()

    def run_check(self, check):
        previous = os.umask(0o002)
        try:
            name, code, log, seconds = checks_runner.run_check(check, self.packet, self.source, dict(os.environ), self.logs)
        finally:
            os.umask(previous)
        return code, log.read_text()

    def test_checks_run_with_umask_022_whatever_the_hermes_login_sets(self):
        code, output = self.run_check(('fixture', [str(self.node)], None))
        self.assertEqual(code, 0)
        self.assertIn('UMASK 0022', output)

    def test_migration_check_installs_the_runtime_from_this_packets_build(self):
        code, output = self.run_check((checks_runner.MIGRATE_FIXTURE, [str(self.node), 'fixture.mjs'], 'migrate'))
        self.assertEqual(code, 0)
        install = next(line for line in output.splitlines() if 'install-node-runtime.mjs' in line)
        self.assertIn('--artifact ' + str(self.archive) + ' --context ' + str(self.packet / 'materials/context.json'), install)
        self.assertNotIn('--source', install)
        self.assertNotIn('dist/node-runtime', output)

    def test_migration_check_refuses_a_packet_without_exactly_one_build(self):
        self.archive.unlink()
        with self.assertRaisesRegex(SystemExit, 'PACKET_CHECKS_CANDIDATE_ARCHIVE_COUNT 0'):
            self.run_check((checks_runner.MIGRATE_FIXTURE, [str(self.node), 'fixture.mjs'], 'migrate'))

    def test_an_upgrade_without_the_locked_python_stops_before_any_check(self):
        for holder in checks_runner.OLD_CONFIG_HOLDERS:
            (self.packet / holder).parent.mkdir(parents=True, exist_ok=True)
            (self.packet / holder).write_text(checks_runner.OLD_CONFIG_PENDING)
        (self.packet / 'maintenance/maintenance-common.mjs').write_text('export const currentSchema = 56;\nexport const targetSchema = 57;\n')
        environment = {key: value for key, value in os.environ.items() if key != 'HIMAWARI_CI_PYTHON'}
        run = subprocess.run([sys.executable, '-I', str(HERE / 'run-packet-checks.py'), str(self.packet), '--node', str(self.node), '--source', str(self.source), '--logs', str(self.logs)], env=environment, capture_output=True, text=True, check=False)
        self.assertEqual(run.returncode, 2, run.stdout + run.stderr)
        self.assertIn('PACKET_CHECKS_CI_PYTHON_REQUIRED', run.stdout)
        self.assertEqual([path.name for path in self.logs.iterdir()], [])


class HermesCleanupTest(unittest.TestCase):
    TAG = '[PG-4]'

    def test_cleanup_removes_the_rebuildable_copies_and_keeps_logs_and_reports(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory) / 'twentieth-e9d30b22-20261030t010000'
            files = {
                'materials/node-modules.tar.gz': True, 'materials/candidate.tar.gz': True,
                '-checks/packet/inputs/bindings.json': True, '-inputs/packet.tgz': True, '-inputs/source-e9d30b2.bundle': True,
                'summary': False, 'build.log': False, 'report/local-summary.json': False, 'walkthrough/browser-acceptance.json': False,
                '-inputs/build.log': False, '-inputs/build.exit': False, '-checks/record.json': False, '-checks/logs/check.log': False,
            }
            for name in files:
                path = Path(str(work) + name) if name.startswith('-') else work / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('x')
            subprocess.run(['bash', '-c', packet_maker.hermes_cleanup_command(str(work))], check=True)
            for name, removed in files.items():
                path = Path(str(work) + name) if name.startswith('-') else work / name
                self.assertEqual(path.exists(), not removed, name)

    def test_prepare_cleans_hermes_and_the_local_work_directory_even_when_it_fails(self):
        source = (HERE / 'make-packet.py').read_text()
        body = source[source.index('def prepare(arguments):'):source.index('def build_packet(')]
        self.assertIn('try:\n        build_packet(', body)
        self.assertLess(body.index('finally:'), body.index('hermes.cleanup()'))
        self.assertLess(body.index('finally:'), body.index('shutil.rmtree(work'))

    def test_a_failed_build_still_sends_the_cleanup_to_hermes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            calls = root / 'calls'
            ssh = root / 'ssh'
            ssh.write_text('#!/bin/bash\necho "${@: -1}" >> ' + shlex.quote(str(calls)) + '\n')
            ssh.chmod(0o755)
            with unittest.mock.patch.dict(os.environ, {'HIMAWARI_PACKET_SSH': str(ssh)}):
                hermes = packet_maker.Hermes('twentieth-e9d30b22-20261030t010000', packet_maker.load_builder('arm64', 'target', '192.0.2.1'))
                with unittest.mock.patch.object(packet_maker, 'build_packet', side_effect=SystemExit('PACKET_HERMES_STEP_FAILED')), \
                        unittest.mock.patch.object(packet_maker, 'Hermes', return_value=hermes), \
                        unittest.mock.patch.object(packet_maker, 'load_instance', return_value={'host': {'address': '192.0.2.1'}}), \
                        unittest.mock.patch.object(packet_maker, 'load_builder', return_value={'hostname': 'builder'}), \
                        unittest.mock.patch.object(packet_maker, 'builder_parameters', return_value={}), \
                        unittest.mock.patch.object(packet_maker, 'resolve_commit', return_value='e' * 40), \
                        unittest.mock.patch.object(packet_maker, 'require_current_scripts'), \
                        unittest.mock.patch.object(packet_maker, 'require_claims_proven'), \
                        unittest.mock.patch.object(packet_maker, 'discover', return_value={}), \
                        unittest.mock.patch.object(packet_maker, 'interpret_discovery', return_value={'LABEL': 'twentieth', 'HOSTNAME': 'target', 'NODE_ARCH': 'x64'}), \
                        unittest.mock.patch.object(packet_maker, 'base_parameters', return_value={'LABEL': 'twentieth', 'COMMIT8': 'e' * 8}):
                    with self.assertRaises(SystemExit):
                        packet_maker.prepare(argparse.Namespace(instance='andy-production', commit='HEAD', date='2026-10-30', label='twentieth', since=None, output_root='out'))
            self.assertIn(packet_maker.hermes_cleanup_command(hermes.work), calls.read_text())


class ScriptCheckoutTest(unittest.TestCase):
    TAG = '[PG-4]'

    def test_a_packet_for_a_commit_the_scripts_do_not_contain_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            git = ['git', '-C', str(repo), '-c', 'user.name=t', '-c', 'user.email=t@t']
            subprocess.run(['git', 'init', '-q', str(repo)], check=True)
            subprocess.run([*git, 'commit', '-q', '--allow-empty', '-m', 'old'], check=True)
            old = subprocess.run([*git, 'rev-parse', 'HEAD'], capture_output=True, text=True, check=True).stdout.strip()
            subprocess.run([*git, 'checkout', '-q', '-b', 'main-newer'], check=True)
            subprocess.run([*git, 'commit', '-q', '--allow-empty', '-m', 'new'], check=True)
            newer = subprocess.run([*git, 'rev-parse', 'HEAD'], capture_output=True, text=True, check=True).stdout.strip()
            with unittest.mock.patch.object(packet_maker, 'REPO', repo):
                packet_maker.require_current_scripts(old)
                packet_maker.require_current_scripts(newer)
                subprocess.run([*git, 'checkout', '-q', old], check=True)
                with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_SCRIPTS_OLDER_THAN_COMMIT'):
                    packet_maker.require_current_scripts(newer)

    def test_prepare_checks_the_scripts_before_anything_else(self):
        source = (HERE / 'make-packet.py').read_text()
        body = source[source.index('def prepare(arguments):'):source.index('def build_packet(')]
        self.assertLess(body.index('require_current_scripts(commit)'), body.index('discover('))


class UntestedClaimGateTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.repo = Path(self.directory.name)
        self.git = ['git', '-C', str(self.repo), '-c', 'user.name=t', '-c', 'user.email=t@t']
        subprocess.run(['git', 'init', '-q', str(self.repo)], check=True)

    def tearDown(self):
        self.directory.cleanup()

    def commit(self, message):
        subprocess.run([*self.git, 'commit', '-q', '--allow-empty', '-m', message], check=True)
        return subprocess.run([*self.git, 'rev-parse', 'HEAD'], capture_output=True, text=True, check=True).stdout.strip()

    def test_a_claim_without_proof_since_the_last_release_is_refused(self):
        base = self.commit('base')
        head = self.commit('fix: x\n\nUntested-critical-path: real sandbox prewarm')
        with unittest.mock.patch.object(packet_maker, 'REPO', self.repo):
            with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_UNTESTED_CLAIM_WITHOUT_PROOF'):
                packet_maker.require_claims_proven(head, base, self.repo / 'out')

    def test_a_proven_claim_passes(self):
        base = self.commit('base')
        head = self.commit('fix: x\n\nUntested-critical-path: real sandbox prewarm\nReal-env-proof: ran r2l6 on Hermes')
        with unittest.mock.patch.object(packet_maker, 'REPO', self.repo):
            packet_maker.require_claims_proven(head, base, self.repo / 'out')

    def test_the_previous_packet_commit_is_the_default_start(self):
        root = self.repo / 'out'
        for name, commit in (('2026-10-01-a-change-packet-01', 'a' * 40), ('2026-10-20-b-change-packet-01', 'b' * 40)):
            (root / name).mkdir(parents=True)
            (root / name / packet_maker.PARAMETERS).write_text(json.dumps({'COMMIT': commit}))
        self.assertEqual(packet_maker.previous_release_commit(root), 'b' * 40)
        self.assertIsNone(packet_maker.previous_release_commit(self.repo / 'none'))

    def test_unknown_start_is_refused_not_skipped(self):
        head = self.commit('base')
        with unittest.mock.patch.object(packet_maker, 'REPO', self.repo):
            with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_SINCE_UNKNOWN'):
                packet_maker.require_claims_proven(head, None, self.repo / 'out')

    def test_prepare_checks_claims_before_touching_production(self):
        source = (HERE / 'make-packet.py').read_text()
        body = source[source.index('def prepare(arguments):'):source.index('def build_packet(')]
        self.assertLess(body.index('require_claims_proven('), body.index('discover('))


class DependencyReinstallTest(unittest.TestCase):
    TAG = '[PG-4]'

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        root = Path(self.directory.name)
        self.source = root / 'source'
        self.source.mkdir()
        (self.source / 'package-lock.json').write_text('{"lockfileVersion": 3, "packages": {"": {}}}')
        self.tools = root / 'tools'
        self.calls = root / 'node-calls'
        self.outcome = root / 'node-outcome'
        self.outcome.write_text('0')
        bin_directory = root / 'bin'
        bin_directory.mkdir()
        node = bin_directory / 'node'
        node.write_text('#!/bin/bash\necho "$PWD $*" >> ' + shlex.quote(str(self.calls)) + '\nmkdir -p node_modules\nexit "$(cat ' + shlex.quote(str(self.outcome)) + ')"\n')
        node.chmod(0o755)
        self.environment = dict(os.environ, PATH=str(bin_directory) + ':/usr/bin:/bin:/sbin')
        self.evidence = root / 'evidence'
        self.evidence.mkdir()

    def tearDown(self):
        self.directory.cleanup()

    def install(self, run):
        return subprocess.run(['bash', str(HERE / 'hermes' / 'install-dependencies-if-changed.sh'), str(self.source), str(self.tools), str(self.evidence / ('install-' + run))], capture_output=True, text=True, env=self.environment, check=False)

    def installs(self):
        return self.calls.read_text().splitlines() if self.calls.exists() else []

    def test_a_changed_dependency_lock_reinstalls_before_the_build_and_an_unchanged_one_does_not(self):
        first = self.install('run-1')
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertTrue(first.stdout.startswith('dependencies=reinstalled'))
        self.assertEqual(self.installs(), [str(self.source) + ' scripts/ci/install-dependencies.mjs --root . --tools ' + str(self.tools) + ' --evidence ' + str(self.evidence / 'install-run-1') + ' --cache .ci-output/npm-cache'])
        second = self.install('run-2')
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertTrue(second.stdout.startswith('dependencies=unchanged'))
        self.assertEqual(len(self.installs()), 1)
        (self.source / 'package-lock.json').write_text('{"lockfileVersion": 3, "packages": {"": {}, "node_modules/docx-preview": {}}}')
        third = self.install('run-3')
        self.assertEqual(third.returncode, 0, third.stderr)
        self.assertTrue(third.stdout.startswith('dependencies=reinstalled'))
        self.assertEqual(len(self.installs()), 2)

    def test_a_failed_install_stops_the_build_and_is_retried_next_time(self):
        self.install('run-1')
        (self.source / 'package-lock.json').write_text('{"lockfileVersion": 3, "packages": {"": {}, "node_modules/web-push": {}}}')
        self.outcome.write_text('1')
        failed = self.install('run-2')
        self.assertEqual(failed.returncode, 5)
        self.assertIn('DEPENDENCY_INSTALL_FAILED', failed.stderr)
        self.outcome.write_text('0')
        retried = self.install('run-3')
        self.assertTrue(retried.stdout.startswith('dependencies=reinstalled'))
        self.assertEqual(len(self.installs()), 3)

    def test_missing_installed_dependencies_are_reinstalled_even_when_the_lock_matches(self):
        self.install('run-1')
        shutil.rmtree(self.source / 'node_modules')
        again = self.install('run-2')
        self.assertTrue(again.stdout.startswith('dependencies=reinstalled'))

    def test_the_builder_checks_dependencies_after_checkout_and_before_building_and_ships_the_helper(self):
        build = (HERE / 'hermes' / 'build-candidate.sh').read_text()
        self.assertLess(build.index('git checkout -q --detach'), build.index('install-dependencies-if-changed.sh" "$source"'))
        self.assertLess(build.index('install-dependencies-if-changed.sh" "$source"'), build.index('scripts/ci/local.mjs --check build'))
        generator = (HERE / 'make-packet.py').read_text()
        uploads = generator[generator.index('def install_scripts(self):'):generator.index('def start(self, name, command):')]
        self.assertIn("'install-dependencies-if-changed.sh'", uploads)


class SourceBundleTest(unittest.TestCase):
    TAG = '[PG-1]'

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.repo = self.root / 'repo'
        self.git_environment = {**os.environ, 'GIT_AUTHOR_NAME': 't', 'GIT_AUTHOR_EMAIL': 't@example.invalid', 'GIT_COMMITTER_NAME': 't', 'GIT_COMMITTER_EMAIL': 't@example.invalid', 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_COUNT': '1', 'GIT_CONFIG_KEY_0': 'maintenance.auto', 'GIT_CONFIG_VALUE_0': 'false'}
        self.run_git('init', '-q', str(self.repo), cwd=self.root)
        self.commits = []
        for index in range(4):
            (self.repo / ('file-' + str(index) + '.txt')).write_text(os.urandom(2000).hex() + '\n')
            self.run_git('add', '-A')
            self.run_git('commit', '-q', '-m', 'commit ' + str(index))
            self.commits.append(self.run_git('rev-parse', 'HEAD'))
        patcher = unittest.mock.patch.object(packet_maker, 'REPO', self.repo)
        patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self):
        self.directory.cleanup()

    def run_git(self, *arguments, cwd=None):
        child = subprocess.run(['git', *arguments], cwd=cwd or self.repo, env=self.git_environment, capture_output=True, text=True, check=True)
        return child.stdout.strip()

    def test_the_nearest_ancestor_the_server_already_holds_is_the_base(self):
        first, second, third, fourth = self.commits
        self.assertEqual(packet_maker.choose_source_base(fourth, [first, second]), second)
        self.assertEqual(packet_maker.choose_source_base(fourth, [second, first]), second)
        self.assertEqual(packet_maker.choose_source_base(third, [first, second, fourth]), second)

    def test_a_server_without_a_usable_cache_gets_the_whole_history(self):
        first, second, third, fourth = self.commits
        self.assertIsNone(packet_maker.choose_source_base(fourth, []))
        self.assertIsNone(packet_maker.choose_source_base(second, [third, fourth]))
        self.assertIsNone(packet_maker.choose_source_base(fourth, ['f' * 40]))

    def test_a_commit_the_server_already_holds_is_sent_against_its_parent(self):
        first, second, third, fourth = self.commits
        self.assertEqual(packet_maker.choose_source_base(fourth, [first, fourth]), third)
        self.assertIsNone(packet_maker.choose_source_base(first, [first]))

    def test_an_incremental_bundle_needs_only_its_base_and_is_smaller(self):
        first, second, third, fourth = self.commits
        full, incremental = self.root / 'full.bundle', self.root / 'incremental.bundle'
        packet_maker.create_bundle(fourth, full)
        packet_maker.create_bundle(fourth, incremental, third)
        self.assertEqual(packet_maker.bundle_prerequisites(full), [])
        self.assertEqual(packet_maker.bundle_prerequisites(incremental), [third])
        self.assertLess(incremental.stat().st_size, full.stat().st_size)
        cache = self.root / 'cache.git'
        subprocess.run(['git', 'init', '--bare', '-q', str(cache)], check=True)
        refused = subprocess.run(['git', '-C', str(cache), 'bundle', 'verify', str(incremental)], capture_output=True, text=True, check=False)
        self.assertNotEqual(refused.returncode, 0)
        seeded = self.root / 'seeded.bundle'
        packet_maker.create_bundle(third, seeded)
        for bundle, head in ((seeded, third), (incremental, fourth)):
            subprocess.run(['git', '-C', str(cache), 'fetch', '-q', '--no-tags', str(bundle), 'HEAD:refs/release/' + head], check=True)
        self.assertEqual(subprocess.run(['git', '-C', str(cache), 'rev-parse', 'refs/release/' + fourth], capture_output=True, text=True, check=True).stdout.strip(), fourth)

    def test_a_cached_commit_on_another_line_of_history_is_not_chosen_as_the_base(self):
        first, second, third, fourth = self.commits
        self.run_git('checkout', '-q', '-b', 'side', first)
        (self.repo / 'side.txt').write_text('side\n')
        self.run_git('add', '-A')
        self.run_git('commit', '-q', '-m', 'side')
        side = self.run_git('rev-parse', 'HEAD')
        self.assertIsNone(packet_maker.choose_source_base(fourth, [side]))
        self.assertEqual(packet_maker.choose_source_base(fourth, [side, first]), first)

    def test_hermes_gets_its_own_whole_bundle_when_it_lacks_the_base(self):
        first, second, third, fourth = self.commits
        ssh = self.root / 'ssh'
        ssh.write_text(FAKE_SSH)
        ssh.chmod(0o755)
        builder_repo = self.root / 'builder-repo'
        subprocess.run(['git', 'clone', '-q', '--no-checkout', str(self.repo), str(builder_repo)], check=True)
        with unittest.mock.patch.dict(os.environ, {'HIMAWARI_PACKET_SSH': str(ssh)}):
            hermes = packet_maker.Hermes('twentyfourth-1234abcd-20261101t010203', packet_maker.load_builder('arm64', 'target', '192.0.2.1'))
            hermes.settings = {**hermes.settings, 'source': str(builder_repo)}
            self.assertTrue(hermes.has_commit(third))
            self.assertFalse(hermes.has_commit('e' * 40))
            materials, work = self.root / 'materials', self.root / 'work'
            materials.mkdir()
            work.mkdir()
            parameters = {'BUNDLE_NAME': 'source-' + fourth[:7] + '.bundle', 'SOURCE_CACHE_COMMITS': [third]}
            shared = packet_maker.make_source_bundles(argparse.Namespace(full_source=False), fourth, parameters, materials, work, hermes)
            self.assertEqual((parameters['SOURCE_BASE_COMMIT'], shared), (third, materials / parameters['BUNDLE_NAME']))
            self.assertEqual(packet_maker.bundle_prerequisites(shared), [third])
            hermes.has_commit = lambda commit: False
            parameters = {'BUNDLE_NAME': 'source-' + fourth[:7] + '.bundle', 'SOURCE_CACHE_COMMITS': [third]}
            separate = packet_maker.make_source_bundles(argparse.Namespace(full_source=False), fourth, parameters, materials, work, hermes)
            self.assertEqual((parameters['SOURCE_BASE_COMMIT'], separate), (third, work / 'builder.bundle'))
            self.assertEqual(packet_maker.bundle_prerequisites(separate), [])
            self.assertEqual(packet_maker.bundle_prerequisites(materials / parameters['BUNDLE_NAME']), [third])

    def test_the_full_source_flag_ships_the_whole_history(self):
        first, second, third, fourth = self.commits
        materials, work = self.root / 'materials', self.root / 'work'
        materials.mkdir()
        work.mkdir()

        class Builder:
            def has_commit(self, commit):
                raise AssertionError('the builder is not asked when the whole history is shipped')
        parameters = {'BUNDLE_NAME': 'source-' + fourth[:7] + '.bundle', 'SOURCE_CACHE_COMMITS': [third]}
        bundle = packet_maker.make_source_bundles(argparse.Namespace(full_source=True), fourth, parameters, materials, work, Builder())
        self.assertEqual((parameters['SOURCE_BASE_COMMIT'], packet_maker.bundle_prerequisites(bundle)), ('', []))

    def test_full_source_together_with_reused_materials_is_refused_before_anything_runs(self):
        arguments = argparse.Namespace(full_source=True, reuse_materials='/earlier/packet')
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_FULL_SOURCE_WITH_REUSE'):
            packet_maker.prepare(arguments)

    def test_discovery_reports_the_releases_the_server_cache_holds(self):
        facts = production_facts(sourceCacheCommits=['b' * 40, 'a' * 40, 'not-a-commit'])
        self.assertEqual(packet_maker.interpret_discovery(facts, INSTANCE)['SOURCE_CACHE_COMMITS'], ['a' * 40, 'b' * 40])
        self.assertEqual(packet_maker.interpret_discovery(production_facts(), INSTANCE)['SOURCE_CACHE_COMMITS'], [])
        self.assertIn('refs/release', packet_maker.discovery_script())
        self.assertEqual(packet_maker.source_cache(INSTANCE), '/opt/himawari/source-cache.git')

    def test_the_cache_fixtures_run_with_the_other_packet_checks(self):
        names = [name for name, command, directory in checks_runner.plan(Path('/packet'), Path('node'), 'python', False, False)]
        self.assertIn('install/verify-source-cache-fixtures.mjs', names)

    def test_the_real_sandbox_boundary_check_runs_on_hermes_from_the_source_checkout(self):
        hermes = {name: (command, directory) for name, command, directory in checks_runner.plan(Path('/packet'), Path('node'), 'python', True, False)}
        self.assertEqual(hermes[checks_runner.SRT_BOUNDARY], (['node', 'packages/runtime-sandbox/scripts/check-srt-boundary.mjs'], 'source'))
        self.assertTrue((HERE.parent.parent / checks_runner.SRT_BOUNDARY).is_file())
        elsewhere = [name for name, command, directory in checks_runner.plan(Path('/packet'), Path('node'), 'python', False, False)]
        self.assertNotIn(checks_runner.SRT_BOUNDARY, elsewhere)

    def test_the_cache_fixtures_pass_against_real_git(self):
        child = subprocess.run(['node', str(HERE / 'packet-template/install/verify-source-cache-fixtures.mjs')], capture_output=True, text=True, check=False, env={**os.environ, 'HIMAWARI_TEST_TEMP_ROOT': str(self.root)})
        self.assertEqual(child.returncode, 0, child.stdout + child.stderr)
        self.assertTrue(json.loads(child.stdout)['passed'])


class TimestampedMigrationTests(unittest.TestCase):
    LEGACY = ['0001_one.sql', '0002_two.sql', '0003_three.sql']
    ENGINE = ''.join('{ sequence: %d, name: "%s", changeSet: "x", phase: "expand" as const, file: "%s" },' % (index + 1, name[5:-4], name) for index, name in enumerate(LEGACY))

    def fake_git(self, files):
        def run(*arguments, binary=False):
            if arguments[0] == 'ls-tree':
                return '\n'.join(packet_maker.MIGRATIONS + '/' + name for name in files)
            if arguments[0] == 'show' and arguments[1].endswith(packet_maker.MIGRATION_ENGINE):
                return self.ENGINE
            if arguments[0] == 'show':
                return 'CREATE TABLE harmless (id TEXT);'
            raise AssertionError(arguments)
        return run

    def plan(self, files, applied, current=None):
        with unittest.mock.patch.object(packet_maker, 'git', self.fake_git(files)), unittest.mock.patch.object(packet_maker, 'preserved_tables', return_value=()), unittest.mock.patch.object(packet_maker, 'check_migration_replay'):
            target = packet_maker.target_schema('c')
            derived = packet_maker.schema_parameters({'COMMIT': 'c', 'TARGET_SCHEMA': target}, {'schema': {'current': len(applied), 'minimumWriter': len(applied)}, 'migrationIds': applied, 'migrationDigests': ['d' + str(index) for index in range(len(applied))], 'migrationNames': ['n' + str(index) for index in range(len(applied))]})
        return target, json.loads(derived['MIGRATION_LEDGER'])

    def test_the_real_replay_check_passes_at_the_repository_head(self):
        packet_maker.check_migration_replay('HEAD')

    def test_the_packet_passes_the_applied_digests_to_the_replay_check(self):
        files = self.LEGACY
        seen = []
        with unittest.mock.patch.object(packet_maker, 'git', self.fake_git(files)), unittest.mock.patch.object(packet_maker, 'preserved_tables', return_value=()), unittest.mock.patch.object(packet_maker, 'check_migration_replay', side_effect=lambda commit, pairs=None: seen.append(pairs)):
            packet_maker.schema_parameters({'COMMIT': 'c', 'TARGET_SCHEMA': 3}, {'schema': {'current': 3, 'minimumWriter': 3}, 'migrationIds': ['0001', '0002', '0003'], 'migrationDigests': ['aa', 'bb', 'cc'], 'migrationNames': ['x', 'y', 'z']})
        self.assertEqual(seen, [['0001:aa:x', '0002:bb:y', '0003:cc:z']])

    def test_a_missing_or_short_digest_list_is_refused_instead_of_skipping_the_check(self):
        base = {'schema': {'current': 3, 'minimumWriter': 3}, 'migrationIds': ['0001', '0002', '0003'], 'migrationNames': ['x', 'y', 'z']}
        with unittest.mock.patch.object(packet_maker, 'git', self.fake_git(self.LEGACY)), unittest.mock.patch.object(packet_maker, 'preserved_tables', return_value=()), unittest.mock.patch.object(packet_maker, 'check_migration_replay'):
            for digests in (None, ['a', 'b'], ['a', 'b', '']):
                state = dict(base)
                if digests is not None:
                    state['migrationDigests'] = digests
                with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_S0_MIGRATION_DIGESTS_INVALID'):
                    packet_maker.schema_parameters({'COMMIT': 'c', 'TARGET_SCHEMA': 3}, state)

    def test_a_missing_or_malformed_name_list_is_refused_instead_of_skipping_the_rename_check(self):
        base = {'schema': {'current': 3, 'minimumWriter': 3}, 'migrationIds': ['0001', '0002', '0003'], 'migrationDigests': ['a', 'b', 'c']}
        with unittest.mock.patch.object(packet_maker, 'git', self.fake_git(self.LEGACY)), unittest.mock.patch.object(packet_maker, 'preserved_tables', return_value=()), unittest.mock.patch.object(packet_maker, 'check_migration_replay'):
            for names in (None, ['x', 'y'], ['x', 'y', ''], ['x', 'y', 'a:b']):
                state = dict(base)
                if names is not None:
                    state['migrationNames'] = names
                with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_S0_MIGRATION_NAMES_INVALID'):
                    packet_maker.schema_parameters({'COMMIT': 'c', 'TARGET_SCHEMA': 3}, state)

    def test_a_commit_whose_migrations_do_not_replay_is_refused(self):
        failed = subprocess.CompletedProcess([], 1, stdout='', stderr='MIGRATION_CONFLICT FULL_REPLAY_FAILS boom')
        with unittest.mock.patch.object(packet_maker.subprocess, 'run', return_value=failed):
            with self.assertRaisesRegex(packet_maker.PacketError, 'MIGRATION_REPLAY_FAILED'):
                packet_maker.check_migration_replay('c')

    def test_timestamped_files_count_toward_the_target_and_are_planned_by_id(self):
        files = self.LEGACY + ['20261114010000_first.sql', '20261114020000_second.sql', '20261114020000_second.meta.json']
        target, ledger = self.plan(files, ['0001', '0002', '0003'])
        self.assertEqual(target, 5)
        self.assertEqual(ledger, [{'sequence': 4, 'name': 'first', 'phase': 'expand'}, {'sequence': 5, 'name': 'second', 'phase': 'expand'}])

    def test_a_late_merging_smaller_id_is_planned_after_the_ones_already_applied(self):
        files = self.LEGACY + ['20261114010000_first.sql', '20261114020000_second.sql']
        _, ledger = self.plan(files, ['0001', '0002', '0003', '20261114020000'])
        self.assertEqual(ledger, [{'sequence': 5, 'name': 'first', 'phase': 'expand'}])

    def test_unrecognized_files_and_foreign_production_ids_are_refused(self):
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_MIGRATION_FILE_NOT_RECOGNIZED bad_file.sql'):
            self.plan(self.LEGACY + ['bad_file.sql'], ['0001', '0002', '0003'])
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_PRODUCTION_HAS_MIGRATIONS_NOT_IN_COMMIT'):
            self.plan(self.LEGACY + ['20261114010000_first.sql'], ['0001', '0002', '0003', '20261114030000'])

    def test_the_same_count_with_a_different_set_is_refused(self):
        with self.assertRaisesRegex(packet_maker.PacketError, 'PACKET_MIGRATION_COUNT_MISMATCH|PACKET_PRODUCTION_HAS_MIGRATIONS_NOT_IN_COMMIT'):
            self.plan(self.LEGACY + ['20261114010000_first.sql'], ['0001', '0002', '0003', '20261114020000'])

    def test_production_in_sync_with_the_commit_needs_no_migration(self):
        files = self.LEGACY + ['20261114010000_first.sql']
        _, ledger = self.plan(files, ['0001', '0002', '0003', '20261114010000'])
        self.assertEqual(ledger, [])


PACKET_TEMPLATE = HERE / 'packet-template'


def template_definitions(relative, names=None, assignments=()):
    tree = ast.parse((PACKET_TEMPLATE / relative).read_text())
    nodes = []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.ClassDef)) and (names is None or node.name in names):
            nodes.append(node)
        elif isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id in assignments for target in node.targets):
            nodes.append(node)
    return nodes


def execute_definitions(relative, nodes, namespace):
    exec(compile(ast.Module(body=nodes, type_ignores=[]), relative, 'exec'), namespace)
    return namespace


def vanishing_walk(vanishing):
    def walk(top, onerror=None, followlinks=False):
        for parent, directories, files in os.walk(top, onerror=onerror, followlinks=followlinks):
            listed = (parent, directories, list(files))
            if vanishing.exists():
                vanishing.unlink()
            yield listed
    return walk


class MaintenanceFailureDetailTest(unittest.TestCase):
    def test_I261128_a_maintenance_step_that_fails_before_its_report_names_the_failed_condition(self):
        source = (PACKET_TEMPLATE / 'maintenance/run-maintenance.mjs').read_text()
        self.assertIn('_MAINTENANCE_PRECHECK_FAILED ${precheckFailureCode(error)}', source)
        start = source.index('export function precheckFailureCode')
        function = source[start:source.index('\n}\n', start) + 3].replace('export function', 'function')
        script = function + '\n'.join([
            'import assert from "node:assert/strict";',
            'const lines = [];',
            'try { assert.equal(1, 2, "FIRST_MAINTENANCE_STOPPED_AUTHORITY_CHANGED"); } catch (error) { lines.push(precheckFailureCode(error)); }',
            'const missing = new Error("ENOENT: no such file"); missing.code = "ENOENT"; missing.path = "/var/lib/x.json"; lines.push(precheckFailureCode(missing));',
            'lines.push(precheckFailureCode(new TypeError("Cannot read properties of undefined")));',
            'console.log(JSON.stringify(lines));',
        ])
        child = subprocess.run(['node', '--input-type=module', '-e', script], capture_output=True, text=True, check=False)
        self.assertEqual(child.returncode, 0, child.stderr)
        self.assertEqual(json.loads(child.stdout), ['FIRST_MAINTENANCE_STOPPED_AUTHORITY_CHANGED', 'ENOENT:/var/lib/x.json', 'TypeError'])

    def test_I261128_an_unexpected_s9_control_failure_records_what_failed_and_where(self):
        import errno
        import re
        import traceback
        relative = 'maintenance/S9-control-files.py'
        self.assertIn("report['failureDetail'] = unexpected_failure_detail(error)", (PACKET_TEMPLATE / relative).read_text())
        namespace = execute_definitions(relative, template_definitions(relative, {'unexpected_failure_detail'}), {'errno': errno, 're': re, 'traceback': traceback})
        detail = namespace['unexpected_failure_detail']

        def raised(error):
            try:
                raise error
            except Exception as caught:
                return detail(caught)

        missing = raised(FileNotFoundError(errno.ENOENT, 'No such file or directory', '/var/lib/himawari/x.json'))
        self.assertEqual((missing['type'], missing['errno'], missing['filename']), ('FileNotFoundError', 'ENOENT', '/var/lib/himawari/x.json'))
        self.assertEqual(raised(KeyError('newUnitSha256'))['key'], 'newUnitSha256')
        self.assertNotIn('key', raised(KeyError('a sentence with spaces')))
        self.assertEqual(raised(RuntimeError('FIRST_S9_SOMETHING:detail'))['code'], 'FIRST_S9_SOMETHING:detail')
        self.assertEqual(raised(ValueError('free text'))['function'], 'raised')

    def test_I261128_step_and_deploy_failure_lines_carry_the_failed_condition(self):
        for relative in ('packet-template/steps/run-step.py',):
            source = (HERE / relative).read_text()
            self.assertIn("'failedCondition', 'failureDetail'", source, relative)


class MaintenanceUnexpectedFailureDetailTest(unittest.TestCase):
    def test_I261128_an_unexpected_maintenance_failure_records_its_message_and_frame(self):
        source = (PACKET_TEMPLATE / 'maintenance/run-maintenance.mjs').read_text()
        self.assertIn('report.failureDetail = unexpectedFailureDetail(error);', source)
        functions = []
        for name in ('precheckFailureCode', 'unexpectedFailureDetail'):
            start = source.index(f'export function {name}')
            functions.append(source[start:source.index('\n}\n', start) + 3].replace('export function', 'function'))
        script = '\n'.join(functions) + '\n'.join([
            'const lines = [];',
            'function load() { throw new TypeError("config.models.limits is not iterable \u2603\\nsecond line"); }',
            'try { load(); } catch (error) { lines.push(unexpectedFailureDetail(error)); }',
            'lines.push(unexpectedFailureDetail("plain"));',
            'console.log(JSON.stringify(lines));',
        ])
        with tempfile.TemporaryDirectory() as directory:
            module = Path(directory) / 'detail.mjs'
            module.write_text(script)
            child = subprocess.run(['node', str(module)], capture_output=True, text=True, check=False)
        self.assertEqual(child.returncode, 0, child.stderr)
        thrown, plain = json.loads(child.stdout)
        self.assertEqual((thrown['code'], thrown['message']), ('TypeError', 'config.models.limits is not iterable ?'))
        self.assertTrue(thrown['frame'].startswith('load ('), thrown)
        self.assertEqual(plain, {'code': 'string'})


class RetiredConfigurationTest(unittest.TestCase):
    def run_node(self, script):
        with tempfile.TemporaryDirectory() as directory:
            module = Path(directory) / 'check.mjs'
            module.write_text(script)
            child = subprocess.run(['node', str(module)], capture_output=True, text=True, check=False)
        self.assertEqual(child.returncode, 0, child.stderr)
        return json.loads(child.stdout)

    def test_I120_the_static_root_config_drops_run_policy_keys_the_new_runtime_no_longer_accepts(self):
        source = (PACKET_TEMPLATE / 'maintenance/maintenance-common.mjs').read_text()
        self.assertIn('  const configuration = structuredClone(original);\n  withoutRetiredConfiguration(configuration);', source)
        start = source.index('export function withoutRetiredConfiguration')
        retired = packet_maker.RETIRED_CONFIGURATION
        function = source[start:source.index('\n}\n', start) + 3].replace('export function', 'function').replace('__PKT_RETIRED_CONFIGURATION_JSON__', json.dumps(retired))
        self.assertNotIn('__PKT_', function)
        aged = {'http': {}, 'memory': {}, 'runPolicy': {'version': '1', 'inbox': {}, 'proactive': {'modelRef': 'm'}}}
        for path, keys in retired.items():
            section = aged
            for part in path.split('.'):
                section = section[part]
            for key in keys:
                section[key] = {'enabled': True}
        removed, configuration, untouched = self.run_node(function + '\n'.join([
            'const configuration = ' + json.dumps(aged) + ';',
            'const removed = withoutRetiredConfiguration(configuration);',
            'const plain = { runPolicy: { version: "1" } };',
            'withoutRetiredConfiguration(plain);',
            'console.log(JSON.stringify([removed, configuration, plain]));',
        ]))
        self.assertEqual(removed, [path + '.' + key for path, keys in retired.items() for key in keys])
        for known in ('runPolicy.museIntake', 'runPolicy.homeUrgency', 'runPolicy.proactive.demoInbox', 'runPolicy.proactive.backoffThreshold'):
            self.assertIn(known, removed)
        self.assertEqual(configuration, {'http': {}, 'memory': {}, 'runPolicy': {'version': '1', 'inbox': {}, 'proactive': {'modelRef': 'm'}}})
        self.assertEqual(untouched, {'runPolicy': {'version': '1'}})

    def test_I120_the_retired_field_list_is_written_once_and_rendered_into_both_scripts(self):
        maintenance = (PACKET_TEMPLATE / 'maintenance/maintenance-common.mjs').read_text()
        switch = (PACKET_TEMPLATE / 'systemd/S7-switch-start-readback.py').read_text()
        fixtures = (PACKET_TEMPLATE / 'systemd/verify-switch-config-fixtures.py').read_text()
        for source in (maintenance, switch, fixtures):
            self.assertEqual(source.count('__PKT_RETIRED_CONFIGURATION_JSON__'), 1)
            for keys in packet_maker.RETIRED_CONFIGURATION.values():
                for key in keys:
                    self.assertNotIn(key, source)
        with tempfile.TemporaryDirectory() as directory:
            packet_maker.render(Path(directory), TWELFTH, only={'maintenance/maintenance-common.mjs', 'systemd/S7-switch-start-readback.py'})
            rendered = json.dumps(packet_maker.RETIRED_CONFIGURATION, separators=(',', ':'))
            self.assertIn('const retired = ' + rendered + ';', (Path(directory) / 'maintenance/maintenance-common.mjs').read_text())
            self.assertIn("json.loads('" + rendered + "')", (Path(directory) / 'systemd/S7-switch-start-readback.py').read_text())

    def test_I120_a_rejected_configuration_field_is_named_in_the_failure_detail(self):
        source = (PACKET_TEMPLATE / 'maintenance/run-maintenance.mjs').read_text()
        functions = []
        for name in ('precheckFailureCode', 'unexpectedFailureDetail'):
            start = source.index(f'export function {name}')
            functions.append(source[start:source.index('\n}\n', start) + 3].replace('export function', 'function'))
        detail = self.run_node('\n'.join(functions) + '\n'.join([
            'const error = new Error("Configuration contains an unknown field"); error.code = "CONFIGURATION_UNKNOWN_FIELD"; error.details = { field: "configuration.runPolicy.museIntake" };',
            'console.log(JSON.stringify(unexpectedFailureDetail(error)));',
        ]))
        self.assertEqual((detail['code'], detail['field']), ('CONFIGURATION_UNKNOWN_FIELD', 'configuration.runPolicy.museIntake'))


class CommandFailureTailTest(unittest.TestCase):
    def test_I120_a_failed_cli_command_reports_the_last_lines_it_printed(self):
        common = (PACKET_TEMPLATE / 'maintenance/maintenance-common.mjs').read_text()
        self.assertEqual(common.count('{ outputTail: commandOutputTail(record) }'), 1)
        self.assertNotIn('assert(output.status === 0 && output.signal === null && !output.error', common)
        maintenance = (PACKET_TEMPLATE / 'maintenance/run-maintenance.mjs').read_text()
        functions = []
        for source, name in ((common, 'commandOutputTail'), (maintenance, 'precheckFailureCode'), (maintenance, 'unexpectedFailureDetail')):
            start = source.index(f'export function {name}')
            functions.append(source[start:source.index('\n}\n', start) + 3].replace('export function', 'function'))
        script = '\n'.join(functions) + '\n'.join([
            'const record = { status: 1, signal: null, errorCode: null, stdout: "", stderr: "a\\nb\\nc\\nd\\ne\\nf\\ng\\nh\\nMIGRATION_REJECTED: ledger changed \\u2603\\n" };',
            'const error = Object.assign(new Error("FIRST_MAINTENANCE_CLI_FAILED"), { outputTail: commandOutputTail(record) });',
            'console.log(JSON.stringify(unexpectedFailureDetail(error)));',
        ])
        with tempfile.TemporaryDirectory() as directory:
            module = Path(directory) / 'tail.mjs'
            module.write_text(script)
            child = subprocess.run(['node', str(module)], capture_output=True, text=True, check=False)
        self.assertEqual(child.returncode, 0, child.stderr)
        detail = json.loads(child.stdout)
        self.assertEqual(detail['code'], 'FIRST_MAINTENANCE_CLI_FAILED')
        self.assertEqual(detail['outputTail']['status'], 1)
        self.assertEqual(detail['outputTail']['lines'], ['d', 'e', 'f', 'g', 'h', 'MIGRATION_REJECTED: ledger changed ?'])

    def test_I120_an_uncaught_assertion_in_a_cli_command_reports_its_message_and_location(self):
        common = (PACKET_TEMPLATE / 'maintenance/maintenance-common.mjs').read_text()
        start = common.index('export function commandOutputTail')
        function = common[start:common.index('\n}\n', start) + 3].replace('export function', 'function')
        with tempfile.TemporaryDirectory() as directory:
            failing = Path(directory) / 'failing-cli.mjs'
            failing.write_text('import assert from "node:assert/strict";\nconst dependencies = { errors: [1] };\nassert.equal(dependencies.errors.length, 0, "SRT_DEPENDENCIES_UNAVAILABLE");\n')
            module = Path(directory) / 'tail.mjs'
            module.write_text('import { spawnSync } from "node:child_process";\n' + function + f'const output = spawnSync(process.execPath, [{json.dumps(str(failing))}], {{ encoding: "utf8" }});\nconsole.log(JSON.stringify(commandOutputTail({{ status: output.status, signal: output.signal, errorCode: null, stdout: output.stdout, stderr: output.stderr }})));\n')
            child = subprocess.run(['node', str(module)], capture_output=True, text=True, check=False)
        self.assertEqual(child.returncode, 0, child.stderr)
        lines = json.loads(child.stdout)['lines']
        self.assertEqual(lines[0], 'AssertionError [ERR_ASSERTION]: SRT_DEPENDENCIES_UNAVAILABLE')
        self.assertTrue(lines[1].startswith('at file://') and lines[1].endswith('failing-cli.mjs:3:8'), lines)


class RestoreControlWithoutManifestTest(unittest.TestCase):
    RELATIVE = 'maintenance/S9-control-files.py'

    def test_I261128_restoring_to_a_release_without_a_manifest_checks_only_the_old_supervisor(self):
        source = (PACKET_TEMPLATE / self.RELATIVE).read_text()
        self.assertIn('for filename in old_root_files(without_manifest):', source)
        namespace = execute_definitions(self.RELATIVE, template_definitions(self.RELATIVE, {'old_root_files'}), {'Path': Path})
        files = namespace['old_root_files']
        self.assertEqual([path.name for path in files(True)], ['pair-supervisor.mjs'])
        self.assertEqual([path.name for path in files(False)], ['runtime-protection.json', 'cloud-protected-prepare.mjs', 'pair-supervisor.mjs'])


class ForcedStopTest(unittest.TestCase):
    RELATIVE = 'systemd/S2-stop-and-inspect.py'

    def settle(self, stopped, after):
        calls = []
        namespace = execute_definitions(self.RELATIVE, template_definitions(self.RELATIVE, {'settle_failed_stop'}), {})
        result = namespace['settle_failed_stop'](stopped, lambda: calls.append('result') or {'Result': 'exit-code', 'ExecMainStatus': '1'}, lambda: calls.append('reset'), lambda: calls.append('show') or after)
        return result, calls

    def test_I261128_a_stop_that_the_old_release_ended_by_force_is_reset_and_counts_as_stopped(self):
        source = (PACKET_TEMPLATE / self.RELATIVE).read_text()
        self.assertIn("stopped, report['stopEndedFailed'] = settle_failed_stop(service(), stop_result, reset_failed, service)", source)
        (stopped, facts), calls = self.settle({'ActiveState': 'failed', 'MainPID': '0'}, {'ActiveState': 'inactive', 'MainPID': '0'})
        self.assertEqual((stopped['ActiveState'], facts['Result'], calls), ('inactive', 'exit-code', ['result', 'reset', 'show']))

    def test_a_clean_stop_is_left_alone(self):
        (stopped, facts), calls = self.settle({'ActiveState': 'inactive', 'MainPID': '0'}, None)
        self.assertEqual((stopped['ActiveState'], facts, calls), ('inactive', None, []))

    def test_a_failed_unit_that_still_has_a_main_process_is_not_reset(self):
        (stopped, facts), calls = self.settle({'ActiveState': 'failed', 'MainPID': '4242'}, None)
        self.assertEqual((stopped['MainPID'], facts, calls), ('4242', None, []))


class MaintenanceImportsTest(unittest.TestCase):
    def test_I120_every_shared_maintenance_function_a_module_calls_is_imported(self):
        common = (PACKET_TEMPLATE / 'maintenance/maintenance-common.mjs').read_text()
        exported = set(re.findall(r'^export (?:async )?function ([A-Za-z0-9_]+)', common, re.M)) | set(re.findall(r'^export const ([A-Za-z0-9_]+)', common, re.M))
        checked = 0
        for path in sorted((PACKET_TEMPLATE / 'maintenance').glob('*.mjs')):
            if path.name == 'maintenance-common.mjs':
                continue
            source = path.read_text()
            imports = re.search(r'import \{([^}]*)\} from "\./maintenance-common\.mjs";', source)
            if not imports:
                continue
            checked += 1
            imported = {name.strip().split(' as ')[-1] for name in imports.group(1).split(',') if name.strip()}
            body = source[imports.end():]
            defined = set(re.findall(r'(?:function|const|let|var) ([A-Za-z0-9_]+)', body))
            used = {name for name in exported if re.search(r'(?<![.\w])' + name + r'\(', body)}
            self.assertEqual(sorted(used - imported - defined), [], path.name)
        self.assertGreater(checked, 0)


class MaintenanceSpaceSamplingTest(unittest.TestCase):
    def test_space_sampling_problems_are_recorded_not_fatal(self):
        source = (PACKET_TEMPLATE / 'maintenance/maintenance-common.mjs').read_text()
        self.assertNotIn('MAINTENANCE_SPACE_SAMPLING_FAILED', source)
        self.assertNotIn('MAINTENANCE_SPACE_SAMPLER_NOT_READY', source)
        self.assertIn('spaceSamplingWarnings: spaceSamplingWarnings(samplerFailure, sampled)', source)


class StartupFailureEventTest(unittest.TestCase):
    RELATIVE = 'systemd/S7-switch-start-readback.py'

    def failure_events(self):
        nodes = template_definitions(self.RELATIVE, {'startup_failure_events'}, assignments={'STARTUP_FAILURE_TERMS', 'STARTUP_NON_FATAL_EVENTS'})
        return execute_definitions(self.RELATIVE, nodes, {})['startup_failure_events']

    def test_a_retrying_diagnostic_does_not_fail_the_switch(self):
        messages = [
            {'component': 'agent-service', 'event': 'memory.embedding_catch_up_failed', 'code': 'EMBEDDING_LOCAL_UNAVAILABLE', 'retryInMs': '30000'},
            {'component': 'agent-service', 'event': 'service.ready'},
            'plain text',
        ]
        self.assertEqual(self.failure_events()(messages), [])

    def test_fatal_startup_events_still_fail_the_switch(self):
        messages = [{'event': name} for name in ['pair.child_exit', 'pair.child_error', 'sandbox_runtime.content_audit_retryable', 'sandbox_runtime.content_audit_failed', 'service.failed', 'authority.lost', 'sandbox.srt_prewarm.failed']]
        self.assertEqual(self.failure_events()(messages), [message['event'] for message in messages])

    def test_an_unlisted_failure_event_fails_the_switch_even_when_it_says_it_will_retry(self):
        self.assertEqual(self.failure_events()([{'component': 'agent-service', 'event': 'future.sync_failed', 'retryInMs': '1000'}]), ['future.sync_failed'])

    def test_a_failed_magpie_model_list_does_not_fail_the_switch(self):
        messages = [{'component': 'agent-service', 'event': 'magpie-models.discovery_failed', 'code': 'unknown'}, {'component': 'agent-service', 'event': 'service.ready'}]
        self.assertEqual(self.failure_events()(messages), [])

    def failure_details(self):
        nodes = template_definitions(self.RELATIVE, {'startup_failure_details'}, assignments={'STARTUP_FAILURE_TERMS', 'STARTUP_NON_FATAL_EVENTS', 'STARTUP_FAILURE_EVENT_FIELDS'})
        return execute_definitions(self.RELATIVE, nodes, {})['startup_failure_details']

    def test_the_switch_failure_names_the_events_that_stopped_it(self):
        messages = [
            {'component': 'agent-service', 'event': 'service.ready'},
            {'component': 'agent-service', 'event': 'memory.embedding_catch_up_failed', 'code': 'EMBEDDING_LOCAL_UNAVAILABLE'},
            {'component': 'agent-service', 'event': 'memory-background.failed', 'work': 'memory-cascade', 'code': 'PORT_NOT_AUTHORITATIVE', 'site': 'modelBudget.reserve', 'text': 'owner said hello'},
            {'component': 'pair-supervisor', 'event': 'pair.child_exit', 'name': 'agent', 'code': 1, 'text': 'owner said hello', 'retry': True},
        ]
        self.assertEqual(self.failure_details()(messages), [{'component': 'agent-service', 'event': 'memory-background.failed', 'work': 'memory-cascade', 'code': 'PORT_NOT_AUTHORITATIVE', 'site': 'modelBudget.reserve'}, {'component': 'pair-supervisor', 'event': 'pair.child_exit', 'name': 'agent', 'code': 1}])
        self.assertEqual(len(self.failure_details()([{'event': 'service.failed'}] * 9)), 5)
        source = (PACKET_TEMPLATE / self.RELATIVE).read_text()
        self.assertIn("SWITCH_STARTUP_FAILURE_EVENT:' + json.dumps(startup_failure_details(messages)", source)

    def journal_message(self):
        nodes = template_definitions(self.RELATIVE, {'journal_message'})
        return execute_definitions(self.RELATIVE, nodes, {'json': json})['journal_message']

    def test_a_journal_line_journald_stored_as_bytes_is_skipped_instead_of_crashing_the_switch(self):
        onnx_warning = list('2026-12-12 19:45:55.506 [W:onnxruntime:onnxruntime-node, device_discovery.cc:146 GetPciBusId] Skipping pci_bus_id\x1b[m'.encode())
        journal_message = self.journal_message()
        self.assertIsNone(journal_message({'MESSAGE': onnx_warning}))
        self.assertIsNone(journal_message({'MESSAGE': 'plain text'}))
        self.assertIsNone(journal_message({}))
        self.assertEqual(journal_message({'MESSAGE': '{"event":"service.ready"}'}), {'event': 'service.ready'})

    def test_the_switch_loop_reads_journal_lines_through_journal_message(self):
        source = (PACKET_TEMPLATE / self.RELATIVE).read_text()
        self.assertIn('message = journal_message(json.loads(line))', source)
        self.assertNotIn("json.loads(entry['MESSAGE'])", source)

    def test_the_switch_loop_uses_the_shared_matcher(self):
        source = (PACKET_TEMPLATE / self.RELATIVE).read_text()
        self.assertIn('failure_events = startup_failure_events(messages)', source)
        self.assertIn('assert.deepEqual(startupFailureEvents(records), [], ', (PACKET_TEMPLATE / 'systemd/S7-startup-readback.mjs').read_text())


class ProductionStartupBudgetTest(unittest.TestCase):
    def test_production_budget_has_headroom_over_measured_starts_and_fits_the_waits(self):
        worker = (HERE.parent.parent / packet_maker.WORKER_SERVICE_MAIN).read_text()
        budget_ms = packet_maker.startup_ready_budget(INSTANCE, worker)
        self.assertGreaterEqual(budget_ms, 2 * 37700)
        switch = (PACKET_TEMPLATE / 'systemd/S7-switch-start-readback.py').read_text()
        deadlines = re.findall(r'deadline = time\.monotonic\(\) \+ ([0-9]+)\n', switch)
        self.assertEqual(len(deadlines), 1)
        self.assertGreater(int(deadlines[0]) * 1000, budget_ms + INSTANCE['startupReadyMarginSeconds'] * 1000)


class HandoverTimingTest(unittest.TestCase):
    def timing(self, stdout):
        source = (HERE / 'packet-template' / 'steps' / 'run-step.py').read_text()
        nodes = [node for node in ast.parse(source).body if isinstance(node, ast.FunctionDef) and node.name in ('failure_tail', 'handover_timing')]
        namespace = {'json': json}
        exec(compile(ast.Module(body=nodes, type_ignores=[]), 'run-step.py', 'exec'), namespace)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'step.stdout'
            path.write_text(stdout)
            return namespace['handover_timing'](path)

    def test_the_deploy_log_shows_where_a_handover_spent_its_time(self):
        receipt = {'passed': True, 'receipt': '/x', 'standby': {'generation': 'g', 'pids': {'agent': 1}, 'steps': {'agent': ['standby']}, 'seconds': 2.1}, 'snapshot': {'seconds': 4.5, 'path': '/var/lib/x'}, 'takeover': {'seconds': 1.8, 'oldReleaseAskedToLeaveToNewReadyMs': 1650}, 'observation': {'healthy': True, 'seconds': 30.2, 'checks': 50}, 'oldReleaseStillServing': False}
        self.assertEqual(self.timing('noise\n' + json.dumps(receipt) + '\n'), {'standbySeconds': 2.1, 'snapshot': {'seconds': 4.5}, 'takeover': {'seconds': 1.8, 'oldReleaseAskedToLeaveToNewReadyMs': 1650}, 'observationSeconds': 30.2, 'oldReleaseStillServing': False})

    def test_a_handover_that_printed_no_receipt_prints_no_timing(self):
        self.assertIsNone(self.timing('not json\n'))
        self.assertIsNone(self.timing(''))

    def test_the_timing_reads_the_keys_the_handover_prints(self):
        handover = (HERE / 'packet-template' / 'systemd' / 'S7-handover.py').read_text()
        for key in ('standby', 'snapshot', 'takeover', 'observation', 'oldReleaseStillServing'):
            self.assertIn("'" + key + "': ", handover[handover.rindex('print(json.dumps({'):])
        self.assertIn("'seconds': round(time.time() - started, 3)}", handover)


if __name__ == '__main__':
    unittest.main()




class MaintenanceProductionTargetsTest(RenderedPacket):
    TAG = '[PG-2]'

    def test_maintenance_fixtures_pass_with_every_config_target_andy_production_sets(self):
        targets = INSTANCE['configTargets']
        self.assertTrue(targets.get('speech') and targets.get('computers') and targets.get('appConnections') and targets.get('applePush'))
        packet = self.render(TARGET_SPEECH_JSON=packet_maker.speech_target(targets.get('speech')),
                             TARGET_RUN_POLICY_JSON=packet_maker.run_policy_target(targets.get('computers'), targets.get('appConnections'), targets.get('applePush')),
                             TARGET_SECRET_REFERENCES_JSON=packet_maker.secret_references_target(targets.get('appConnections'), targets.get('applePush')))
        self.assertEqual({secret['purpose'] for secret in json.loads(packet_maker.secret_references_target(targets.get('appConnections'), targets.get('applePush')))}, {'app-connection-client', 'apple-push'})
        scratch = self.root / 'fixture-temp-production-targets'
        scratch.mkdir()
        result = subprocess.run([shutil.which('node'), str(packet / 'maintenance' / 'verify-fixtures.mjs')], capture_output=True, text=True, cwd=HERE.parents[1], env={**os.environ, 'HIMAWARI_TEST_TEMP_ROOT': str(scratch)}, check=False)
        self.assertEqual(result.returncode, 0, result.stderr[-2000:])

    def test_I120_the_backup_step_first_merges_what_a_forced_stop_left_and_waits_out_its_lease(self):
        runner = (PACKET_TEMPLATE / 'maintenance/run-maintenance.mjs').read_text()
        backup = runner[runner.index('if (action === "S3_COPY51") {'):runner.index('} else if (action === "S7_CONFIG_APPLY")')]
        self.assertLess(backup.index('await settleDatabaseAfterStop({'), backup.index('readMaintenanceState('))
        self.assertIn('requireStopInspection: () => requireFreshInspection({ mode: "stop" })', backup)
        self.assertIn('readLeaseExpiry: unreleasedLeaseExpiry', backup)
        packet = self.render()
        scratch = self.root / 'fixture-temp-after-stop'
        scratch.mkdir()
        result = subprocess.run([shutil.which('node'), str(packet / 'maintenance' / 'verify-sidecar-tidy-fixtures.mjs')], capture_output=True, text=True, cwd=HERE.parents[1], env={**os.environ, 'HIMAWARI_TEST_TEMP_ROOT': str(scratch)}, check=False)
        report = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual([(case['name'], case.get('error')) for case in report['cases'] if not case['passed']], [], result.stderr[-2000:])
        self.assertEqual(result.returncode, 0, str(report.get('fatal')) + result.stderr[-2000:])
        self.assertEqual(sorted(case['name'].split(' ')[0] for case in report['cases'] if case['name'].startswith('G')), ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8'])


class ComputerCheckAlwaysNamesNewReleaseTest(unittest.TestCase):
    TAG = '[I-261212-drea]'

    def test_every_computer_call_names_the_new_release(self):
        node = shutil.which('node')
        if node is None:
            self.skipTest('node is not installed')
        with tempfile.TemporaryDirectory(dir='/tmp') as directory:
            root = Path(directory)
            runtime = root / 'release' / 'lib' / 'himawari-agent'
            runner = runtime / 'node_modules/@himawari-agent/agent-service/dist/capability-programs/container-pi-main.js'
            runner.parent.mkdir(parents=True)
            runner.write_text('')
            socket_path = str(root / 'c.sock')
            config = root / 'config.json'
            config.write_text(json.dumps({'runPolicy': {'userComputers': {'socketPath': socket_path}}}))
            requests = []
            server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            server.bind(socket_path)
            server.listen(16)
            server.settimeout(30)

            def serve():
                while True:
                    try:
                        connection, _ = server.accept()
                    except OSError:
                        return
                    with connection:
                        data = b''
                        while not data.endswith(b'\n'):
                            chunk = connection.recv(65536)
                            if not chunk:
                                break
                            data += chunk
                        requests.append(json.loads(data))
                        connection.sendall(json.dumps({'ok': True, 'result': {'exitCode': 0, 'stdout': '', 'stderr': ''}}).encode())

            thread = threading.Thread(target=serve, daemon=True)
            thread.start()
            try:
                subprocess.run([node, str(HERE / 'packet-template' / 'acceptance' / 'S6-computer-check.mjs'), str(config), str(runtime)], capture_output=True, text=True, timeout=60)
            finally:
                server.close()
                thread.join(5)
        self.assertEqual(len(requests), 8, self.TAG)
        self.assertEqual([request['params'].get('runtime') for request in requests], [str(runtime)] * len(requests), self.TAG)


class SystemdShowWithoutStartPreTest(RenderedPacket):
    TAG = '[I-261212-tkzw]'
    OUTPUT = 'ActiveState=inactive\nMainPID=0\nFragmentPath=/etc/systemd/system/himawari-prod.service\nUser=himawari-prod\nGroup=himawari-prod\nUMask=0022\nNoNewPrivileges=yes\nCapabilityBoundingSet=\nAmbientCapabilities=\nExecStart={ path=/opt/himawari/node/bin/node ; argv[]=/opt/himawari/node/bin/node x ; ignore_errors=no }\nEnvironment=PATH=/usr/bin\n'

    def function(self, path, name, namespace):
        tree = ast.parse(path.read_text())
        node = next(item for item in tree.body if isinstance(item, ast.FunctionDef) and item.name == name)
        fake = unittest.mock.Mock()
        fake.check_output.return_value = self.OUTPUT
        scope = {'subprocess': fake, **namespace}
        exec(compile(ast.Module(body=[node], type_ignores=[]), str(path), 'exec'), scope)
        return scope[name]

    def test_I261212_a_unit_without_exec_start_pre_reads_as_an_empty_start_pre(self):
        packet = self.render()
        switch = self.function(packet / 'systemd' / 'S7-switch-start-readback.py', 'show', {'unit': 'himawari-prod.service'})()
        self.assertEqual(switch['ExecStartPre'], '')
        self.assertEqual(switch['UnsetEnvironment'], '')
        self.assertIn('node x', switch['ExecStart'])
        restore = self.function(packet / 'maintenance' / 'S9-control-files.py', 'service', {'require': lambda condition, code: None, 'UNIT': Path('/etc/systemd/system/himawari-prod.service')})()
        self.assertEqual(restore['ExecStartPre'], '')

    def test_I261212_a_switch_failure_that_is_not_a_named_refusal_keeps_what_was_missing(self):
        source = (PACKET_TEMPLATE / 'systemd' / 'S7-switch-start-readback.py').read_text()
        self.assertIn("'detail': repr(error)[:300]", source)
