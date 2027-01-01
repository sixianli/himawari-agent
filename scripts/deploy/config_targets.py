import json
import math
from pathlib import Path
import re

REPO = Path(__file__).resolve().parent.parent.parent
RETIRED_CONFIGURATION = {'runPolicy.coding': ['workerInstanceId'], 'runPolicy.publicSearch': ['workerInstanceId'], 'runPolicy.publicFetch': ['workerInstanceId'], 'http': ['previewOrigin', 'maximumStaticAssetBytes', 'sessionCookieName'], 'memory': ['adapter'], 'runPolicy': ['webPush', 'museIntake', 'homeUrgency', 'mcpRead', 'maxMemoryClassification', 'deliveryTiming', 'maxSelectedMemories', 'voiceAddressee', 'systemInstruction', 'timeZone', 'ownerIntentCheck'], 'runPolicy.importDuplicates': ['model', 'secretRef', 'yesAtLeastPermille', 'noAtMostPermille', 'requestTimeoutMs'], 'runPolicy.proactive': ['demoInbox', 'backoffThreshold', 'memoryMinimumSimilarity', 'perCheckCostMicros', 'bodyCharactersPerMail', 'bodyCharactersPerBatch', 'relatedMailsPerMail', 'relatedCharactersPerMail', 'relatedCharactersPerRelatedMail', 'relatedRequestsPerCheck', 'wholeThreadMailsPerMail', 'wholeThreadCharactersPerMail', 'reviewSilentSharePermille', 'reviewPrereview']}


class ConfigurationRefused(Exception):
    pass


def refuse(code, detail=''):
    raise ConfigurationRefused((code + ' ' + str(detail)).strip())


SPEECH_TARGET_KEYS = {'adapter', 'provider', 'model', 'voice', 'languageType', 'firstAudioTimeoutMs', 'nextAudioTimeoutMs', 'maximumCharacters', 'monthly'}
SPEECH_MONTHLY_KEYS = {'mostUsdCents', 'keptForOneCallUsdCents', 'usdCentsPerTenThousandCharacters'}
SPEECH_ROUTES = ({'magpieModelRef'}, {'baseUrl', 'secretRef'})
SPEECH_ADAPTERS = ('dashscope-qwen-tts',)
EMBEDDING_TARGET_KEYS = {'ref', 'role', 'provider', 'model', 'version', 'disclosure', 'secretRef', 'capabilities', 'cost', 'dimensions', 'artifactSha256'}
EMBEDDING_PROFILES = {
    ('local-onnx', 'jina-embeddings-v5-text-small-retrieval-int8'): (1024,),
    ('local-onnx', 'qwen3-embedding-0.6b-int8'): (1024,),
}


def finite_non_negative(value):
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(float(value)) and value >= 0
    except OverflowError:
        return False


def speech_target(target):
    if target is None:
        return 'null'
    reference = re.compile(r'[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}')
    if not isinstance(target, dict) or set(target) not in [SPEECH_TARGET_KEYS | route for route in SPEECH_ROUTES] or target['adapter'] not in SPEECH_ADAPTERS:
        refuse('PACKET_SPEECH_TARGET_INVALID', target)
    if not all(isinstance(target[key], str) and reference.fullmatch(target[key]) for key in {'magpieModelRef', 'secretRef', 'model', 'voice'} & set(target)):
        refuse('PACKET_SPEECH_TARGET_INVALID', target)
    if 'baseUrl' in target and (not isinstance(target['baseUrl'], str) or not re.fullmatch(r'https://[A-Za-z0-9.-]+(?::\d+)?(?:/[A-Za-z0-9._~/-]*)?', target['baseUrl'])):
        refuse('PACKET_SPEECH_TARGET_INVALID', target)
    if not isinstance(target['provider'], str) or not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,63}', target['provider']) or not isinstance(target['languageType'], str) or not re.fullmatch(r'[A-Za-z]{2,32}', target['languageType']):
        refuse('PACKET_SPEECH_TARGET_INVALID', target)
    if type(target['firstAudioTimeoutMs']) is not int or not 200 <= target['firstAudioTimeoutMs'] <= 10000 or type(target['maximumCharacters']) is not int or not 1 <= target['maximumCharacters'] <= 600:
        refuse('PACKET_SPEECH_TARGET_INVALID', target)
    if type(target['nextAudioTimeoutMs']) is not int or not 500 <= target['nextAudioTimeoutMs'] <= 30000:
        refuse('PACKET_SPEECH_TARGET_INVALID', target)
    monthly = target['monthly']
    if not isinstance(monthly, dict) or set(monthly) != SPEECH_MONTHLY_KEYS or not all(type(cents) is int and cents >= 1 for cents in monthly.values()):
        refuse('PACKET_SPEECH_TARGET_INVALID', target)
    if monthly['mostUsdCents'] > 100000 or monthly['keptForOneCallUsdCents'] > monthly['mostUsdCents'] or monthly['usdCentsPerTenThousandCharacters'] > 10000:
        refuse('PACKET_SPEECH_TARGET_INVALID', target)
    return json.dumps(target, sort_keys=True, separators=(',', ':'), ensure_ascii=False)


