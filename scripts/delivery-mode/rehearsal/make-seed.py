import importlib.util
import json
import os
import secrets
import subprocess
import sys
from pathlib import Path


def secret_references(value):
    if isinstance(value, dict):
        if isinstance(value.get('ref'), str) and isinstance(value.get('version'), str) and set(value) <= {'ref', 'version', 'purpose', 'scope'}:
            yield value['ref'], value['version']
        for child in value.values():
            yield from secret_references(child)
    elif isinstance(value, list):
        for child in value:
            yield from secret_references(child)


PEM_PRIVATE_KEY_PURPOSES = {'apple-push'}


def secret_material(purpose):
    if purpose in PEM_PRIVATE_KEY_PURPOSES:
        return subprocess.run(['openssl', 'genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256'], check=True, capture_output=True, text=True).stdout
    return secrets.token_hex(32)


def with_public_fetch(config, targets):
    run_policy = config.setdefault('runPolicy', {})
    maximum = targets.get('publicFetchMaximumBytes')
    coding = run_policy.get('coding') or {}
    if 'publicFetch' in run_policy or not isinstance(maximum, int) or not coding.get('hostId') or not coding.get('workerInstanceId'):
        return
    run_policy['publicFetch'] = {
        'scopeSource': 'private_temp',
        'hostId': coding['hostId'],
        'workerInstanceId': coding['workerInstanceId'],
        'capabilityRef': 'himawari.public-fetch',
        'capabilityVersion': '1.0.0',
        'maximumBytes': maximum,
    }


VOICE_FRONT_SETTINGS = Path(__file__).resolve().parents[3] / 'scripts/voice-front/front.json'
MAGPIE_LOOPBACK_URL = 'http://127.0.0.1:8317/v1'


def with_magpie_primary(config, targets):
    speech = targets.get('speech') or {}
    reference = speech.get('magpieModelRef')
    if not reference:
        return None
    for descriptor in config.get('modelDescriptors', []):
        if descriptor.get('ref') == reference and descriptor.get('role') == 'primary':
            descriptor.pop('providerRouting', None)
            descriptor['provider'] = 'magpie'
            descriptor['baseUrl'] = MAGPIE_LOOPBACK_URL
            return reference
    return None


def with_earlier_deploy_targets(config, targets, make_packet):
    spec = importlib.util.spec_from_file_location('earlier_make_packet', make_packet)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    additions = json.loads(module.run_policy_target(targets.get('computers'), targets.get('appConnections'), targets.get('applePush'), targets.get('operator')))
    config.setdefault('runPolicy', {}).update(additions)
    references = json.loads(module.secret_references_target(targets.get('appConnections'), targets.get('applePush')))
    for reference in references:
        config['secretReferences'] = [*(entry for entry in config.get('secretReferences', []) if entry.get('ref') != reference['ref']), reference]
    return sorted(additions)


def with_door(config, instance):
    socket_path = (instance.get('door') or {}).get('socket')
    if not socket_path:
        return None
    http = {key: value for key, value in config['http'].items() if key not in ('listenHost', 'listenPort')}
    config['http'] = {**http, 'listenSocketPath': socket_path}
    config['runtimeDirectory'] = config['stateRoot'].rstrip('/') + '/runtime/seed'
    return socket_path


def main():
    if len(sys.argv) not in (4, 5):
        raise SystemExit('usage: make-seed.py <config template> <deploy instance> <seed directory> [make-packet.py of the installed commit]')
    template, instance, seed = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    config = json.loads(template.read_text())
    deploy_instance = json.loads(instance.read_text())
    targets = deploy_instance.get('configTargets', {})
    with_public_fetch(config, targets)
    magpie = with_magpie_primary(config, targets)
    if magpie:
        print('REHEARSAL_SEED_MAGPIE ' + magpie)
    door = with_door(config, deploy_instance)
    if door:
        print('REHEARSAL_SEED_DOOR ' + door)
    if len(sys.argv) == 5:
        print('REHEARSAL_SEED_RUN_POLICY ' + ','.join(with_earlier_deploy_targets(config, targets, Path(sys.argv[4]))))
    config_path = seed / 'etc/himawari/config.json'
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(json.dumps(config, indent=2) + '\n')
    state_root = config['stateRoot'].lstrip('/')
    secret_dir = seed / state_root / 'secrets'
    secret_dir.mkdir(parents=True, exist_ok=True)
    voice_front = json.loads(VOICE_FRONT_SETTINGS.read_text())['host'] if targets.get('voiceCall') else {}
    names = sorted({ref + '.' + version for ref, version in [*secret_references(config), *secret_references(targets), *secret_references(voice_front)]})
    purposes = {entry['ref'] + '.' + entry['version']: entry.get('purpose') for entry in config.get('secretReferences', []) if isinstance(entry, dict) and 'ref' in entry and 'version' in entry}
    for name in names:
        path = secret_dir / name
        path.write_text(secret_material(purposes.get(name)))
        os.chmod(path, 0o600)
    print('REHEARSAL_SEED config=' + str(config_path) + ' secrets=' + ','.join(names))


if __name__ == '__main__':
    main()
