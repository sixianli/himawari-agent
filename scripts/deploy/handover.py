import http.client
import json
import os
from pathlib import Path
import socket
import stat
import subprocess
import time
import uuid

import release

UNTOUCHED = 11
HANDED_BACK = 12
HEARD_WITHIN_SECONDS = 15
STANDBY = {'standby'}
WARM = STANDBY | {'memory-embedding-warm'}
TAKEN_OVER = {'state-opened', 'authority-claimed'}
IN_SERVICE = 'workspace-synced'
FAILURE_TERMS = ('failed', 'failure', 'error', 'timeout', 'lost', 'quarantined', 'child_exit', 'child_error', 'retryable')
NON_FATAL_EVENTS = frozenset({'memory.embedding_catch_up_failed', 'magpie-models.discovery_failed'})
OWN_FAILURE_EVENTS = frozenset({'service.failed', 'runtime.failed', 'authority.lost', 'authority.lost_handler_failed'})
HEALTHY = {'authority': 'available', 'schema': 'available', 'sqlite': 'available', 'payload': 'available', 'memory': 'available', 'identity': 'unavailable'}
NO_CAPABILITIES = '0' * 16


class HandoverFailed(Exception):
    def __init__(self, code, detail=''):
        super().__init__((code + ' ' + str(detail)).strip())
        self.code = code


def fail(code, detail=''):
    raise HandoverFailed(code, detail)


def seconds(entry):
    return int(entry['__REALTIME_TIMESTAMP']) / 1e6


def from_supervisor(entries):
    return [(entry, message) for entry, message in entries if message.get('component') == 'pair-supervisor']


def generation_view(entries, request_id):
    view = {'generation': None, 'prefix': None, 'pid': None, 'steps': set(), 'ready': [], 'readyAt': None, 'failures': [], 'backgroundFailures': [], 'retired': False, 'retiringAt': None, 'migrated': None}
    said = from_supervisor(entries)
    view['generation'] = next((message.get('generation') for _, message in said if message.get('event') == 'pair.next_started' and message.get('requestId') == request_id), None)
    for entry, message in said:
        event, own = message.get('event'), message.get('generation') is not None and message.get('generation') == view['generation']
        if event in ('pair.handover_rejected', 'pair.next_failed') and (own or message.get('requestId') == request_id):
            view['failures'].append({key: message.get(key) for key in ('event', 'code', 'name')})
        if event in ('pair.child_exit', 'pair.child_error') and own:
            view['failures'].append({key: message.get(key) for key in ('event', 'code', 'signal')})
        if event == 'pair.child_spawned' and own:
            view['pid'], view['prefix'] = message.get('pid'), message.get('prefix')
        if view['generation'] is not None and message.get('current') == view['generation']:
            view['retired'] = view['retired'] or event == 'pair.retired'
            view['retiringAt'] = seconds(entry) if event == 'pair.retiring' else view['retiringAt']
    for entry, message in entries:
        if view['pid'] is None or str(entry.get('_PID')) != str(view['pid']):
            continue
        event = str(message.get('event', ''))
        if event == 'startup.step':
            view['steps'].add(message.get('step'))
        if event == 'startup.migrated':
            view['migrated'] = {key: message.get(key) for key in ('migrations', 'runMs')}
        if event == 'service.ready':
            view['ready'].append(message)
            view['readyAt'] = seconds(entry)
        if event not in NON_FATAL_EVENTS and any(term in event.lower() for term in FAILURE_TERMS):
            background = IN_SERVICE in view['steps'] and event not in OWN_FAILURE_EVENTS
            view['backgroundFailures' if background else 'failures'].append({key: message.get(key) for key in ('component', 'event', 'code', 'step') if isinstance(message.get(key), (str, int))})
    return view


