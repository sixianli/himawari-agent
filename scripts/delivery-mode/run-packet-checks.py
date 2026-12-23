import argparse
import concurrent.futures
import json
import os
import re
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import time

NODE_FIXTURES = (
    'install/verify-source-cache-fixtures.mjs',
    'maintenance/verify-fixtures.mjs',
    'systemd/verify-startup-failure-events-fixtures.mjs',
)
HERMES_ONLY = ('steps/verify-steps.py',)
SRT_BOUNDARY = 'packages/runtime-sandbox/scripts/check-srt-boundary.mjs'


def short_scratch():
    while True:
        path = Path('/tmp/h' + secrets.token_hex(2))
        try:
            path.mkdir(mode=0o700)
        except FileExistsError:
            continue
        path.chmod(0o700)
        return path


def planned_schemas(packet):
    source = (packet / 'maintenance/maintenance-common.mjs').read_text()
    found = {name: re.findall(r'^export const ' + name + r' = ([0-9]+);$', source, re.M) for name in ('currentSchema', 'targetSchema')}
    if any(len(values) != 1 for values in found.values()):
        raise SystemExit('PACKET_CHECKS_SCHEMA_CONSTANTS_MISSING')
    return int(found['currentSchema'][0]), int(found['targetSchema'][0])


def plan(packet, node, python, include_hermes_only):
    checks = [(name, [str(node), str(packet / name)], 'source') for name in NODE_FIXTURES]
    checks.append(('systemd/fixtures/verify-doctor-fixtures.mjs', [str(node), '--test', str(packet / 'systemd/fixtures/verify-doctor-fixtures.mjs')], 'source'))
    checks.append(('inputs/verify-finalize-bindings.py', [python, '-I', str(packet / 'inputs/verify-finalize-bindings.py'), str(node), 'SCRATCH'], None))
    checks.append(('inputs/verify-packet-consistency.py', [python, '-I', str(packet / 'inputs/verify-packet-consistency.py'), 'SCRATCH'], None))
    checks.append(('inputs/check-packet-consistency.py', [python, '-I', str(packet / 'inputs/check-packet-consistency.py'), str(packet)], None))
    if include_hermes_only:
        checks += [(name, [python, '-I', str(packet / name), 'SCRATCH'], None) for name in HERMES_ONLY]
        checks.append((SRT_BOUNDARY, [str(node), SRT_BOUNDARY], 'source'))
    return checks


def run_check(check, packet, source, environment, logs):
    name, command, directory = check
    scratch = short_scratch() if 'SCRATCH' in command else None
    command = [str(scratch) if part == 'SCRATCH' else part for part in command]
    log = logs / (name.replace('/', '_') + '.log')
    started = time.monotonic()
    try:
        with log.open('wb') as output:
            code = subprocess.run(command, cwd=source if directory == 'source' else None, env=environment, stdout=output, stderr=subprocess.STDOUT, check=False, umask=0o022).returncode
    finally:
        if scratch is not None:
            shutil.rmtree(scratch, ignore_errors=True)
    return name, code, log, round(time.monotonic() - started, 1)


def main():
    parser = argparse.ArgumentParser(prog='run-packet-checks.py')
    parser.add_argument('packet')
    parser.add_argument('--node', required=True)
    parser.add_argument('--source', required=True)
    parser.add_argument('--logs')
    parser.add_argument('--skip-hermes-only', action='store_true')
    parser.add_argument('--record')
    arguments = parser.parse_args()
    packet = Path(arguments.packet).resolve()
    node = Path(arguments.node).resolve()
    source = Path(arguments.source).resolve()
    current, target = planned_schemas(packet)
    python = '/usr/bin/python3' if Path('/usr/bin/python3').exists() else sys.executable
    logs = Path(arguments.logs).resolve() if arguments.logs else Path(tempfile.mkdtemp(prefix='packet-checks-'))
    logs.mkdir(parents=True, exist_ok=True)
    temp_root = short_scratch()
    environment = {**os.environ, 'PATH': str(node.parent) + ':/usr/bin:/bin', 'HIMAWARI_TEST_TEMP_ROOT': str(temp_root), 'PYTHONDONTWRITEBYTECODE': '1'}
    checks = plan(packet, node, python, not arguments.skip_hermes_only)
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(checks)) as pool:
            results = sorted(pool.map(lambda check: run_check(check, packet, source, environment, logs), checks))
    finally:
        shutil.rmtree(temp_root, ignore_errors=True)
    failed = [result for result in results if result[1] != 0]
    for name, code, log, seconds in results:
        print('CHECK ' + name + ' rc=' + str(code) + ' ' + str(seconds) + 's')
    for name, code, log, seconds in failed:
        print('== ' + name)
        print('\n'.join(log.read_text(errors='replace').splitlines()[-12:]))
    if arguments.record:
        Path(arguments.record).write_text(json.dumps({'passed': not failed, 'currentSchema': current, 'targetSchema': target, 'checks': [{'name': name, 'exit': code, 'seconds': seconds} for name, code, log, seconds in results]}, indent=2) + '\n')
    print('PACKET_CHECKS ' + ('failed' if failed else 'passed') + ' ' + str(len(results) - len(failed)) + '/' + str(len(results)) + ' logs=' + str(logs))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