VOICE_CALL_TARGET_KEYS = {'quietSeconds', 'fastWhilePlanLasts', 'view'}
VOICE_CALL_VIEW_MOST = {'keepSeconds': 30, 'keepPictures': 16}
VOICE_CALL_PLAN_KEYS = {'provider', 'stopAtPercent', 'windows'}


def voice_call_target(target):
    if target is None:
        return 'null'
    if not isinstance(target, dict) or not {'quietSeconds'} <= set(target) <= VOICE_CALL_TARGET_KEYS:
        refuse('PACKET_VOICE_CALL_TARGET_INVALID', target)
    quiet = target['quietSeconds']
    if type(quiet) is not int or not 10 <= quiet <= 3600:
        refuse('PACKET_VOICE_CALL_TARGET_INVALID', target)
    if 'view' in target:
        view = target['view']
        if not isinstance(view, dict) or set(view) != set(VOICE_CALL_VIEW_MOST) or not all(type(view[key]) is int and 1 <= view[key] <= most for key, most in VOICE_CALL_VIEW_MOST.items()):
            refuse('PACKET_VOICE_CALL_TARGET_INVALID', target)
    if 'fastWhilePlanLasts' not in target:
        return json.dumps(target, sort_keys=True, separators=(',', ':'))
    plan = target['fastWhilePlanLasts']
    if not isinstance(plan, dict) or set(plan) != VOICE_CALL_PLAN_KEYS:
        refuse('PACKET_VOICE_CALL_TARGET_INVALID', target)
    windows = plan['windows']
    if not isinstance(plan['provider'], str) or not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,63}', plan['provider']) or type(plan['stopAtPercent']) is not int or not 1 <= plan['stopAtPercent'] <= 100:
        refuse('PACKET_VOICE_CALL_TARGET_INVALID', target)
    if not isinstance(windows, list) or not windows or not all(isinstance(name, str) and name.strip() for name in windows) or len(set(windows)) != len(windows):
        refuse('PACKET_VOICE_CALL_TARGET_INVALID', target)
    return json.dumps(target, sort_keys=True, separators=(',', ':'))


PHONE_TARGET_SHAPE = {
    'number': lambda value: isinstance(value, str) and re.fullmatch(r'\+[1-9][0-9]{6,14}', value),
    'country': lambda value: isinstance(value, str) and re.fullmatch(r'[A-Z]{2}', value),
    'timeZone': lambda value: isinstance(value, str) and re.fullmatch(r'[A-Za-z_]+(?:/[A-Za-z_+-]+)+', value),
    'rates': lambda value: isinstance(value, dict) and bool(value) and all(
        isinstance(rate, dict) and set(rate) == {'yenHundredths', 'everySeconds'} and type(rate['yenHundredths']) is int and rate['yenHundredths'] >= 0 and type(rate['everySeconds']) is int and rate['everySeconds'] > 0 for rate in value.values()
    ),
    'mostYenAMonth': lambda value: type(value) is int and value > 0,
    'mostMinutesACall': lambda value: type(value) is int and value > 0,
    'lateByMostMinutes': lambda value: type(value) is int and value > 0,
    'talkModelRef': lambda value: isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}', value),
    'translateModelRef': lambda value: isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}', value),
}
PHONE_LINE_SECRET_PURPOSE = 'phone-line'
PHONE_MACHINE_SECRET_PURPOSE = 'voice-front-host'
PHONE_SECRET_SCOPE = 'agent'
PHONE_FRONT_SETTINGS = REPO / 'scripts/phone-front/phone-front.json'
PHONE_LINE_SETTINGS = REPO / 'scripts/phone-line/phone-line.json'