def leaving_view(entries, generation):
    said = [(seconds(entry), message) for entry, message in from_supervisor(entries)]
    asked_at, asked = next(((at, message) for at, message in said if message.get('event') == 'pair.retiring' and message.get('current') == generation), (None, None))
    if asked is None:
        return None
    own = [(at, message) for at, message in said if at >= asked_at and message.get('generation') == asked.get('generation')]
    left_at = next((at for at, message in own if message.get('event') == 'pair.retired'), None)
    pids = {str(message.get('pid')) for _, message in own if message.get('event') == 'pair.child_stop_requested'}
    words = [message for entry, message in entries if str(entry.get('_PID')) in pids]
    closed = next((message for message in words if message.get('event') == 'http.closed'), {})
    return {
        'leftAfterMs': round((left_at - asked_at) * 1000) if left_at is not None else None,
        'killed': any(message.get('event') == 'pair.retire_timeout' for _, message in own),
        'settledForMs': next((message.get('waitMs') for message in words if message.get('event') == 'runs.handover_settling'), None),
        'connections': {name: closed[name] for name in ('connections', 'requests', 'webSockets', 'chromeSockets', 'waitedMs', 'cut') if name in closed},
        'stuckSteps': [str(message.get('resource')) + ':' + str(message.get('phase')) for message in words if message.get('event') == 'service.stop_step_stuck'],
    }


def granted_leaving_seconds(entries, generation):
    return max((message['waitMs'] / 1000 for _, message in from_supervisor(entries) if message.get('event') == 'pair.retire_extended' and message.get('generation') != generation), default=0)


def standing_by(view, wanted=STANDBY):
    if view['steps'] & TAKEN_OVER:
        fail('NEW_RELEASE_TOOK_OVER_BEFORE_THE_OLD_ONE_LEFT')
    return view['pid'] is not None and view['steps'] >= wanted


def warmed_up(view):
    return standing_by(view, WARM)


def serving(view):
    return bool(view['ready']) and view['retired']


def doctor_problems(answer, deployment):
    wanted = {'schemaVersion': 1, 'command': 'doctor', 'deploymentId': deployment, 'configurationSchema': 'himawari.configuration.v1', 'ready': False, 'dependencies': HEALTHY}
    return sorted(key for key in {*answer, *wanted} if answer.get(key) != wanted.get(key))


def process_problems(process, prefix, config, node, uid, gid, supervisor):
    wanted = {'uid': {str(uid)}, 'gid': {str(gid)}, 'NoNewPrivs': '1', 'CapEff': NO_CAPABILITIES, 'CapBnd': NO_CAPABILITIES, 'parent': supervisor, 'executable': node}
    problems = [key for key, value in wanted.items() if process.get(key) != value]
    arguments = process.get('arguments', [])
    if ('--config', str(config)) not in zip(arguments, arguments[1:]):
        problems.append('config argument')
    if not any(argument.startswith(str(prefix) + '/lib/') for argument in arguments):
        problems.append('program argument')
    return problems


def startup_problems(view, before, after, deployment):
    if len(view['ready']) != 1:
        return ['ready ' + str(len(view['ready'])) + ' times']
    ready = view['ready'][0]
    problems = [key for key, value in (('deploymentId', deployment), ('authorityEpoch', after['authorityEpoch']), ('fencingToken', after['fencingToken'])) if ready.get(key) != value]
    if after['authorityEpoch'] != before['authorityEpoch'] or after['fencingToken'] <= before['fencingToken'] or after['status'] != 'active':
        problems.append('write authority ' + json.dumps({'before': before, 'after': after}))
    return problems


def read_process(pid):
    place = Path('/proc') / str(pid)
    status = dict(line.split(':', 1) for line in (place / 'status').read_text().splitlines() if ':' in line)
    return {
        'uid': set(status['Uid'].split()),
        'gid': set(status['Gid'].split()),
        **{key: status[key].strip() for key in ('NoNewPrivs', 'CapEff', 'CapBnd')},
        'parent': status['PPid'].strip(),
        'executable': os.path.realpath(place / 'exe'),
        'arguments': (place / 'cmdline').read_text().split('\0'),
    }


