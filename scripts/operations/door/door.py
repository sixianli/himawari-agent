import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ETC = Path('/etc/himawari-door')
CADDYFILE = ETC / 'Caddyfile'
ADMIN_SOCKET = '/run/himawari-door/admin.sock'
UNIT_DIRECTORY = Path('/etc/systemd/system')
SYSTEMCTL = '/usr/bin/systemctl'


def fail(code, detail):
    print('DOOR_FAILED ' + code + ' ' + detail, flush=True)
    sys.exit(1)


def settings(instance_path):
    instance = json.loads(Path(instance_path).read_text())
    door = instance['door']
    probe = instance['handoffProbe']
    host, port = door['listen'].rsplit(':', 1)
    try_seconds = probe['cloudflareOriginTimeoutSeconds'] - door['cloudflareMarginSeconds']
    if try_seconds <= 0:
        raise ValueError('DOOR_TRY_DURATION_NOT_POSITIVE: cloudflareOriginTimeoutSeconds minus cloudflareMarginSeconds must leave time to wait')
    return {
        'unit': door['unit'],
        'socketUnit': door['socketUnit'],
        'listen': door['listen'],
        'graceSeconds': door['shutdownGraceSeconds'],
        'host': host,
        'port': int(port),
        'socket': door['socket'],
        'trySeconds': try_seconds,
        'tryIntervalMilliseconds': door['tryIntervalMilliseconds'],
        'package': door['package'],
        'minimumVersion': tuple(int(part) for part in door['minimumVersion'].split('.')),
        'aptKeyUrl': door['aptKeyUrl'],
        'aptSigningFingerprint': door['aptSigningFingerprint'],
        'aptKeyring': door['aptKeyring'],
        'aptSource': door['aptSource'],
        'serviceAccount': instance['fixedByTemplate']['serviceAccount'],
        'inaccessible': [instance['fixedByTemplate']['stateRoot'], str(Path(instance['fixedByTemplate']['config']).parent)],
    }


def caddyfile(values):
    return '\n'.join([
        '{',
        '\tadmin unix/' + ADMIN_SOCKET,
        '\tauto_https off',
        '\tgrace_period ' + str(values['graceSeconds']) + 's',
        '}',
        '',
        'http://:' + str(values['port']) + ' {',
        '\tbind fd/3',
        '\treverse_proxy unix/' + values['socket'] + ' {',
        '\t\tlb_try_duration ' + str(values['trySeconds']) + 's',
        '\t\tlb_try_interval ' + str(values['tryIntervalMilliseconds']) + 'ms',
        '\t}',
        '}',
        '',
    ])


def unit(values, caddy):
    text = (HERE / 'himawari-door.service').read_text()
    for key, value in {
        '__SERVICE_ACCOUNT__': values['serviceAccount'],
        '__SOCKET_UNIT__': values['socketUnit'],
        '__CADDY__': caddy,
        '__CADDYFILE__': str(CADDYFILE),
        '__ADMIN_SOCKET__': ADMIN_SOCKET,
        '__INACCESSIBLE__': ' '.join(values['inaccessible']),
    }.items():
        text = text.replace(key, value)
    return text


def socket_unit(values):
    text = (HERE / 'himawari-door.socket').read_text()
    return text.replace('__LISTEN__', values['listen']).replace('__SERVICE_UNIT__', values['unit'])


def run(arguments, check=True):
    child = subprocess.run(arguments, capture_output=True, text=True, env={**os.environ, 'DEBIAN_FRONTEND': 'noninteractive', 'LANG': 'C.UTF-8'})
    if check and child.returncode != 0:
        fail('COMMAND_FAILED', ' '.join(arguments) + ' exit=' + str(child.returncode) + ' ' + (child.stderr or child.stdout).strip()[-600:])
    return child


