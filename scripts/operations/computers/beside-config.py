import json
import sys


def beside(config, state, socket):
    return {
        **config,
        'stateDirectory': state,
        'firewallComment': 'himawari-computers-beside',
        'socket': {**config['socket'], 'path': socket},
        'disk': {**config['disk'], 'mode': 'directory'},
        'idle': {**config['idle'], 'checkIntervalMs': config['idle']['browserStopAfterMs']},
        'projects': None,
    }


if __name__ == '__main__':
    source, target, state, socket = sys.argv[1:]
    with open(source) as handle:
        config = json.load(handle)
    with open(target, 'w') as handle:
        json.dump(beside(config, state, socket), handle)
