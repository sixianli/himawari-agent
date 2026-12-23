import ast
import copy
import json
from pathlib import Path
import subprocess
import sys

packet = Path(__file__).resolve().parents[1]
source = (packet / 'systemd' / 'S7-switch-start-readback.py').read_text()
function = next(node for node in ast.parse(source).body if isinstance(node, ast.FunctionDef) and node.name == 'static_root_configuration')
namespace = {'copy': copy, 'json': json}
exec(compile(ast.Module(body=[function], type_ignores=[]), 'S7-switch-start-readback.py', 'exec'), namespace)
static_root_configuration = namespace['static_root_configuration']

old_static_root = '__PKT_OLD_PREFIX__/share/control-center'
new_static_root = '/opt/himawari/releases/__PKT_DATE__-__PKT_LABEL__/share/control-center'


def web_route(capability_ref, maximum_bytes):
    return {'scopeSource': 'private_temp', 'hostId': 'host:one', 'workerInstanceId': 'worker:one', 'capabilityRef': capability_ref, 'capabilityVersion': '1.0.0', 'maximumBytes': maximum_bytes, 'providers': ['exa-public', 'deepseek'], 'providerSecrets': {'deepseek': 'deepseek-web'}}


original = {
    'ownerId': 'owner:one',
    'agentId': 'agent:one',
    'deploymentId': 'deployment:one',
    'stateRoot': '/fixture/state',
    'http': {'host': '127.0.0.1', 'port': 8787, 'staticRoot': old_static_root},
    'identity': {'issuer': 'https://team.cloudflareaccess.com', 'audience': 'audience', 'jwksUrl': 'https://team.cloudflareaccess.com/cdn-cgi/access/certs', 'jwksCacheMilliseconds': 300000, 'jwksTimeoutMilliseconds': 2000, 'jwksMaximumBodyBytes': 65536, 'clockToleranceSeconds': 30, 'identityLookupTimeoutMilliseconds': 2000, 'identityLookupMaximumBodyBytes': 65536, 'recentAuthentication': {'maximumAgeMilliseconds': 900000, 'clockSkewMilliseconds': 30000}, 'bootstrap': {'enabled': False, 'expiresAt': '2026-11-01T00:00:00.000Z', 'tokenSecretRef': 'identity-bootstrap'}, 'csrf': {'keySecretRef': 'identity-csrf', 'ttlMilliseconds': 1800000}},
    'runPolicy': {
        'maxWallTimeMs': 1500,
        'coding': {'hostId': 'host:one', 'workerInstanceId': 'worker:one', 'grantId': 'directory:himawari-prod-workspace-20261015', 'capabilityRef': 'himawari.pi-coding', 'capabilityVersion': '1.0.0', 'maximumBytes': 49152, 'enabledTools': ['read', 'write', 'edit', 'bash', 'find', 'grep', 'ls'], 'approval': 'workspace_auto'},
        'publicSearch': web_route('himawari.public-search', 4096),
        'publicFetch': web_route('himawari.public-fetch', __PKT_ORIGINAL_PUBLIC_FETCH_BYTES__),
    },
    'secretReferences': [{'ref': 'vercel-gateway', 'version': 'v1', 'purpose': 'model-gateway', 'scope': 'deployment:one'}, {'ref': 'identity-bootstrap', 'version': 'v1', 'purpose': 'identity-bootstrap', 'scope': 'deployment:one'}, {'ref': 'identity-csrf', 'version': 'v1', 'purpose': 'identity-csrf', 'scope': 'deployment:one'}],
    'modelDescriptors': [{'ref': '__PKT_MODEL_REF__', 'role': 'primary', 'contextWindow': __PKT_ORIGINAL_CONTEXT_WINDOW__, 'maxTokens': __PKT_ORIGINAL_MAX_TOKENS__, 'cost': {'input': 0.45, 'output': 1.8}}, {'ref': 'qwen-embedding', 'role': 'embedding', 'dimensions': 4096}],
    'memory': {'dimensions': 4096, 'minimumSimilarity': 0.6},
    'capabilityDeployment': {'snapshotPath': '/fixture/snapshot', 'sha256': 'sha256:' + '1' * 64},
}