def write_if_changed(path, text, mode, directory_mode=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    if directory_mode is not None:
        os.chmod(path.parent, directory_mode)
    if path.exists() and path.read_text() == text:
        return False
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as handle:
        handle.write(text)
        staged = Path(handle.name)
    os.chmod(staged, mode)
    os.replace(staged, path)
    return True


def active(values, unit_name=None):
    return run([SYSTEMCTL, 'is-active', '--quiet', unit_name or values['unit']], check=False).returncode == 0


def port_holder(values):
    with socket.socket() as probe:
        probe.settimeout(1)
        return probe.connect_ex((values['host'], values['port'])) == 0


def caddy_version(caddy):
    if caddy is None:
        return None
    child = run([caddy, 'version'], check=False)
    word = (child.stdout.split() or [''])[0].lstrip('v')
    try:
        return tuple(int(part) for part in word.split('-')[0].split('.'))
    except ValueError:
        return None


def find_caddy():
    return shutil.which('caddy', path='/usr/bin:/usr/sbin:/bin:/sbin')


def add_caddy_repository(values):
    with urllib.request.urlopen(values['aptKeyUrl'], timeout=30) as response:
        armored = response.read()
    with tempfile.TemporaryDirectory() as home:
        listed = subprocess.run(['/usr/bin/gpg', '--homedir', home, '--show-keys', '--with-colons'], input=armored, capture_output=True)
        primary = next((line.split(b':')[9].decode() for line in listed.stdout.splitlines() if line.startswith(b'fpr:')), '')
        if primary != values['aptSigningFingerprint']:
            fail('APT_KEY_FINGERPRINT_CHANGED', values['aptKeyUrl'] + ' gives ' + (primary or 'no key') + ', the instance file expects ' + values['aptSigningFingerprint'])
        binary = subprocess.run(['/usr/bin/gpg', '--homedir', home, '--dearmor'], input=armored, capture_output=True, check=True).stdout
    keyring = Path(values['aptKeyring'])
    keyring.parent.mkdir(parents=True, exist_ok=True)
    keyring.write_bytes(binary)
    os.chmod(keyring, 0o644)
    write_if_changed(Path('/etc/apt/sources.list.d/' + values['package'] + '-stable.list'), 'deb [signed-by=' + values['aptKeyring'] + '] ' + values['aptSource'] + '\n', 0o644)


def ensure_package(values):
    if (caddy_version(find_caddy()) or (0,)) >= values['minimumVersion']:
        return
    run([SYSTEMCTL, 'mask', values['package'] + '.service'])
    add_caddy_repository(values)
    run(['/usr/bin/apt-get', 'update', '-qq'])
    run(['/usr/bin/apt-get', 'install', '-y', '-qq', '--no-install-recommends', values['package']])
    found = caddy_version(find_caddy())
    if (found or (0,)) < values['minimumVersion']:
        fail('CADDY_TOO_OLD', 'installed ' + '.'.join(map(str, found or ())) + ', need at least ' + '.'.join(map(str, values['minimumVersion'])) + ' (older ones drop a POST body when they retry, see the door section of the instance file)')
    print('DOOR_PACKAGE_INSTALLED ' + values['package'] + ' ' + '.'.join(map(str, found)), flush=True)


def install(values):
    ensure_package(values)
    run([SYSTEMCTL, 'disable', '--now', values['package'] + '.service'], check=False)
    run([SYSTEMCTL, 'mask', values['package'] + '.service'], check=False)
    caddy = find_caddy()
    if caddy is None:
        fail('CADDY_MISSING', 'the ' + values['package'] + ' package is installed but no caddy binary is on /usr/bin')
    text = caddyfile(values)
    with tempfile.NamedTemporaryFile('w', suffix='.Caddyfile') as staged:
        staged.write(text)
        staged.flush()
        run([caddy, 'validate', '--adapter', 'caddyfile', '--config', staged.name])
    config_changed = write_if_changed(CADDYFILE, text, 0o644, directory_mode=0o755)
    socket_changed = write_if_changed(UNIT_DIRECTORY / values['socketUnit'], socket_unit(values), 0o644)
    unit_changed = write_if_changed(UNIT_DIRECTORY / values['unit'], unit(values, caddy), 0o644)
    if unit_changed or socket_changed:
        run([SYSTEMCTL, 'daemon-reload'])
    run([SYSTEMCTL, 'enable', values['socketUnit'], values['unit']])
    if active(values):
        if socket_changed:
            run([SYSTEMCTL, 'stop', values['unit'], values['socketUnit']])
            run([SYSTEMCTL, 'start', values['socketUnit'], values['unit']])
            wait_listening(values)
        elif unit_changed:
            run([SYSTEMCTL, 'restart', values['unit']])
            wait_listening(values)
        elif config_changed:
            run([SYSTEMCTL, 'reload', values['unit']])
    print('DOOR_INSTALLED ' + json.dumps({'unit': values['unit'], 'active': active(values), 'configChanged': config_changed, 'unitChanged': unit_changed, 'socketChanged': socket_changed}), flush=True)


def wait_listening(values, seconds=30):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if active(values) and port_holder(values):
            return
        time.sleep(0.2)
    fail('NOT_LISTENING', values['unit'] + ' is not listening on ' + values['host'] + ':' + str(values['port']) + ' after ' + str(seconds) + 's; see journalctl -u ' + values['unit'])


def start(values):
    if active(values):
        print('DOOR_ALREADY_OPEN ' + values['unit'], flush=True)
        return
    if not active(values, values['socketUnit']) and port_holder(values):
        fail('PORT_TAKEN', values['host'] + ':' + str(values['port']) + ' is held by another process; a release that still listens on the port itself must stop first')
    run([SYSTEMCTL, 'start', values['socketUnit'], values['unit']])
    wait_listening(values)
    print('DOOR_OPENED ' + values['unit'] + ' ' + values['host'] + ':' + str(values['port']) + ' -> ' + values['socket'], flush=True)


def stop(values):
    run([SYSTEMCTL, 'stop', values['unit'], values['socketUnit']], check=False)
    print('DOOR_CLOSED ' + values['unit'], flush=True)


def main(argv=None):
    parser = argparse.ArgumentParser(prog='door.py')
    parser.add_argument('mode', choices=('render', 'install', 'start', 'stop'))
    parser.add_argument('--instance', required=True)
    arguments = parser.parse_args(argv)
    values = settings(arguments.instance)
    if arguments.mode == 'render':
        sys.stdout.write(caddyfile(values))
        return 0
    if os.geteuid() != 0:
        fail('NEEDS_ROOT', 'run as root')
    {'install': install, 'start': start, 'stop': stop}[arguments.mode](values)
    return 0


if __name__ == '__main__':
    sys.exit(main())
