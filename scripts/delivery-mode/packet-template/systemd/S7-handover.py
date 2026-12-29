import hashlib
import json
import os
from pathlib import Path
import pwd
import socket
import stat
import subprocess
import sys
import time
import uuid

sys.dont_write_bytecode = True
os.umask(0o077)
packet = Path('/var/tmp/himawari-__PKT_LABEL__-__PKT_DATE_COMPACT__/packet')
base = packet / 'systemd'
operations = Path('/opt/himawari/operations/__PKT_LABEL__-__PKT_DATE_COMPACT__')
evidence = Path('/var/lib/himawari/__PKT_LABEL__-__PKT_DATE_COMPACT__-evidence')
configuration = Path('/etc/himawari/config.json')
handover_file = Path('/etc/himawari/handover.json')
fragment = Path('/etc/systemd/system/himawari-prod.service')
node = Path('/opt/himawari/node/bin/node')
unit = 'himawari-prod.service'
new_prefix = '/opt/himawari/releases/__PKT_DATE__-__PKT_LABEL__'
old_prefix = '__PKT_OLD_PREFIX__'
handover_argument = '--handover-file ' + str(handover_file)
backup_settings = Path('/etc/himawari-backup/settings.json')
backup_tool = Path('/usr/local/sbin/himawari-backup')
service_uid, service_gid = __PKT_SERVICE_UID__, __PKT_SERVICE_GID__
ready_budget_seconds = __PKT_STARTUP_READY_BUDGET_MS__ / 1000
OLD_STILL_SERVING = 11
HANDED_BACK = 12
CHILD_COMMANDS = {'agent': 'himawari-agent-service', 'worker': 'himawari-execution-worker'}
STANDBY_STEPS = {'agent': {'standby'}, 'worker': {'qualified'}}
WARM_STEPS = {**STANDBY_STEPS, 'agent': STANDBY_STEPS['agent'] | {'memory-embedding-warm'}}
FAILURE_TERMS = ('failed', 'failure', 'error', 'timeout', 'lost', 'quarantined', 'child_exit', 'child_error', 'retryable')
NON_FATAL_EVENTS = frozenset({'memory.embedding_catch_up_failed', 'magpie-models.discovery_failed'})
BACKGROUND_WORK_STEP = 'workspace-synced'
OWN_FAILURE_EVENTS = frozenset({'service.failed', 'runtime.failed', 'authority.lost', 'authority.lost_handler_failed'})
ENVIRONMENT = {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'}
account = pwd.getpwnam('himawari-prod')
if sys.argv[1:] != ['--approved-__PKT_LABEL__-handover'] or sys.executable != '/usr/bin/python3' or sys.flags.isolated != 1 or sys.platform != 'linux' or os.getuid() != 0 or socket.gethostname() != '__PKT_HOSTNAME__' or (account.pw_uid, account.pw_gid) != (service_uid, service_gid) or Path(__file__).resolve() != base / 'S7-handover.py':
    raise RuntimeError('EXPLICIT___PKT_LABEL_UPPER___HANDOVER_REQUIRED')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fail(code):
    raise RuntimeError('__PKT_LABEL_UPPER___HANDOVER_' + code)


def regular(filename, uid=0, mode=None):
    info = filename.lstat()
    if filename.resolve() != filename or not stat.S_ISREG(info.st_mode) or info.st_uid != uid or info.st_mode & 0o022 or info.st_nlink != 1 or mode is not None and stat.S_IMODE(info.st_mode) != mode:
        fail('INPUT_UNSAFE:' + filename.name)
    return filename.read_bytes()


def write_atomically(filename, data, uid, gid, mode):
    staged = filename.with_name(filename.name + '.__PKT_LABEL__-handover')
    with staged.open('xb') as output:
        os.fchmod(output.fileno(), mode)
        os.fchown(output.fileno(), uid, gid)
        output.write(data)
        output.flush()
        os.fsync(output.fileno())
    os.replace(staged, filename)
    if regular(filename, uid, mode) != data:
        fail('WRITE_READBACK_FAILED:' + filename.name)


def retain(name, data, uid=0, gid=0, mode=0o600):
    filename = evidence / name
    with filename.open('xb') as output:
        os.fchmod(output.fileno(), mode)
        os.fchown(output.fileno(), uid, gid)
        output.write(data)
        output.flush()
        os.fsync(output.fileno())
    return {'path': str(filename), 'sha256': sha(data), 'bytes': len(data)}


def retain_json(name, value, gid=0, mode=0o600):
    return retain(name, (json.dumps(value, indent=2) + '\n').encode(), 0, gid, mode)


def show():
    keys = ['ActiveState', 'SubState', 'MainPID', 'InvocationID', 'NRestarts', 'ExecStart', 'FragmentPath']
    output = subprocess.check_output(['/usr/bin/systemctl', 'show', unit, '--no-pager', '--property=' + ','.join(keys)], env=ENVIRONMENT, text=True, timeout=15)
    return {key: '' for key in keys} | dict(line.split('=', 1) for line in output.splitlines() if '=' in line)


def run_maintenance(action, name):
    return run(['/usr/sbin/runuser', '-u', 'himawari-prod', '--', '/usr/bin/env', '-i', 'HOME=/var/lib/himawari/state', 'PATH=/opt/himawari/node/bin:/usr/bin:/bin', 'LANG=C.UTF-8', node, '--no-global-search-paths', operations / 'maintenance/run-maintenance.mjs', action], name, umask=0o022)


def run(argv, name, service=False, stdin=None, timeout=600, umask=None):
    if service:
        argv = ['/usr/bin/setpriv', '--reuid=' + str(service_uid), '--regid=' + str(service_gid), '--init-groups', '--no-new-privs', '--bounding-set=-all', '--inh-caps=-all', '--ambient-caps=-all', '/usr/bin/env', '-i', 'HOME=/var/lib/himawari/state', 'PATH=/opt/himawari/node/bin:/usr/bin:/bin', 'LANG=C.UTF-8', *map(str, argv)]
    result = subprocess.run(list(map(str, argv)), input=stdin, capture_output=True, env=ENVIRONMENT, cwd='/var/lib/himawari/state' if service else operations, timeout=timeout, preexec_fn=lambda: os.umask(umask if umask is not None else 0o022 if service else 0o077))
    record = {'command': list(map(str, argv)), 'exitCode': result.returncode, 'stdout': retain(name + '.stdout', result.stdout), 'stderr': retain(name + '.stderr', result.stderr)}
    orchestration['commands'].append(record)
    if result.returncode != 0:
        fail('COMMAND_FAILED:' + name)
    return result.stdout


def journal_since(started):
    output = subprocess.check_output(['/usr/bin/journalctl', '--unit=' + unit, '--since=@' + str(int(started) - 1), '--output=json', '--no-pager'], env=ENVIRONMENT, timeout=30)
    entries = []
    for line in output.decode().splitlines():
        entry = json.loads(line)
        try:
            message = json.loads(entry.get('MESSAGE') or '')
        except (json.JSONDecodeError, TypeError):
            message = None
        entries.append((entry, message if isinstance(message, dict) else None))
    return entries


def request(action, **fields):
    body = {'requestId': str(uuid.uuid4()), 'action': action, **fields}
    write_atomically(handover_file, (json.dumps(body) + '\n').encode(), 0, 0, 0o644)
    subprocess.run(['/usr/bin/systemctl', 'kill', '--kill-whom=main', '--signal=SIGUSR2', unit], check=True, env=ENVIRONMENT, timeout=15)
    orchestration['requests'].append({**body, 'sentAt': time.time()})
    return body['requestId']


def generation_view(entries, request_id):
    view = {'generation': None, 'prefix': None, 'pids': {}, 'steps': {'agent': set(), 'worker': set()}, 'ready': set(), 'failures': [], 'backgroundFailures': [], 'retired': False, 'retiringAt': None, 'readyAt': {}, 'migrated': None}
    for entry, message in entries:
        if message is None:
            continue
        event = message.get('event')
        if message.get('component') == 'pair-supervisor':
            if event == 'pair.next_started' and message.get('requestId') == request_id:
                view['generation'] = message.get('generation')
            if event in ('pair.handover_rejected', 'pair.next_failed') and (message.get('requestId') == request_id or message.get('generation') == view['generation'] and view['generation']):
                view['failures'].append({key: message.get(key) for key in ('event', 'code', 'name', 'generation')})
    for entry, message in entries:
        if message and message.get('event') == 'pair.child_spawned' and view['generation'] and message.get('generation') == view['generation']:
            view['pids'][message.get('name')] = message.get('pid')
            view['prefix'] = message.get('prefix')
    by_pid = {str(pid): name for name, pid in view['pids'].items()}
    for entry, message in entries:
        if message is None:
            continue
        if message.get('component') == 'pair-supervisor' and message.get('generation') and message.get('generation') != view['generation']:
            if message.get('event') == 'pair.retired' and message.get('current') == view['generation']:
                view['retired'] = True
            if message.get('event') == 'pair.retiring' and message.get('current') == view['generation']:
                view['retiringAt'] = int(entry['__REALTIME_TIMESTAMP']) / 1e6
            continue
        name = by_pid.get(str(entry.get('_PID')))
        if name is None:
            continue
        event = str(message.get('event', ''))
        if event == 'startup.step':
            view['steps'][name].add(message.get('step'))
        if event == 'startup.migrated':
            view['migrated'] = {key: message.get(key) for key in ('migrations', 'runMs')}
        if event == 'service.ready':
            view['ready'].add(name)
            view['readyAt'][name] = int(entry['__REALTIME_TIMESTAMP']) / 1e6
        if event not in NON_FATAL_EVENTS and any(term in event.lower() for term in FAILURE_TERMS):
            background = BACKGROUND_WORK_STEP in view['steps'][name] and event not in OWN_FAILURE_EVENTS
            view['backgroundFailures' if background else 'failures'].append({key: message.get(key) for key in ('component', 'event', 'code', 'step') if isinstance(message.get(key), (str, int))})
    return view


def leaving_view(entries, generation):
    supervisor = [(int(entry['__REALTIME_TIMESTAMP']) / 1e6, message) for entry, message in entries if message and message.get('component') == 'pair-supervisor']
    retiring = next(((at, message) for at, message in supervisor if message.get('event') == 'pair.retiring' and message.get('current') == generation), None)
    if retiring is None:
        return None
    asked_at, asked = retiring
    own = [(at, message) for at, message in supervisor if at >= asked_at and message.get('generation') == asked.get('generation')]
    left_at = next((at for at, message in own if message.get('event') == 'pair.retired'), None)
    pids = {str(message.get('pid')) for _, message in own if message.get('event') == 'pair.child_stop_requested'}
    said = [message for entry, message in entries if message and str(entry.get('_PID')) in pids]
    closed = next((message for message in said if message.get('event') == 'http.closed'), None)
    return {
        'leftAfterMs': round((left_at - asked_at) * 1000) if left_at is not None else None,
        'killed': any(message.get('event') == 'pair.retire_timeout' for _, message in own),
        'settledForMs': next((message.get('waitMs') for message in said if message.get('event') == 'runs.handover_settling'), None),
        'connections': {name: closed.get(name) for name in ('connections', 'requests', 'webSockets', 'chromeSockets', 'waitedMs', 'cut')} if closed else None,
        'stuckSteps': [str(message.get('resource')) + ':' + str(message.get('phase')) for message in said if message.get('event') == 'service.stop_step_stuck'],
    }


def granted_leaving_seconds(entries, generation):
    return max((message['waitMs'] / 1000 for _, message in entries if message and message.get('component') == 'pair-supervisor' and message.get('event') == 'pair.retire_extended' and message.get('generation') != generation), default=0)


def wait_for(started, request_id, done, code):
    deadline = time.monotonic() + ready_budget_seconds
    while True:
        entries = journal_since(started)
        view = generation_view(entries, request_id)
        if view['failures']:
            fail(code + '_FAILED:' + json.dumps(view['failures'][:3], sort_keys=True)[:600])
        if done(view):
            return view
        if time.monotonic() > deadline + granted_leaving_seconds(entries, view['generation']):
            fail(code + '_DEADLINE_EXCEEDED')
        time.sleep(0.2)


def shipped_children(prefix):
    return {name for name, command in CHILD_COMMANDS.items() if prefix and (Path(prefix) / 'bin' / command).exists()}


def standing_by(view, wanted=STANDBY_STEPS):
    if view['steps']['agent'] & {'state-opened', 'authority-claimed'}:
        fail('NEW_RELEASE_TOOK_OVER_BEFORE_THE_OLD_ONE_LEFT')
    children = shipped_children(view['prefix'])
    return 'agent' in children and set(view['pids']) == children and all(view['steps'][name] >= wanted[name] for name in children)


def warmed_up(view):
    return standing_by(view, WARM_STEPS)


def serving(view):
    children = shipped_children(view['prefix'])
    return 'agent' in children and view['ready'] == children and view['retired']


def answers_on(socket_path):
    probe = subprocess.run(['/usr/bin/curl', '-fsS', '-o', '/dev/null', '--max-time', '5', '--unix-socket', socket_path, 'http://localhost/health/ready'], env=ENVIRONMENT, timeout=15)
    return probe.returncode == 0


def observe(new_request, socket_path):
    started = time.time()
    fallback_request = request('start-next', prefix=old_prefix, config=str(evidence / 'original-config.json'))
    deadline = time.monotonic() + ready_budget_seconds
    checks = []
    while True:
        entries = journal_since(started)
        new = generation_view(entries, new_request)
        fallback = generation_view(entries, fallback_request)
        healthy = not new['failures'] and show()['ActiveState'] == 'active' and answers_on(socket_path)
        checks.append({'at': time.time(), 'healthy': healthy})
        warm = not fallback['failures'] and standing_by(fallback)
        if not healthy:
            return {'healthy': False, 'fallbackReady': warm, 'fallbackRequest': fallback_request, 'newFailures': new['failures'][:3], 'checks': checks[-5:], 'seconds': round(time.time() - started, 3)}
        if warm or fallback['failures'] or time.monotonic() > deadline:
            return {'healthy': True, 'fallbackReady': warm, 'fallbackRequest': fallback_request, 'fallbackFailures': fallback['failures'][:3], 'checks': len(checks), 'seconds': round(time.time() - started, 3)}
        time.sleep(0.5)


def fallback_snapshot():
    if not backup_settings.exists():
        return {'skipped': 'backup-not-installed'}
    output = run(['/usr/bin/python3', '-I', backup_tool, 'snapshot', '--wait-seconds', int(ready_budget_seconds)], 's7-handover-snapshot')
    lines = [line for line in output.decode().splitlines() if line.startswith('BACKUP_SNAPSHOT ')]
    if len(lines) != 1:
        fail('SNAPSHOT_NOT_REPORTED')
    return json.loads(lines[0][len('BACKUP_SNAPSHOT '):])


def hand_back(observation):
    request('retire-current')
    back = wait_for(time.time() - observation['seconds'] - 5, observation['fallbackRequest'], serving, 'HAND_BACK')
    restore_configuration()
    return {'pids': back['pids'], 'readyAt': back['readyAt']}


def restore_configuration():
    if sha(regular(configuration, service_uid, 0o600)) != binding['service']['oldConfigSha256']:
        write_atomically(configuration, original_configuration, service_uid, service_gid, 0o600)
        orchestration['configurationRestored'] = True


def migration_rehearsal():
    if __PKT_CURRENT_SCHEMA__ == __PKT_TARGET_SCHEMA__:
        return None
    report = json.loads(regular(evidence / 's1-copy-check.json', 0, 0o640))
    if report.get('schemaVersion') != 'himawari.__PKT_LABEL__-copy-check.v1' or report.get('passed') is not True or (report.get('currentSchema'), report.get('targetSchema')) != (__PKT_CURRENT_SCHEMA__, __PKT_TARGET_SCHEMA__):
        fail('COPY_CHECK_NOT_VERIFIED')
    return report


def hand_over_rehearsal(rehearsal):
    if rehearsal is None:
        return None
    target = Path(json.loads(configuration.read_text())['runtimeDirectory']) / 'agent-service.migration-rehearsal.json'
    run(['/usr/bin/tee', target], 's7-handover-rehearsal', service=True, stdin=(json.dumps(rehearsal['rehearsal']) + '\n').encode(), umask=0o077)
    return {**rehearsal['rehearsal'], 'migrationMsOnCopy': rehearsal['migrationMs']}


def verify_staged_configuration():
    staged = json.loads(regular(evidence / 's7_config_stage-result.json', service_uid, 0o600))
    if staged.get('passed') is not True or staged.get('action') != 'S7_CONFIG_STAGE' or staged.get('bindingSha256') != sha(binding_bytes):
        fail('CONFIGURATION_STAGE_NOT_VERIFIED')
    reference = staged.get('configuration') or {}
    applied_path = evidence / 's7-config-apply.json'
    applied_bytes = regular(applied_path, service_uid, 0o600)
    if reference.get('path') != str(applied_path) or reference.get('sha256') != sha(applied_bytes):
        fail('CONFIGURATION_STAGE_EVIDENCE_CHANGED')
    applied = json.loads(applied_bytes)
    live = regular(configuration, service_uid, 0o600)
    if applied != {'path': str(configuration), 'beforeSha256': binding['service']['oldConfigSha256'], 'afterSha256': sha(live), 'bytes': len(live)}:
        fail('CONFIGURATION_STAGE_NOT_VERIFIED')
    return applied


binding_bytes = regular(operations / 'inputs/bindings.json')
binding = json.loads(binding_bytes)
if binding['status'] != 'frozen-approved' or not binding['approvals']['packageRef'] or binding['paths']['newPrefix'] != new_prefix or binding['paths']['config'] != str(configuration):
    fail('FROZEN_BINDING_REQUIRED')
rehearsal = migration_rehearsal()
before = show()
if before['ActiveState'] != 'active' or before['SubState'] != 'running' or not before['MainPID'].isdigit() or int(before['MainPID']) <= 1 or handover_argument not in before['ExecStart']:
    print(json.dumps({'passed': False, 'reason': 'running-service-cannot-hand-over', 'service': before}))
    sys.exit(OLD_STILL_SERVING)
if sha(regular(node)) != '__PKT_NODE_SHA256__' or sha(regular(fragment)) != binding['service']['oldUnitSha256']:
    fail('NODE_OR_ORIGINAL_UNIT_CHANGED')
original_configuration = regular(configuration, service_uid, 0o600)
if sha(original_configuration) != binding['service']['oldConfigSha256']:
    fail('ORIGINAL_CONFIG_CHANGED')
new_unit = regular(base / 'himawari-prod.service.draft')
if sha(new_unit) != binding['service']['newUnitSha256'] or handover_argument.encode() not in new_unit:
    fail('NEW_UNIT_NOT_BOUND')
for name in ['s7-handover-result.json', 'original-config.json', 'original-unit.service']:
    if (evidence / name).exists() or (evidence / name).is_symlink():
        fail('UNIQUE_NEW_ATTEMPT_REQUIRED')

orchestration = {'schemaVersion': 'himawari.__PKT_LABEL__-change-handover.v1', 'passed': False, 'bindingSha256': sha(binding_bytes), 'startedAt': time.time(), 'serviceBefore': before, 'commands': [], 'requests': [], 'errors': [], 'retireRequested': False, 'unitSwitched': False}
exit_code = 1
try:
    orchestration['preserved'] = [retain('original-config.json', original_configuration, service_uid, service_gid), retain('original-unit.service', regular(fragment))]
    run_maintenance('S7_CONFIG_STAGE', 's7-config-stage')
    verify_staged_configuration()
    published = []
    for filename in ['pair-supervisor.mjs', 'S7-startup-readback.mjs', 'verify-doctor.mjs']:
        destination = operations / filename
        if destination.exists() or destination.is_symlink():
            fail('NEW_OPERATION_HELPER_REQUIRED:' + filename)
        published.append(str(destination))
        write_atomically(destination, regular(base / filename), 0, service_gid, 0o640)
    orchestration['publishedHelpers'] = published
    started = time.time()
    next_request = request('start-next', prefix=new_prefix, config=str(configuration))
    standby = wait_for(started, next_request, warmed_up, 'STANDBY')
    orchestration['standby'] = {'generation': standby['generation'], 'pids': standby['pids'], 'steps': {name: sorted(steps) for name, steps in standby['steps'].items()}, 'seconds': round(time.time() - started, 3)}
    orchestration['migration'] = hand_over_rehearsal(rehearsal)
    orchestration['snapshot'] = fallback_snapshot()
    orchestration['retireRequested'] = True
    retire_started = time.time()
    request('retire-current')
    live = wait_for(started, next_request, serving, 'TAKEOVER')
    ready_at = max(live['readyAt'].values())
    orchestration['takeover'] = {'seconds': round(time.time() - retire_started, 3), 'oldReleaseAskedToLeaveToNewReadyMs': round((ready_at - live['retiringAt']) * 1000) if live['retiringAt'] else None, 'migrated': live['migrated'], 'oldRelease': leaving_view(journal_since(started), live['generation'])}
    after = show()
    if after['MainPID'] != before['MainPID'] or after['InvocationID'] != before['InvocationID'] or after['ActiveState'] != 'active':
        fail('SUPERVISOR_CHANGED_DURING_HANDOVER')
    pids = {str(pid) for pid in live['pids'].values()}
    journal = b''.join((json.dumps(entry) + '\n').encode() for entry, message in journal_since(started) if str(entry.get('_PID')) in pids or message and message.get('component') == 'pair-supervisor' and message.get('generation') == live['generation'])
    orchestration['journal'] = retain('s7-handover-journal.jsonl', journal)
    startup = json.loads(run([node, '--no-global-search-paths', operations / 'S7-startup-readback.mjs', before['InvocationID'], live['generation']], 's7-handover-readback', service=True, stdin=journal))
    if startup.get('passed') is not True or startup['currentFencingToken'] <= binding['authority']['fencingToken']:
        fail('INDEPENDENT_STARTUP_READBACK_FAILED')
    doctor = run([Path(new_prefix) / 'bin/himawari', 'doctor', '--config', configuration], 's7-doctor', service=True)
    verified_doctor = json.loads(run([node, '--no-global-search-paths', operations / 'verify-doctor.mjs', '-', binding['identity']['deploymentId']], 's7-doctor-verify', service=True, stdin=doctor))
    if verified_doctor['passed'] is not True:
        fail('DOCTOR_UNEXPECTED_DEPENDENCY')
    startup['doctor'] = verified_doctor
    observation = observe(next_request, json.loads(configuration.read_text())['http']['listenSocketPath'])
    orchestration['observation'] = {key: value for key, value in observation.items() if key != 'fallbackRequest'}
    orchestration['backgroundFailures'] = generation_view(journal_since(started), next_request)['backgroundFailures'][:20]
    if not observation['healthy']:
        if not observation['fallbackReady']:
            fail('NEW_RELEASE_UNHEALTHY_WITHOUT_A_WARM_OLD_RELEASE')
        orchestration['handedBack'] = hand_back(observation)
        exit_code = HANDED_BACK
        raise SystemExit
    request('abort-next')
    orchestration['fallbackStopped'] = True
    write_atomically(fragment, new_unit, 0, 0, 0o644)
    orchestration['unitSwitched'] = True
    subprocess.run(['/usr/bin/systemctl', 'daemon-reload'], check=True, env=ENVIRONMENT, timeout=30)
    switched = show()
    if switched['MainPID'] != before['MainPID'] or str(operations / 'pair-supervisor.mjs') not in switched['ExecStart'] or new_prefix not in switched['ExecStart'] or handover_argument not in switched['ExecStart']:
        fail('SWITCHED_UNIT_NOT_EFFECTIVE')
    orchestration['serviceAfter'] = switched
    orchestration['startupVerification'] = retain_json('s7-startup-verification.json', startup, service_gid, 0o640)
    orchestration['passed'] = True
    exit_code = 0
except SystemExit:
    pass
except Exception as error:
    orchestration['errors'].append({'code': str(error) if isinstance(error, RuntimeError) else '__PKT_LABEL_UPPER___HANDOVER_EXECUTION_FAILED', **({} if isinstance(error, RuntimeError) else {'detail': repr(error)[:300]})})
    try:
        if not orchestration['retireRequested'] and orchestration['requests']:
            request('abort-next')
            orchestration['aborted'] = True
        if orchestration['unitSwitched']:
            write_atomically(fragment, regular(evidence / 'original-unit.service'), 0, 0, 0o644)
            subprocess.run(['/usr/bin/systemctl', 'daemon-reload'], check=True, env=ENVIRONMENT, timeout=30)
            orchestration['unitRestored'] = True
        if orchestration.get('preserved'):
            restore_configuration()
        exit_code = 1 if orchestration['retireRequested'] else OLD_STILL_SERVING
    except Exception as cleanup:
        orchestration['errors'].append({'code': '__PKT_LABEL_UPPER___HANDOVER_CLEANUP_FAILED', 'detail': repr(cleanup)[:300]})
        exit_code = 1
finally:
    if handover_file.exists():
        handover_file.unlink()
    orchestration['finishedAt'] = time.time()
    receipt = retain_json('s7-handover-result.json', orchestration, service_gid, 0o640)
    print(json.dumps({'passed': orchestration['passed'], 'receipt': receipt, 'standby': orchestration.get('standby'), 'snapshot': orchestration.get('snapshot'), 'takeover': orchestration.get('takeover'), 'observation': orchestration.get('observation'), 'backgroundFailures': orchestration.get('backgroundFailures'), 'oldReleaseStillServing': exit_code in (OLD_STILL_SERVING, HANDED_BACK)}))
sys.exit(exit_code)
