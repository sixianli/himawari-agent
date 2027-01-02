import json
from pathlib import Path
import sys
import types
import unittest
import unittest.mock

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import handover

OLD, NEW = '/releases/old', '/releases/new'
AGENT = 'agent-service'
STANDING_BY = [(1, {'event': 'startup.step', 'step': 'standby'}), (2, {'event': 'startup.step', 'step': 'memory-embedding-warm'})]
TITLE_FAILED = {'event': 'thread-title.failed', 'code': 'PORT_CONFLICT'}


class Checks:
    node, uid, gid, deployment, socket = '/node', 999, 988, 'production', '/run/active.sock'

    def __init__(self, machine):
        self.machine = machine
        self.snapshot_failure = None
        self.doctor_answer = {'schemaVersion': 1, 'command': 'doctor', 'deploymentId': 'production', 'configurationSchema': 'himawari.configuration.v1', 'ready': False, 'dependencies': {'authority': 'available', 'schema': 'available', 'sqlite': 'available', 'payload': 'available', 'memory': 'available', 'identity': 'unavailable'}}

    def authority(self):
        return {'status': 'active', 'authorityEpoch': 3, 'fencingToken': self.machine.fence}

    def before_the_old_release_leaves(self):
        self.machine.log.append('snapshot')
        if self.snapshot_failure:
            raise RuntimeError(self.snapshot_failure)

    def doctor(self):
        return self.doctor_answer


class Supervisor:
    def __init__(self):
        self.clock = 1000.0
        self.entries = []
        self.log = []
        self.fence = 41
        self.generations = {'g0': {'folder': OLD, 'pid': 100, 'current': True}}
        self.current, self.next = 'g0', None
        self.starting = {OLD: list(STANDING_BY), NEW: list(STANDING_BY)}
        self.ready = {'event': 'service.ready', 'deploymentId': 'production', 'authorityEpoch': 3}
        self.taking_over = [(1, {'event': 'startup.step', 'step': 'workspace-synced'}), (2, self.ready)]
        self.leaving_seconds = 2
        self.leaving_says = []
        self.hears = True
        self.can_hand_over_now = True
        self.silent_after = None
        self.old_started_again_at = 0
        self.changed_process = {}
        self.listening = True

    def now(self):
        return self.clock

    def pause(self, seconds):
        self.clock += seconds

    def say(self, at, pid, message):
        self.entries.append(({'__REALTIME_TIMESTAMP': str(int((self.clock + at) * 1e6)), '_PID': str(pid)}, message))

    def supervise(self, at, event, **fields):
        self.say(at, 10, {'component': 'pair-supervisor', 'event': event, **fields})

    def journal(self, since):
        return sorted(((entry, message) for entry, message in self.entries if since - 1 <= handover.seconds(entry) <= self.clock), key=lambda item: handover.seconds(item[0]))

    def show(self):
        return {'ActiveState': 'active', 'MainPID': '10', 'InvocationID': 'i'}

    def can_hand_over(self, state):
        return self.can_hand_over_now

    def ask(self, request):
        action, request_id = request['action'], request['requestId']
        self.log.append(action + (' ' + request['prefix'] if 'prefix' in request else ''))
        if not self.hears:
            return
        self.supervise(0, 'pair.handover_received', requestId=request_id, action=action)
        if action == 'start-next':
            name = 'g' + str(len(self.generations))
            self.generations[name] = {'folder': request['prefix'], 'pid': 100 + len(self.generations)}
            self.next = name
            self.old_started_again_at = self.clock if request['prefix'] == self.generations['g0']['folder'] else 0
            self.supervise(0, 'pair.child_spawned', name='agent', generation=name, prefix=request['prefix'], pid=self.generations[name]['pid'])
            self.supervise(0, 'pair.next_started', requestId=request_id, generation=name, current=self.current)
            for at, message in self.starting[request['prefix']]:
                self.say(at, self.generations[name]['pid'], {'component': AGENT, **message})
        elif action == 'retire-current':
            old, self.current, self.next = self.current, self.next, None
            pid = self.generations[old]['pid']
            self.supervise(0, 'pair.retiring', requestId=request_id, generation=old, current=self.current)
            self.supervise(0, 'pair.child_stop_requested', name='agent', generation=old, pid=pid)
            for at, message in self.leaving_says:
                self.say(at, pid, {'component': AGENT, **message})
            if self.leaving_seconds > 30:
                self.supervise(30, 'pair.retire_extended', generation=old, waitMs=(self.leaving_seconds - 30) * 1000)
            self.supervise(self.leaving_seconds, 'pair.child_exit', name='agent', generation=old, pid=pid, code=0)
            self.supervise(self.leaving_seconds, 'pair.retired', generation=old, current=self.current)
            self.fence += 1
            for at, message in self.taking_over:
                fields = {'fencingToken': self.fence, **message} if message['event'] == 'service.ready' else message
                self.say(self.leaving_seconds + at, self.generations[self.current]['pid'], {'component': AGENT, **fields})
        else:
            self.next = None

    def forget_requests(self):
        self.log.append('forget')

    def process(self, pid):
        folder = next(generation['folder'] for generation in self.generations.values() if generation['pid'] == pid)
        return {'uid': {'999'}, 'gid': {'988'}, 'NoNewPrivs': '1', 'CapEff': '0' * 16, 'CapBnd': '0' * 16, 'parent': '10', 'executable': '/node', 'arguments': ['node', folder + '/lib/main.js', '--config', folder + '/config.json'], **self.changed_process}

    def listens(self, pid, path):
        return self.listening

    def answers(self, path):
        return self.silent_after is None or self.clock < self.old_started_again_at + self.silent_after

    @property
    def serving_folder(self):
        return self.generations[self.current]['folder']