def phone_target(target):
    if target is None:
        return None, []
    if not isinstance(target, dict) or set(target) - {'practice'} != set(PHONE_TARGET_SHAPE) or not all(accept(target[key]) for key, accept in PHONE_TARGET_SHAPE.items()) or type(target.get('practice', False)) is not bool:
        refuse('PACKET_PHONE_TARGET_INVALID', target)
    front, line = json.loads(PHONE_FRONT_SETTINGS.read_text()), json.loads(PHONE_LINE_SETTINGS.read_text())
    if target['mostMinutesACall'] * 60 >= front['callSeconds']:
        refuse('PACKET_PHONE_CALL_LONGER_THAN_THE_MACHINE_STAYS', target['mostMinutesACall'])
    host = front['host']
    machine = {'cpu': front['cpu'], 'memoryMiB': front['memoryMiB'], 'regionMultiplier': 1, 'idleSeconds': front['scaledownSeconds']}
    practice = target.get('practice', False)
    if not practice and any(rate['yenHundredths'] == 0 for rate in target['rates'].values()):
        refuse('PACKET_PHONE_TARGET_INVALID', target)
    phone = {
        **{key: target[key] for key in PHONE_TARGET_SHAPE},
        'line': {'url': 'http://127.0.0.1:' + str(line['port']), 'user': line['user'], 'secretRef': line['secret']['ref'], 'endpoint': line['practiceEndpoint' if practice else 'endpoint'], 'ringSeconds': line['ringSeconds'], 'incomingApp': line['incoming']['app']},
        'front': {'app': front['app'], 'className': host['className'], 'method': host['method'], 'secretRef': host['secret']['ref'], 'monthlyCreditMicros': front['monthlyCapUsd'] * 1_000_000, 'waitSeconds': front['waitForGpuSeconds'], 'machines': [{'gpu': price.removeprefix('gpu_hour_cost_').upper(), **machine} for price in front['gpu'].values()]},
    }
    return phone, [
        {**line['secret'], 'purpose': PHONE_LINE_SECRET_PURPOSE, 'scope': PHONE_SECRET_SCOPE},
        {**host['secret'], 'purpose': PHONE_MACHINE_SECRET_PURPOSE, 'scope': PHONE_SECRET_SCOPE},
    ]


BROWSER_TARGET_KEYS = {'maxOutputBytes', 'maxTextChars', 'responseReserveMs', 'stepImageQuality', 'navigationTimeoutMs', 'actionTimeoutMs', 'settleMs', 'slowAfterMs', 'reopenAfterMs', 'giveUpAfterMs', 'publicKeepDays', 'refusalKeepHours', 'handOver'}
BROWSER_HAND_OVER_KEYS = {'controlSeconds', 'warnSeconds'}
COMPUTERS_SETTINGS = REPO / 'scripts/operations/computers/settings.json'


APP_CONNECTION_TARGET_KEYS = {'name', 'title', 'serverUrl', 'clientId', 'clientSecret', 'trustsReadOnlyLabels'}
APP_CONNECTION_SECRET_PURPOSE = 'app-connection-client'
APP_CONNECTION_SECRET_SCOPE = 'agent'


