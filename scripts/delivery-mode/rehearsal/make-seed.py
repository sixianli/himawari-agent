import json
import os
import secrets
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


def main():
    if len(sys.argv) != 4:
        raise SystemExit('usage: make-seed.py <config template> <deploy instance> <seed directory>')
    template, instance, seed = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    config = json.loads(template.read_text())
    targets = json.loads(instance.read_text()).get('configTargets', {})
    with_public_fetch(config, targets)
    config_path = seed / 'etc/himawari/config.json'
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(json.dumps(config, indent=2) + '\n')
    state_root = config['stateRoot'].lstrip('/')
    secret_dir = seed / state_root / 'secrets'
    secret_dir.mkdir(parents=True, exist_ok=True)
    names = sorted({ref + '.' + version for ref, version in [*secret_references(config), *secret_references(targets)]})
    for name in names:
        path = secret_dir / name
        path.write_text(secrets.token_hex(32))
        os.chmod(path, 0o600)
    print('REHEARSAL_SEED config=' + str(config_path) + ' secrets=' + ','.join(names))


if __name__ == '__main__':
    main()