def listens_on(pid, path):
    inodes = {line.split()[6] for line in Path('/proc/net/unix').read_text().splitlines()[1:] if line.split()[3] == '00010000' and line.split()[7:] == [str(path)]}
    held = set()
    for entry in (Path('/proc') / str(pid) / 'fd').iterdir():
        try:
            held.add(os.readlink(entry))
        except FileNotFoundError:
            continue
    info = os.lstat(path)
    private = stat.S_ISSOCK(info.st_mode) and info.st_uid == os.stat(Path('/proc') / str(pid)).st_uid and stat.S_IMODE(info.st_mode) == 0o600
    return private and bool(inodes) and all('socket:[' + inode + ']' in held for inode in inodes)


class UnixConnection(http.client.HTTPConnection):
    def __init__(self, path, timeout):
        super().__init__('localhost', timeout=timeout)
        self.path = str(path)

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


def answers_ready(path, timeout=5):
    connection = UnixConnection(path, timeout)
    try:
        connection.request('GET', '/health/ready')
        return connection.getresponse().status == 200
    except (OSError, http.client.HTTPException):
        return False
    finally:
        connection.close()


class Machine:
    def __init__(self, unit, handover_file):
        self.unit = unit
        self.handover_file = Path(handover_file)

    def show(self):
        names = ['ActiveState', 'MainPID', 'InvocationID']
        output = subprocess.run(['/usr/bin/systemctl', 'show', self.unit, '--property=' + ','.join(names)], capture_output=True, text=True, check=True, timeout=15).stdout
        return {name: '' for name in names} | dict(line.split('=', 1) for line in output.splitlines() if '=' in line)

    def can_hand_over(self, state):
        return state['ActiveState'] == 'active' and state['MainPID'].isdigit() and int(state['MainPID']) > 1 and str(self.handover_file) in read_process(state['MainPID'])['arguments']

    def journal(self, since):
        output = subprocess.run(['/usr/bin/journalctl', '--unit=' + self.unit, '--since=@' + str(int(since) - 1), '--output=json', '--no-pager'], capture_output=True, text=True, check=True, timeout=30).stdout
        entries = []
        for line in output.splitlines():
            entry = json.loads(line)
            try:
                message = json.loads(entry.get('MESSAGE') or '')
            except (ValueError, TypeError):
                continue
            if isinstance(message, dict):
                entries.append((entry, message))
        return entries

    def ask(self, request):
        release.write(self.handover_file, json.dumps(request) + '\n', 0o644)
        subprocess.run(['/usr/bin/systemctl', 'kill', '--kill-whom=main', '--signal=SIGUSR2', self.unit], check=True, timeout=15)

    def forget_requests(self):
        self.handover_file.unlink(missing_ok=True)

    def process(self, pid):
        return read_process(pid)

    def listens(self, pid, path):
        return listens_on(pid, path)

    def answers(self, path):
        return answers_ready(path)