def app_connections_target(target):
    if target is None:
        return None, []
    reference = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}')
    if not isinstance(target, list) or not target or len(target) > 32:
        refuse('PACKET_APP_CONNECTIONS_TARGET_INVALID', target)
    connections, secrets, names = [], [], set()
    for entry in target:
        if not isinstance(entry, dict) or set(entry) != APP_CONNECTION_TARGET_KEYS:
            refuse('PACKET_APP_CONNECTIONS_TARGET_INVALID', entry)
        secret = entry['clientSecret']
        valid = (
            isinstance(entry['name'], str) and re.fullmatch(r'[a-z][a-z0-9_]{0,63}', entry['name']) and entry['name'] not in names
            and isinstance(entry['title'], str) and 0 < len(entry['title']) <= 64
            and isinstance(entry['serverUrl'], str) and re.fullmatch(r'https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?', entry['serverUrl'])
            and isinstance(entry['clientId'], str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,255}', entry['clientId'])
            and type(entry['trustsReadOnlyLabels']) is bool
            and isinstance(secret, dict) and set(secret) == {'ref', 'version'}
            and all(isinstance(secret[key], str) and reference.fullmatch(secret[key]) for key in ('ref', 'version'))
            and secret['ref'] not in {known['ref'] for known in secrets}
        )
        if not valid:
            refuse('PACKET_APP_CONNECTIONS_TARGET_INVALID', entry)
        names.add(entry['name'])
        connections.append({'name': entry['name'], 'title': entry['title'], 'serverUrl': entry['serverUrl'], 'clientId': entry['clientId'], 'clientSecretRef': secret['ref'], 'trustsReadOnlyLabels': entry['trustsReadOnlyLabels']})
        secrets.append({'ref': secret['ref'], 'version': secret['version'], 'purpose': APP_CONNECTION_SECRET_PURPOSE, 'scope': APP_CONNECTION_SECRET_SCOPE})
    return connections, secrets


APPLE_PUSH_TARGET_KEYS = {'teamId', 'keyId', 'topics', 'environments', 'secret'}
APPLE_PUSH_SECRET_PURPOSE = 'apple-push'
APPLE_PUSH_SECRET_SCOPE = 'agent'


def apple_push_target(target):
    if target is None:
        return None, []
    reference = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}')
    topic = re.compile(r'[A-Za-z0-9][A-Za-z0-9.-]{0,231}')

    def distinct(values, accept):
        return isinstance(values, list) and 0 < len(values) <= 16 and len(set(values)) == len(values) and all(isinstance(value, str) and accept(value) for value in values)

    valid = (
        isinstance(target, dict) and set(target) == APPLE_PUSH_TARGET_KEYS
        and all(isinstance(target[key], str) and re.fullmatch(r'[A-Z0-9]{10}', target[key]) for key in ('teamId', 'keyId'))
        and distinct(target['topics'], topic.fullmatch)
        and distinct(target['environments'], lambda value: value in ('development', 'production'))
        and isinstance(target['secret'], dict) and set(target['secret']) == {'ref', 'version'}
        and all(isinstance(target['secret'][key], str) and reference.fullmatch(target['secret'][key]) for key in ('ref', 'version'))
    )
    if not valid:
        refuse('PACKET_APPLE_PUSH_TARGET_INVALID', target)
    secret = target['secret']
    policy = {'secretRef': secret['ref'], 'teamId': target['teamId'], 'keyId': target['keyId'], 'topics': list(target['topics']), 'environments': list(target['environments'])}
    return policy, [{'ref': secret['ref'], 'version': secret['version'], 'purpose': APPLE_PUSH_SECRET_PURPOSE, 'scope': APPLE_PUSH_SECRET_SCOPE}]


PROJECTS_GITHUB_SECRET_PURPOSE = 'projects-github'
PROJECTS_GITHUB_SECRET_SCOPE = 'agent'


