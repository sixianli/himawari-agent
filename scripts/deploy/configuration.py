import copy
import json

import config_targets

TARGETS_WRITTEN = {
    'modelRef', 'contextWindow', 'maxTokens', 'publicFetchMaximumBytes', 'embedding', 'speech', 'voiceCall', 'pictureMaker',
    'computers', 'appConnections', 'applePush', 'operator', 'mailbox', 'judgments', 'projectsGithub', 'runEndings', 'projectPace', 'phone',
}


def without_retired(configuration):
    for section, names in config_targets.RETIRED_CONFIGURATION.items():
        holder = configuration
        for step in section.split('.'):
            holder = holder.get(step) if isinstance(holder, dict) else None
        for name in names if isinstance(holder, dict) else []:
            holder.pop(name, None)


def texts(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, (dict, list)):
        for child in value.values() if isinstance(value, dict) else value:
            yield from texts(child)


def without_unused_model_secrets(configuration):
    used = set(texts({key: value for key, value in configuration.items() if key != 'secretReferences'}))
    configuration['secretReferences'] = [entry for entry in configuration.get('secretReferences', []) if entry.get('purpose') != 'model-provider' or entry['ref'] in used]


def only(entries, accepts, what):
    found = [entry for entry in entries if accepts(entry)]
    if len(found) != 1:
        config_targets.refuse('CONFIGURATION_MODEL_NOT_FOUND', what + ' matches ' + str(len(found)))
    return found[0]


def with_embedding(configuration, target):
    wanted = json.loads(config_targets.embedding_target(target))
    if wanted is None:
        return
    descriptor = only(configuration['modelDescriptors'], lambda entry: entry.get('role') == 'embedding', 'role embedding')
    descriptor.clear()
    descriptor.update(wanted)
    configuration['memory']['dimensions'] = wanted['dimensions']
    configuration['memory'].pop('minimumSimilarity', None)


def build(serving, instance, runtime_directory):
    targets = instance['configTargets']
    if set(targets) - TARGETS_WRITTEN:
        config_targets.refuse('CONFIGURATION_TARGET_NOT_WRITTEN', sorted(set(targets) - TARGETS_WRITTEN))
    configuration = copy.deepcopy(serving)
    without_retired(configuration)
    only(configuration['modelDescriptors'], lambda entry: entry.get('ref') == targets['modelRef'], targets['modelRef']).update(contextWindow=targets['contextWindow'], maxTokens=targets['maxTokens'])
    configuration['runPolicy']['publicFetch']['maximumBytes'] = targets['publicFetchMaximumBytes']
    with_embedding(configuration, targets.get('embedding'))
    for key, target in (('speech', config_targets.speech_target), ('voiceCall', config_targets.voice_call_target)):
        wanted = json.loads(target(targets.get(key)))
        if wanted is not None:
            configuration[key] = wanted
    picture_maker = config_targets.picture_maker_target(targets.get('pictureMaker'), targets.get('judgments'))[0]
    if picture_maker is not None:
        configuration['pictureMaker'] = picture_maker
    configuration['runPolicy'].update(json.loads(config_targets.run_policy_target(
        targets.get('computers'),
        app_connections=targets.get('appConnections'),
        apple_push=targets.get('applePush'),
        operator=targets.get('operator'),
        mailbox=targets.get('mailbox'),
        judgments=targets.get('judgments'),
        projects_github=targets.get('projectsGithub'),
        run_endings=targets.get('runEndings'),
        project_pace=targets.get('projectPace'),
        phone=targets.get('phone'),
    )))
    configuration['http'] = {**{key: value for key, value in configuration['http'].items() if key not in ('listenHost', 'listenPort')}, 'listenSocketPath': instance['door']['socket']}
    configuration['runtimeDirectory'] = str(runtime_directory)
    for secret in json.loads(config_targets.secret_references_target(targets.get('appConnections'), targets.get('applePush'), targets.get('projectsGithub'), targets.get('phone'), targets.get('pictureMaker'), targets.get('judgments'))):
        configuration['secretReferences'] = [*(entry for entry in configuration.get('secretReferences', []) if entry.get('ref') != secret['ref']), secret]
    without_unused_model_secrets(configuration)
    return configuration


def text(configuration):
    return json.dumps(configuration, indent=2, ensure_ascii=False) + '\n'