failures = []
before = json.dumps(original, sort_keys=True)
accepted = static_root_configuration(copy.deepcopy(original))
wanted = copy.deepcopy(original)
del wanted['http']['staticRoot']
del wanted['capabilityDeployment']
wanted['identity'] = {'kind': 'built-in', 'recentAuthentication': {'maximumAgeMilliseconds': 900000, 'clockSkewMilliseconds': 30000}}
wanted['secretReferences'] = [wanted['secretReferences'][0], {'ref': 'identity-csrf', 'version': 'v1', 'purpose': 'thread-search', 'scope': 'deployment:one'}]
wanted['modelDescriptors'][0].update(contextWindow=__PKT_TARGET_CONTEXT_WINDOW__, maxTokens=__PKT_TARGET_MAX_TOKENS__)
wanted['runPolicy']['publicFetch']['maximumBytes'] = __PKT_TARGET_PUBLIC_FETCH_BYTES__
approved_embedding = json.loads('__PKT_TARGET_EMBEDDING_JSON__')
if approved_embedding is not None:
    wanted['modelDescriptors'][1] = approved_embedding
    wanted['memory'] = {'dimensions': approved_embedding['dimensions']}
approved_speech = json.loads('__PKT_TARGET_SPEECH_JSON__')
if approved_speech is not None:
    wanted['speech'] = approved_speech
approved_voice_call = json.loads('__PKT_TARGET_VOICE_CALL_JSON__')
if approved_voice_call is not None:
    wanted['voiceCall'] = approved_voice_call
for key, value in json.loads('__PKT_TARGET_RUN_POLICY_JSON__').items():
    wanted['runPolicy'][key] = value
for secret in json.loads('__PKT_TARGET_SECRET_REFERENCES_JSON__'):
    wanted['secretReferences'] = [entry for entry in wanted['secretReferences'] if entry['ref'] != secret['ref']] + [secret]
approved_socket = json.loads('__PKT_TARGET_HTTP_SOCKET_JSON__')
if approved_socket is not None:
    wanted['http'].pop('listenHost', None)
    wanted['http'].pop('listenPort', None)
    wanted['http']['listenSocketPath'] = approved_socket
approved_runtime = json.loads('__PKT_TARGET_RUNTIME_DIRECTORY_JSON__')
if approved_runtime is not None:
    wanted['runtimeDirectory'] = approved_runtime
if accepted != wanted:
    failures.append('SWITCH_EXPECTED_CONFIG_NOT_ONLY_APPROVED_FIELDS')
already_removed = copy.deepcopy(original)
del already_removed['http']['staticRoot']
if static_root_configuration(already_removed) != wanted:
    failures.append('SWITCH_STATIC_ROOT_ALREADY_REMOVED_NOT_ACCEPTED')
if json.dumps(original, sort_keys=True) != before:
    failures.append('SWITCH_EXPECTED_CONFIG_MUTATED_ORIGINAL')
already_switched = copy.deepcopy(wanted)
already_switched['http']['staticRoot'] = old_static_root
already_switched['capabilityDeployment'] = copy.deepcopy(original['capabilityDeployment'])
already_switched['modelDescriptors'] = copy.deepcopy(original['modelDescriptors'])
already_switched['runPolicy']['publicFetch']['maximumBytes'] = __PKT_ORIGINAL_PUBLIC_FETCH_BYTES__
if static_root_configuration(already_switched) != wanted:
    failures.append('SWITCH_BUILT_IN_IDENTITY_ALREADY_SWITCHED_NOT_ACCEPTED')