def projects_github_target(target):
    if target is None:
        return None, []
    reference = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}')
    secret = target.get('secret') if isinstance(target, dict) else None
    valid = (
        isinstance(target, dict) and set(target) == {'appId', 'secret'}
        and isinstance(target['appId'], str) and re.fullmatch(r'[1-9][0-9]{0,18}', target['appId'])
        and isinstance(secret, dict) and set(secret) == {'ref', 'version'}
        and all(isinstance(secret[key], str) and reference.fullmatch(secret[key]) for key in ('ref', 'version'))
    )
    if not valid:
        refuse('PACKET_PROJECTS_GITHUB_TARGET_INVALID', target)
    return {'secretRef': secret['ref'], 'appId': target['appId']}, [{'ref': secret['ref'], 'version': secret['version'], 'purpose': PROJECTS_GITHUB_SECRET_PURPOSE, 'scope': PROJECTS_GITHUB_SECRET_SCOPE}]


PICTURE_MAKER_SECRET_PURPOSE = 'picture-maker'
PICTURE_MAKER_SECRET_SCOPE = 'agent'
PICTURE_MAKER_SETTINGS = {
    'company': lambda value: isinstance(value, str) and re.fullmatch(r'\S(?:.{0,62}\S)?', value),
    'baseUrl': lambda value: isinstance(value, str) and re.fullmatch(r'https://[A-Za-z0-9.-]+(?::\d+)?(?:/[A-Za-z0-9._~/-]*)?', value),
    'secret': lambda value: isinstance(value, dict) and set(value) == {'ref', 'version'} and all(isinstance(part, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', part) for part in value.values()),
    'model': lambda value: isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}', value),
    'size': lambda value: isinstance(value, str) and re.fullmatch(r'([1-9][0-9]{2,3})x\1', value),
    'timeoutMs': lambda value: type(value) is int and 1000 <= value <= 300000,
    'usdMicrosPerPicture': lambda value: type(value) is int and 0 <= value <= 10000000,
    'mostUsdCentsAMonth': lambda value: type(value) is int and 1 <= value <= 100000,
}


def picture_maker_target(target, judgments=None):
    if target is None:
        return None, []
    if not accepted(target, PICTURE_MAKER_SETTINGS):
        refuse('PACKET_PICTURE_MAKER_TARGET_INVALID', target)
    if 'lookAllowed' not in (judgments or {}):
        refuse('PACKET_PICTURE_MAKER_NOT_LOOKED_AT', 'every photo and every drawing is looked at first: set configTargets.judgments.lookAllowed')
    secret = target['secret']
    settings = {key: value for key, value in target.items() if key != 'secret'}
    return {**settings, 'secretRef': secret['ref']}, [{'ref': secret['ref'], 'version': secret['version'], 'purpose': PICTURE_MAKER_SECRET_PURPOSE, 'scope': PICTURE_MAKER_SECRET_SCOPE}]


def secret_references_target(app_connections, apple_push=None, projects_github=None, phone=None, picture_maker=None, judgments=None):
    secrets = app_connections_target(app_connections)[1] + apple_push_target(apple_push)[1] + projects_github_target(projects_github)[1] + phone_target(phone)[1] + picture_maker_target(picture_maker, judgments)[1]
    if len({secret['ref'] for secret in secrets}) != len(secrets):
        refuse('PACKET_SECRET_REFERENCE_DUPLICATE', secrets)
    return json.dumps(secrets, separators=(',', ':'), ensure_ascii=False)


def operator_target(target):
    if target is None:
        return None
    if target is not True:
        refuse('PACKET_OPERATOR_TARGET_INVALID', target)
    return True


MAILBOX_TARGET_SHAPE = {
    'name': re.compile(r'[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?'),
    'domain': re.compile(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}'),
    'incomingTokenSha256': re.compile(r'[0-9a-f]{64}'),
}


def mailbox_target(target):
    if target is None:
        return None
    sending = {} if not isinstance(target, dict) or 'sendingService' not in target else {'sendingService': target['sendingService']}
    if not isinstance(target, dict) or set(target) - set(sending) != set(MAILBOX_TARGET_SHAPE) or sending.get('sendingService', 'oracle') != 'oracle' or not all(isinstance(target[key], str) and shape.fullmatch(target[key]) for key, shape in MAILBOX_TARGET_SHAPE.items()):
        refuse('PACKET_MAILBOX_TARGET_INVALID', target)
    return {**{key: target[key] for key in MAILBOX_TARGET_SHAPE}, **sending}


JUDGMENT_KINDS_SOURCE = REPO / 'packages/application/src/ports/judgment.ts'
JUDGMENT_SETTINGS = {
    'modelRef': lambda value: isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}', value),
    'minConfidence': lambda value: type(value) is int and 0 <= value <= 1000,
    'timeoutMs': lambda value: type(value) is int and 500 <= value <= 60000,
}