class HandoverTest(unittest.TestCase):
    TAG = '[ADR 0447]'

    def setUp(self):
        self.machine = Supervisor()
        self.checks = Checks(self.machine)

    def perform(self):
        return handover.Handover(self.machine, OLD, NEW, 90, self.machine.pause, self.machine.now).perform(self.checks)

    def assert_old_release_untouched(self, reason):
        code, report = self.perform()
        self.assertEqual(code, handover.UNTOUCHED)
        self.assertRegex(report['stopped'], reason)
        self.assertNotIn('retire-current', self.machine.log)
        self.assertEqual(self.machine.serving_folder, OLD)

    def test_the_new_release_warms_up_beside_the_old_one_and_takes_over_only_after_the_snapshot(self):
        code, report = self.perform()
        self.assertEqual(code, 0)
        self.assertEqual(self.machine.log, ['start-next ' + NEW, 'snapshot', 'retire-current', 'start-next ' + OLD, 'abort-next', 'forget'])
        self.assertEqual(self.machine.serving_folder, NEW)
        self.assertEqual(report['takeover']['oldReleaseAskedToLeaveToNewReadyMs'], 4000)
        self.assertEqual(report['takeover']['oldRelease']['leftAfterMs'], 2000)
        self.assertEqual(report['watched']['healthy'], True)

    def test_a_supervisor_that_cannot_hand_over_is_left_alone(self):
        self.machine.can_hand_over_now = False
        self.assert_old_release_untouched('RUNNING_SERVICE_CANNOT_HAND_OVER')
        self.assertEqual(self.machine.log, ['forget'])

    def test_a_supervisor_that_does_not_answer_leaves_the_old_release_serving(self):
        self.machine.hears = False
        self.assert_old_release_untouched('SUPERVISOR_DID_NOT_HEAR')

    def test_a_new_release_that_never_warms_up_does_not_replace_the_old_one(self):
        self.machine.starting[NEW] = STANDING_BY[:1]
        self.assert_old_release_untouched('STANDBY_DEADLINE_EXCEEDED')
        self.assertEqual(self.machine.log[-2:], ['abort-next', 'forget'])

    def test_a_new_release_that_fails_while_warming_up_does_not_replace_the_old_one(self):
        self.machine.starting[NEW] = [*STANDING_BY[:1], (2, {'event': 'memory.embedding_warm_up_failed', 'code': 'EMBEDDING_ARTIFACT_DIGEST_MISMATCH'})]
        self.assert_old_release_untouched('STANDBY_FAILED .*EMBEDDING_ARTIFACT_DIGEST_MISMATCH')

    def test_a_new_release_that_opens_the_database_too_early_does_not_replace_the_old_one(self):
        self.machine.starting[NEW] = [*STANDING_BY[:1], (1, {'event': 'startup.step', 'step': 'state-opened'})]
        self.assert_old_release_untouched('NEW_RELEASE_TOOK_OVER_BEFORE_THE_OLD_ONE_LEFT')

    def test_a_snapshot_that_fails_keeps_the_old_release(self):
        self.checks.snapshot_failure = 'SNAPSHOT_NOT_REPORTED'
        self.assert_old_release_untouched('SNAPSHOT_NOT_REPORTED')

    def test_an_old_release_that_was_granted_time_to_finish_is_waited_for(self):
        self.machine.leaving_seconds = 120
        code, report = self.perform()
        self.assertEqual((code, report['takeover']['oldRelease']['leftAfterMs']), (0, 120000))

    def test_the_report_says_how_the_old_release_left(self):
        self.machine.leaving_says = [(0, {'event': 'runs.handover_settling', 'waitMs': 1500}), (1, {'event': 'http.closed', 'connections': 7, 'requests': 2, 'cut': 0}), (1, {'event': 'service.stop_step_stuck', 'resource': 'http', 'phase': 'drain'})]
        _, report = self.perform()
        self.assertEqual(report['takeover']['oldRelease'], {'leftAfterMs': 2000, 'killed': False, 'settledForMs': 1500, 'connections': {'connections': 7, 'requests': 2, 'cut': 0}, 'stuckSteps': ['http:drain']})

    def test_a_new_release_that_fails_after_the_old_one_left_is_reported_as_a_failure(self):
        for event in ('startup.failed', 'service.failed'):
            with self.subTest(event=event):
                self.setUp()
                self.machine.taking_over = [(1, {'event': event, 'code': 'X'})]
                with self.assertRaisesRegex(handover.HandoverFailed, 'TAKEOVER_FAILED .*' + event):
                    self.perform()

    def test_a_background_job_that_fails_once_the_new_release_works_does_not_undo_the_deploy(self):
        self.machine.taking_over = [self.machine.taking_over[0], (2, TITLE_FAILED), self.machine.taking_over[1]]
        code, report = self.perform()
        self.assertEqual((code, [failure['event'] for failure in report['watched']['backgroundFailures']]), (0, ['thread-title.failed']))

    def test_the_same_failure_before_the_new_release_works_counts(self):
        self.machine.taking_over = [(0.5, TITLE_FAILED), *self.machine.taking_over]
        with self.assertRaisesRegex(handover.HandoverFailed, 'TAKEOVER_FAILED .*thread-title.failed'):
            self.perform()

    def test_a_new_release_that_is_not_the_process_it_should_be_is_refused(self):
        for change, named in (({'uid': {'0'}}, 'uid'), ({'CapEff': '1' * 16}, 'CapEff'), ({'arguments': ['node', NEW + '/lib/main.js', '--config', '/etc/himawari/config.json']}, 'config argument'), ({'arguments': ['node', OLD + '/lib/main.js', '--config', NEW + '/config.json']}, 'program argument')):
            with self.subTest(named=named):
                self.setUp()
                self.machine.changed_process = change
                with self.assertRaisesRegex(handover.HandoverFailed, 'NEW_RELEASE_NOT_AS_EXPECTED .*' + named):
                    self.perform()

    def test_a_new_release_that_does_not_hold_the_socket_or_the_write_authority_or_its_database_is_refused(self):
        def no_socket():
            self.machine.listening = False

        def old_fence():
            self.machine.ready['fencingToken'] = 41

        def no_database():
            self.checks.doctor_answer['dependencies'] = {**self.checks.doctor_answer['dependencies'], 'sqlite': 'unavailable'}

        for spoil, named in ((no_socket, 'socket /run/active.sock'), (old_fence, 'fencingToken'), (no_database, 'doctor dependencies')):
            with self.subTest(named=named):
                self.setUp()
                spoil()
                with self.assertRaisesRegex(handover.HandoverFailed, 'NEW_RELEASE_NOT_AS_EXPECTED .*' + named):
                    self.perform()

    def test_a_new_release_that_stops_answering_hands_back_to_the_warm_old_one(self):
        self.machine.silent_after = 1
        code, report = self.perform()
        self.assertEqual((code, report['watched']['healthy'], self.machine.serving_folder), (handover.HANDED_BACK, False, OLD))
        self.assertEqual(self.machine.log[-3:], ['start-next ' + OLD, 'retire-current', 'forget'])

    def test_a_new_release_that_stops_answering_before_the_old_one_is_warm_is_a_failure(self):
        self.machine.silent_after = 0
        with self.assertRaisesRegex(handover.HandoverFailed, 'NEW_RELEASE_UNHEALTHY_WITHOUT_A_WARM_OLD_RELEASE'):
            self.perform()