built_in_with_web_login = copy.deepcopy(original)
built_in_with_web_login['identity'] = {'kind': 'built-in', 'sessionIdleMilliseconds': 1800000, 'sessionAbsoluteMilliseconds': 28800000, 'recentAuthentication': {'maximumAgeMilliseconds': 900000, 'clockSkewMilliseconds': 30000}, 'csrf': {'keySecretRef': 'identity-csrf', 'ttlMilliseconds': 600000}}
built_in_with_web_login['secretReferences'] = [entry for entry in built_in_with_web_login['secretReferences'] if entry['purpose'] != 'identity-bootstrap']
if static_root_configuration(built_in_with_web_login) != wanted:
    failures.append('SWITCH_BUILT_IN_IDENTITY_FROM_WEB_LOGIN_SHAPE_DIFFERS')

common = (packet / 'maintenance' / 'maintenance-common.mjs').resolve().as_uri()
script = 'import { staticRootConfigurationBytes } from ' + json.dumps(common) + '; process.stdout.write(staticRootConfigurationBytes(JSON.parse(process.argv[1])));'
maintenance = subprocess.run([sys.argv[1], '--input-type=module', '-e', script, json.dumps(original, ensure_ascii=False)], capture_output=True, check=False)
if maintenance.returncode != 0:
    failures.append('SWITCH_MAINTENANCE_EXPECTATION_FAILED:' + maintenance.stderr.decode(errors='replace')[-400:])
elif maintenance.stdout != (json.dumps(accepted, indent=2, ensure_ascii=False) + '\n').encode():
    failures.append('SWITCH_AND_MAINTENANCE_EXPECTED_CONFIG_DIFFER')

retired = json.loads('__PKT_RETIRED_CONFIGURATION_JSON__')
if not retired or any(not keys for keys in retired.values()):
    failures.append('SWITCH_RETIRED_FIELD_LIST_EMPTY')
kept = copy.deepcopy(original)
for path in retired:
    section = kept
    for part in path.split('.'):
        section = section.setdefault(part, {'enabled': True})
aged = copy.deepcopy(kept)
for path, keys in retired.items():
    section = aged
    for part in path.split('.'):
        section = section[part]
    for key in keys:
        section[key] = {'enabled': True}
aged_accepted = static_root_configuration(copy.deepcopy(aged))
if aged_accepted != static_root_configuration(copy.deepcopy(kept)) or aged == kept:
    failures.append('SWITCH_EXPECTED_CONFIG_KEEPS_RETIRED_FIELDS')
aged_maintenance = subprocess.run([sys.argv[1], '--input-type=module', '-e', script, json.dumps(aged, ensure_ascii=False)], capture_output=True, check=False)
if aged_maintenance.returncode != 0:
    failures.append('SWITCH_MAINTENANCE_AGED_EXPECTATION_FAILED:' + aged_maintenance.stderr.decode(errors='replace')[-400:])
elif aged_maintenance.stdout != (json.dumps(aged_accepted, indent=2, ensure_ascii=False) + '\n').encode():
    failures.append('SWITCH_AND_MAINTENANCE_EXPECTED_CONFIG_DIFFER_ON_RETIRED_FIELDS')


def rejects(name, code, change):
    value = copy.deepcopy(original)
    change(value)
    try:
        static_root_configuration(value)
    except RuntimeError as error:
        if str(error) != code:
            failures.append(name + ':' + str(error))
        return
    failures.append(name + ':ACCEPTED')