JUDGMENT_PLAN = {
    'provider': JUDGMENT_SETTINGS['modelRef'],
    'stopAtPercent': lambda value: type(value) is int and 1 <= value <= 100,
}


def accepted(settings, shape):
    return isinstance(settings, dict) and set(settings) == set(shape) and all(accept(settings[key]) for key, accept in shape.items())


def judgments_that_stop_for_the_plan():
    declared = re.search(r'export const JUDGMENTS_THAT_STOP_FOR_THE_PLAN\b.*?Object\.freeze\(\[(.*?)\]\);', JUDGMENT_KINDS_SOURCE.read_text(), re.S)
    kinds = re.findall(r'"([A-Za-z]+)"', declared.group(1)) if declared else []
    if not kinds:
        refuse('PACKET_JUDGMENT_PLAN_KINDS_UNREADABLE', str(JUDGMENT_KINDS_SOURCE))
    return frozenset(kinds)


def judgment_kinds():
    declared = re.search(r'export const JUDGMENT_KINDS = Object\.freeze\(\[(.*?)\] as const\);', JUDGMENT_KINDS_SOURCE.read_text(), re.S)
    kinds = re.findall(r'"([A-Za-z]+)"', declared.group(1)) if declared else []
    if not kinds:
        refuse('PACKET_JUDGMENT_KINDS_UNREADABLE', str(JUDGMENT_KINDS_SOURCE))
    return frozenset(kinds)


def judgments_used_together():
    declared = re.search(r'export const JUDGMENTS_USED_TOGETHER\b.*?Object\.freeze\(\[(.*?)\]\);', JUDGMENT_KINDS_SOURCE.read_text(), re.S)
    pairs = re.findall(r'\["([A-Za-z]+)", "([A-Za-z]+)"\]', declared.group(1)) if declared else []
    if not pairs:
        refuse('PACKET_JUDGMENT_PAIRS_UNREADABLE', str(JUDGMENT_KINDS_SOURCE))
    return pairs


def judgments_target(target):
    if target is None:
        return None
    if not isinstance(target, dict) or not target or not set(target) <= judgment_kinds() or any((one in target) != (other in target) for one, other in judgments_used_together()):
        refuse('PACKET_JUDGMENTS_TARGET_INVALID', target)
    planned = judgments_that_stop_for_the_plan()
    for kind, settings in target.items():
        shape = {**JUDGMENT_SETTINGS, 'plan': lambda plan: accepted(plan, JUDGMENT_PLAN)} if kind in planned else JUDGMENT_SETTINGS
        if not accepted(settings, shape):
            refuse('PACKET_JUDGMENTS_TARGET_INVALID', {kind: settings})
    return target


def run_endings_target(target):
    if target is None:
        return None
    if not isinstance(target, dict) or set(target) != {'goOn'} or type(target['goOn']) is not bool:
        refuse('PACKET_RUN_ENDINGS_TARGET_INVALID', target)
    return dict(target)


def project_pace_target(target):
    if target is None:
        return None
    if not isinstance(target, dict) or set(target) != {'quietMinutes', 'commandMinutes'} or any(type(value) is not int for value in target.values()) or not 1 <= target['quietMinutes'] <= target['commandMinutes'] <= 1440:
        refuse('PACKET_PROJECT_PACE_TARGET_INVALID', target)
    return dict(target)