class Handover:
    def __init__(self, machine, old, new, budget_seconds, pause=time.sleep, now=time.time):
        self.machine = machine
        self.old = old
        self.new = new
        self.budget = budget_seconds
        self.pause = pause
        self.now = now
        self.began = now()
        self.asked = False
        self.leaving = False

    def ask(self, action, **fields):
        request = {'requestId': str(uuid.uuid4()), 'action': action, **fields}
        self.asked = True
        self.machine.ask(request)
        deadline = self.now() + HEARD_WITHIN_SECONDS
        while not any(message.get('requestId') == request['requestId'] for _, message in from_supervisor(self.machine.journal(self.began))):
            if self.now() > deadline:
                fail('SUPERVISOR_DID_NOT_HEAR', action)
            self.pause(0.1)
        return request['requestId']

    def start(self, folder):
        return self.ask('start-next', prefix=str(folder), config=str(Path(folder) / 'config.json'))

    def wait(self, request_id, done, code):
        deadline = self.now() + self.budget
        while True:
            entries = self.machine.journal(self.began)
            view = generation_view(entries, request_id)
            if view['failures']:
                fail(code + '_FAILED', json.dumps(view['failures'][:3]))
            if done(view):
                return view
            if self.now() > deadline + granted_leaving_seconds(entries, view['generation']):
                fail(code + '_DEADLINE_EXCEEDED', json.dumps({'steps': sorted(map(str, view['steps'])), 'retired': view['retired']}))
            self.pause(0.2)

    def watch(self, new_request, socket_path):
        since = self.now()
        fallback_request = self.start(self.old)
        deadline = self.now() + self.budget
        while True:
            entries = self.machine.journal(self.began)
            new, fallback = generation_view(entries, new_request), generation_view(entries, fallback_request)
            healthy = not new['failures'] and self.machine.show()['ActiveState'] == 'active' and self.machine.answers(socket_path)
            warm = not fallback['failures'] and standing_by(fallback)
            if not healthy or warm or fallback['failures'] or self.now() > deadline:
                return {'healthy': healthy, 'oldReleaseWarm': warm, 'failures': new['failures'][:3], 'oldReleaseFailures': fallback['failures'][:3], 'backgroundFailures': new['backgroundFailures'][:20], 'seconds': round(self.now() - since, 3)}, fallback_request
            self.pause(0.5)

    def run(self, checks):
        before = self.machine.show()
        if not self.machine.can_hand_over(before):
            fail('RUNNING_SERVICE_CANNOT_HAND_OVER', json.dumps(before))
        authority = checks.authority()
        report = {}
        self.began = self.now()
        request = self.start(self.new)
        standby = self.wait(request, warmed_up, 'STANDBY')
        report['standby'] = {'pid': standby['pid'], 'seconds': round(self.now() - self.began, 3)}
        checks.before_the_old_release_leaves()
        self.leaving = True
        asked_at = self.now()
        self.ask('retire-current')
        live = self.wait(request, serving, 'TAKEOVER')
        report['takeover'] = {
            'seconds': round(self.now() - asked_at, 3),
            'oldReleaseAskedToLeaveToNewReadyMs': round((live['readyAt'] - live['retiringAt']) * 1000) if live['retiringAt'] else None,
            'migrated': live['migrated'],
            'oldRelease': leaving_view(self.machine.journal(self.began), live['generation']),
        }
        after = self.machine.show()
        problems = [key for key in before if after[key] != before[key]]
        problems += process_problems(self.machine.process(live['pid']), self.new, Path(self.new) / 'config.json', checks.node, checks.uid, checks.gid, before['MainPID'])
        problems += startup_problems(live, authority, checks.authority(), checks.deployment)
        problems += [] if self.machine.listens(live['pid'], checks.socket) else ['socket ' + str(checks.socket)]
        problems += ['doctor ' + key for key in doctor_problems(checks.doctor(), checks.deployment)]
        if problems:
            fail('NEW_RELEASE_NOT_AS_EXPECTED', '; '.join(problems))
        report['watched'], fallback_request = self.watch(request, checks.socket)
        if report['watched']['healthy']:
            self.ask('abort-next')
            return 0, report
        if not report['watched']['oldReleaseWarm']:
            fail('NEW_RELEASE_UNHEALTHY_WITHOUT_A_WARM_OLD_RELEASE', json.dumps(report['watched']))
        self.ask('retire-current')
        self.wait(fallback_request, serving, 'HAND_BACK')
        return HANDED_BACK, report

    def perform(self, checks):
        try:
            return self.run(checks)
        except Exception as error:
            if self.leaving:
                raise
            report = {'stopped': str(error)[:1500]}
            if self.asked:
                try:
                    self.ask('abort-next')
                except Exception as unheard:
                    report['newReleaseMayStillWait'] = str(unheard)[:300]
            return UNTOUCHED, report
        finally:
            self.machine.forget_requests()