class FailureEventsTest(unittest.TestCase):
    TAG = '[I-120]'

    def failures(self, *messages):
        started = [{'component': 'pair-supervisor', 'event': 'pair.next_started', 'requestId': 'r1', 'generation': 'new'}, {'component': 'pair-supervisor', 'event': 'pair.child_spawned', 'generation': 'new', 'name': 'agent', 'pid': 201}]
        return handover.generation_view([({'_PID': '201', '__REALTIME_TIMESTAMP': '1'}, message) for message in [*started, *messages]], 'r1')['failures']

    def test_work_the_service_tries_again_by_itself_does_not_fail_the_handover(self):
        for event in ('memory.embedding_catch_up_failed', 'magpie-models.discovery_failed'):
            self.assertEqual(self.failures({'component': AGENT, 'event': event, 'code': 'LATER'}, {'component': AGENT, 'event': 'service.ready'}), [], event)

    def test_fatal_and_unlisted_events_fail_the_handover_and_are_named_without_their_text(self):
        events = ['future.sync_retryable', 'service.failed', 'future.place_lost', 'future.prewarm.failed']
        self.assertEqual([failure['event'] for failure in self.failures(*[{'component': AGENT, 'event': event} for event in events])], events)
        self.assertEqual(self.failures({'component': AGENT, 'event': 'future.sync_failed', 'code': 'LATER', 'retryInMs': '1000', 'text': 'owner said hello'}), [{'component': AGENT, 'event': 'future.sync_failed', 'code': 'LATER'}])


class MachineTest(unittest.TestCase):
    TAG = '[I-261212-tkzw]'

    def answered(self, output, ask):
        with unittest.mock.patch.object(handover.subprocess, 'run', return_value=types.SimpleNamespace(stdout=output)):
            return ask(handover.Machine('himawari-prod.service', '/etc/himawari/handover.json'))

    def test_a_journal_line_journald_stored_as_bytes_is_skipped_instead_of_crashing_the_handover(self):
        lines = [{'MESSAGE': list('Skipping pci_bus_id\x1b[m'.encode())}, {'MESSAGE': 'plain text'}, {}, {'MESSAGE': '[1]'}, {'MESSAGE': '{"event":"service.ready"}'}]
        entries = self.answered(''.join(json.dumps(line) + '\n' for line in lines), lambda machine: machine.journal(5.0))
        self.assertEqual([message for _, message in entries], [{'event': 'service.ready'}])

    def test_I261212_a_property_systemd_leaves_out_reads_as_empty(self):
        self.assertEqual(self.answered('ActiveState=active\nMainPID=4242\n', lambda machine: machine.show()), {'ActiveState': 'active', 'MainPID': '4242', 'InvocationID': ''})


if __name__ == '__main__':
    unittest.main(verbosity=2)