def run_policy_target(target, app_connections=None, apple_push=None, operator=None, mailbox=None, judgments=None, projects_github=None, run_endings=None, project_pace=None, phone=None):
    optional = {
        'appConnections': app_connections_target(app_connections)[0],
        'applePush': apple_push_target(apple_push)[0],
        'operator': operator_target(operator),
        'mailbox': mailbox_target(mailbox),
        'judgments': judgments_target(judgments),
        'projectsGithub': projects_github_target(projects_github)[0],
        'runEndings': run_endings_target(run_endings),
        'projectPace': project_pace_target(project_pace),
        'phone': phone_target(phone)[0],
    }
    additions = {**computers_target(target), **{key: value for key, value in optional.items() if value is not None}}
    return json.dumps(additions, separators=(',', ':'), ensure_ascii=False)


def computers_target(target):
    if target is None:
        return {}
    if not isinstance(target, dict) or set(target) != {'browser'}:
        refuse('PACKET_COMPUTERS_TARGET_INVALID', target)
    browser = target['browser']
    if not isinstance(browser, dict) or set(browser) != BROWSER_TARGET_KEYS or any(type(browser[key]) is not int or browser[key] < 0 for key in browser if key != 'handOver'):
        refuse('PACKET_COMPUTERS_TARGET_INVALID', target)
    hand_over = browser['handOver']
    if not isinstance(hand_over, dict) or set(hand_over) != BROWSER_HAND_OVER_KEYS or any(type(hand_over[key]) is not int for key in hand_over) or not 0 <= hand_over['warnSeconds'] < hand_over['controlSeconds'] or min(browser['publicKeepDays'], browser['refusalKeepHours']) < 1:
        refuse('PACKET_COMPUTERS_TARGET_INVALID', target)
    paths = json.loads(COMPUTERS_SETTINGS.read_text())['paths']
    computers = {'socketPath': paths['socket'], 'projectModelSocketPath': paths['projectRelaySocket']}
    for socket_path in computers.values():
        if not isinstance(socket_path, str) or not socket_path.startswith('/'):
            refuse('PACKET_COMPUTERS_SOCKET_INVALID', socket_path)
    return {'userComputers': computers, 'browser': {key: browser[key] for key in sorted(BROWSER_TARGET_KEYS)}}


def embedding_target(target):
    if target is None:
        return 'null'
    reference = re.compile(r'[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}')
    if not isinstance(target, dict) or target.get('role') != 'embedding' or not all(isinstance(target.get(key), str) and reference.fullmatch(target[key]) for key in ('ref', 'provider', 'model', 'version')):
        refuse('PACKET_EMBEDDING_TARGET_INVALID', target)
    if set(target) != EMBEDDING_TARGET_KEYS:
        refuse('PACKET_EMBEDDING_TARGET_INVALID', target)
    dimensions = EMBEDDING_PROFILES.get((target['provider'], target['model']))
    if dimensions is None or type(target['dimensions']) is not int or target['dimensions'] not in dimensions:
        refuse('PACKET_EMBEDDING_TARGET_INVALID', target)
    cost, capabilities = target['cost'], target['capabilities']
    if not isinstance(cost, dict) or set(cost) != {'input', 'output', 'cacheRead', 'cacheWrite'} or not all(finite_non_negative(value) for value in cost.values()):
        refuse('PACKET_EMBEDDING_TARGET_INVALID', target)
    if not isinstance(capabilities, list) or 'embedding' not in capabilities or not all(isinstance(value, str) and reference.fullmatch(value) for value in capabilities) or len(set(capabilities)) != len(capabilities):
        refuse('PACKET_EMBEDDING_TARGET_INVALID', target)
    if target['disclosure'] != 'local_only' or target['secretRef'] is not None or any(value != 0 for value in cost.values()):
        refuse('PACKET_EMBEDDING_TARGET_INVALID', target)
    if not isinstance(target['artifactSha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', target['artifactSha256']) or set(target['artifactSha256']) == {'0'}:
        refuse('PACKET_EMBEDDING_TARGET_INVALID', target)
    encoded = json.dumps(target, sort_keys=True, separators=(',', ':'), ensure_ascii=True)
    if "'" in encoded or '\\' in encoded:
        refuse('PACKET_EMBEDDING_TARGET_INVALID', target)
    return encoded
