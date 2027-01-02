import importlib.util
import inspect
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


PEM_PRIVATE_KEY_KINDS = {
    'apple-push': ['EC', '-pkeyopt', 'ec_paramgen_curve:P-256'],
    'projects-github': ['RSA', '-pkeyopt', 'rsa_keygen_bits:2048'],
}


def secret_material(purpose):
    if purpose in PEM_PRIVATE_KEY_KINDS:
        return subprocess.run(['openssl', 'genpkey', '-algorithm', *PEM_PRIVATE_KEY_KINDS[purpose]], check=True, capture_output=True, text=True).stdout
    return secrets.token_hex(32)


ROUTE_IDENTITY = ('hostId', 'workerInstanceId')


def with_public_fetch(config, targets):
    run_policy = config.setdefault('runPolicy', {})
    maximum = targets.get('publicFetchMaximumBytes')
    coding = run_policy.get('coding') or {}
    if 'publicFetch' in run_policy or not isinstance(maximum, int) or not coding.get('hostId'):
        return
    run_policy['publicFetch'] = {
        'scopeSource': 'private_temp',
        **{name: coding[name] for name in ROUTE_IDENTITY if name in coding},
        'capabilityRef': 'himawari.public-fetch',
        'capabilityVersion': '1.0.0',
        'maximumBytes': maximum,
    }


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


TARGETS_BY_PARAMETER = {
    'target': 'computers',
    'app_connections': 'appConnections',
    'apple_push': 'applePush',
    'operator': 'operator',
    'projects_github': 'projectsGithub',
    'voice_call': 'voiceCall',
    'project_pace': 'projectPace',
    'phone': 'phone',
    'judgments': 'judgments',
    'mailbox': 'mailbox',
    'run_endings': 'runEndings',
    'picture_maker': 'pictureMaker',
}


def with_targets_it_knows(build, targets):
    return json.loads(build(**{name: targets.get(TARGETS_BY_PARAMETER[name]) for name in inspect.signature(build).parameters if name in TARGETS_BY_PARAMETER}))


def loaded(path):
    spec = importlib.util.spec_from_file_location('targets_program', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def secrets_installed_before_this_deploy():
    delivery = Path(__file__).resolve().parents[1]
    targets = json.loads((delivery / 'instances/andy-production.json').read_text())['configTargets']
    return with_targets_it_knows(loaded(delivery.parent / 'deploy/config_targets.py').secret_references_target, targets)


def with_earlier_deploy_targets(config, targets, targets_program):
    module = loaded(targets_program)
    additions = with_targets_it_knows(module.run_policy_target, targets)
    config.setdefault('runPolicy', {}).update(additions)
    references = with_targets_it_knows(module.secret_references_target, targets)
    for reference in references:
        config['secretReferences'] = [*(entry for entry in config.get('secretReferences', []) if entry.get('ref') != reference['ref']), reference]
    return sorted(additions)


def without_what_earlier_deploys_retired(config, targets_program):
    dropped = []
    for section, names in getattr(loaded(targets_program), 'RETIRED_CONFIGURATION', {}).items():
        holder = config
        for step in section.split('.'):
            holder = holder.get(step) if isinstance(holder, dict) else None
        for name in names if isinstance(holder, dict) else []:
            if holder.pop(name, None) is not None:
                dropped.append(section + '.' + name)
    return sorted(dropped)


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
        raise SystemExit('usage: make-seed.py <config template> <deploy instance> <seed directory> [the program of the installed commit that knows its configuration targets]')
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
        print('REHEARSAL_SEED_RETIRED ' + ','.join(without_what_earlier_deploys_retired(config, Path(sys.argv[4]))))
        print('REHEARSAL_SEED_RUN_POLICY ' + ','.join(with_earlier_deploy_targets(config, targets, Path(sys.argv[4]))))
    config_path = seed / 'etc/himawari/config.json'
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(json.dumps(config, indent=2) + '\n')
    state_root = config['stateRoot'].lstrip('/')
    secret_dir = seed / state_root / 'secrets'
    secret_dir.mkdir(parents=True, exist_ok=True)
    arriving = secrets_installed_before_this_deploy() if len(sys.argv) == 5 else []
    names = sorted({ref + '.' + version for ref, version in [*secret_references(config), *secret_references(targets), *secret_references(arriving)]})
    purposes = {entry['ref'] + '.' + entry['version']: entry.get('purpose') for entry in [*arriving, *config.get('secretReferences', [])] if isinstance(entry, dict) and 'ref' in entry and 'version' in entry}
    for name in names:
        path = secret_dir / name
        path.write_text(secret_material(purposes.get(name)))
        os.chmod(path, 0o600)
    print('REHEARSAL_SEED config=' + str(config_path) + ' secrets=' + ','.join(names))


if __name__ == '__main__':
    main()