rejects('original static root already new', '__PKT_LABEL_UPPER___SWITCH_ORIGINAL_STATIC_ROOT_CHANGED', lambda value: value['http'].update(staticRoot=new_static_root))
rejects('original context window old', '__PKT_LABEL_UPPER___SWITCH_ORIGINAL_MODEL_DESCRIPTOR_CHANGED', lambda value: value['modelDescriptors'][0].update(contextWindow=__PKT_ORIGINAL_CONTEXT_WINDOW__ - 1))
rejects('original output limit old', '__PKT_LABEL_UPPER___SWITCH_ORIGINAL_MODEL_DESCRIPTOR_CHANGED', lambda value: value['modelDescriptors'][0].update(maxTokens=__PKT_ORIGINAL_MAX_TOKENS__ - 1))
rejects('original model missing', '__PKT_LABEL_UPPER___SWITCH_ORIGINAL_MODEL_DESCRIPTOR_CHANGED', lambda value: value['modelDescriptors'].pop(0))
rejects('original budgets present', '__PKT_LABEL_UPPER___SWITCH_ORIGINAL_BUDGETS_PRESENT', lambda value: value.update(budgets={'global': {'limitUsd': 1}}))
rejects('original fetch limit old', '__PKT_LABEL_UPPER___SWITCH_ORIGINAL_PUBLIC_FETCH_CHANGED', lambda value: value['runPolicy']['publicFetch'].update(maximumBytes=__PKT_ORIGINAL_PUBLIC_FETCH_BYTES__ - 1))
rejects('original identity without recent authentication', '__PKT_LABEL_UPPER___SWITCH_ORIGINAL_IDENTITY_CHANGED', lambda value: value['identity'].pop('recentAuthentication'))
rejects('original without fetch route', '__PKT_LABEL_UPPER___SWITCH_ORIGINAL_PUBLIC_FETCH_CHANGED', lambda value: value['runPolicy'].pop('publicFetch'))
if approved_embedding is not None:
    rejects('original embedding missing', '__PKT_LABEL_UPPER___SWITCH_ORIGINAL_EMBEDDING_DESCRIPTOR_CHANGED', lambda value: value['modelDescriptors'].pop(1))
    rejects('original memory missing', '__PKT_LABEL_UPPER___SWITCH_ORIGINAL_EMBEDDING_DESCRIPTOR_CHANGED', lambda value: value.pop('memory'))

authority_function = [node for node in ast.parse(source).body if isinstance(node, ast.FunctionDef) and node.name == 'authority_at_stop']
exec(compile(ast.Module(body=authority_function, type_ignores=[]), 'S7-switch-start-readback.py', 'exec'), namespace)
authority_at_stop = namespace['authority_at_stop']
frozen_authority = {'deploymentId': 'deployment:one', 'ownerId': 'owner:one', 'agentId': 'agent:one', 'status': 'active', 'authorityEpoch': 3, 'fencingToken': 7}
authority_failures = []
for name, observed in [('unchanged since the freeze', dict(frozen_authority)), ('same holder restarted since the freeze', {**frozen_authority, 'fencingToken': 8})]:
    try:
        if authority_at_stop(dict(frozen_authority), observed) != observed:
            authority_failures.append('SWITCH_STOPPED_AUTHORITY_NOT_RETURNED:' + name)
    except RuntimeError as error:
        authority_failures.append('SWITCH_STOPPED_AUTHORITY_REJECTED:' + name + ':' + str(error))
for name, observed in [('epoch changed', {**frozen_authority, 'authorityEpoch': 4}), ('another deployment', {**frozen_authority, 'deploymentId': 'deployment:two'}), ('not active', {**frozen_authority, 'status': 'retired'}), ('token went down', {**frozen_authority, 'fencingToken': 6}), ('token not an integer', {**frozen_authority, 'fencingToken': '8'}), ('token is a boolean', {**frozen_authority, 'fencingToken': True}), ('token missing', {key: value for key, value in frozen_authority.items() if key != 'fencingToken'}), ('extra field', {**frozen_authority, 'transferId': 'transfer:one'}), ('authority missing', None)]:
    try:
        authority_at_stop(dict(frozen_authority), observed)
        authority_failures.append('SWITCH_STOPPED_AUTHORITY_ACCEPTED:' + name)
    except RuntimeError as error:
        if str(error) != '__PKT_LABEL_UPPER___SWITCH_STOPPED_AUTHORITY_CHANGED':
            authority_failures.append('SWITCH_STOPPED_AUTHORITY_WRONG_CODE:' + name + ':' + str(error))
failures.extend(authority_failures)
if not authority_failures:
    print('SWITCH_STOPPED_AUTHORITY_FIXTURES_PASSED cases=11')

if failures:
    for failure in failures:
        print('SWITCH_CONFIG_FIXTURE_FAILED ' + failure)
    sys.exit(1)
print('SWITCH_CONFIG_FIXTURES_PASSED cases=' + str(11 if approved_embedding is None else 13))
