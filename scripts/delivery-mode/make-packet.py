import argparse
import base64
from collections import Counter
import concurrent.futures
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
TEMPLATE = HERE / 'packet-template'
INSTANCES = HERE / 'instances'
CHECK_ACCOUNT = HERE / 'check-account.json'
PACKAGE_MANIFEST = 'package.json'
PACKAGE_BUNDLE = 'source.bundle'
PACKAGE_COMPUTER_IMAGES = 'computer-images.json'
PACKAGE_REFS = 'refs/himawari-packages/'
PACKAGE_REFS_KEPT = 20
PLACEHOLDER = re.compile(r'__PKT_[A-Z0-9_]+?__')
SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4']
FIRST_INSTALL_LABEL = 'firstinstall'
LABEL_SHAPE = re.compile(r'[a-z][a-z0-9]{2,39}')
RETIRED_CONFIGURATION = {'runPolicy.coding': ['workerInstanceId'], 'runPolicy.publicSearch': ['workerInstanceId'], 'runPolicy.publicFetch': ['workerInstanceId'], 'http': ['previewOrigin', 'maximumStaticAssetBytes', 'sessionCookieName'], 'memory': ['adapter'], 'runPolicy': ['webPush', 'museIntake', 'homeUrgency', 'mcpRead', 'maxMemoryClassification', 'deliveryTiming', 'maxSelectedMemories', 'voiceAddressee', 'systemInstruction', 'timeZone', 'ownerIntentCheck'], 'runPolicy.importDuplicates': ['model', 'secretRef', 'yesAtLeastPermille', 'noAtMostPermille', 'requestTimeoutMs'], 'runPolicy.proactive': ['demoInbox', 'backoffThreshold', 'memoryMinimumSimilarity', 'perCheckCostMicros', 'bodyCharactersPerMail', 'bodyCharactersPerBatch', 'relatedMailsPerMail', 'relatedCharactersPerMail', 'relatedCharactersPerRelatedMail', 'relatedRequestsPerCheck', 'wholeThreadMailsPerMail', 'wholeThreadCharactersPerMail', 'reviewSilentSharePermille', 'reviewPrereview']}
MIGRATIONS = 'packages/persistence-sqlite/src/migrations'
MIGRATION_ENGINE = 'packages/persistence-sqlite/src/migration-engine.ts'
MIGRATION_COMPARED_TABLES = ('product_state_records',)
S0_SCRIPTS = ('s0-db/read-s0-db.mjs', 'acceptance/helpers/observe-production-npm.py')
S0_OUTPUTS = ('s0-db-readback', 'npm-observed')
FREEZE_OUTPUTS = ('inputs/bindings.json', 'inputs/bindings.reviewed.json', 'freeze-manifest.json')
OWNED_SUMS = {'systemd/OWNED-SHA256SUMS': 'systemd', 'acceptance/OWNED-SHA256SUMS': 'acceptance', 'maintenance/OWNED-SHA256SUMS': ''}
SOURCE_CACHE_NAME = 'source-cache.git'
PARAMETERS = 'packet-parameters.json'
CHECKS_RECORD = 'packet-checks.json'
TOOLCHAIN_LOCK = 'ci/toolchain-lock.json'
NODE_ARCHITECTURES = {'x86_64': 'x64', 'aarch64': 'arm64'}
MATERIAL_FILES = ('context.json', 'source-build-inputs.json', 'node-modules.tar.gz', 'node-modules.json', 'npm-ls.json')
EXECUTION_NOTE = 'G180'
DISCOVERED_KEYS = ('OLD_PREFIX', 'OLD_OPERATIONS', 'ORIGINAL_CONTEXT_WINDOW', 'ORIGINAL_MAX_TOKENS', 'ORIGINAL_PUBLIC_FETCH_BYTES', 'HOSTNAME', 'SERVICE_UID', 'SERVICE_GID', 'NODE_SHA256', 'NODE_ARCH')
FAST_MODE_NOTE = 'skipped in fast delivery mode (DELIVERY_MODE=fast, ADR 0073, approved by Andy 2026-10-25T10:07Z; G180)'


def load_untested_claims():
    spec = importlib.util.spec_from_file_location('untested_claims', HERE / 'untested-claims.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


UNTESTED_CLAIMS = load_untested_claims()


class PacketError(Exception):
    pass


def refuse(code, detail=''):
    raise PacketError((code + ' ' + str(detail)).strip())


def sha(data):
    return hashlib.sha256(data).hexdigest()


def file_sha(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for block in iter(lambda: stream.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def git(*arguments, binary=False):
    child = subprocess.run(['git', '-C', str(REPO), *arguments], capture_output=True, check=False)
    if child.returncode != 0:
        refuse('PACKET_GIT_FAILED', ' '.join(arguments) + ' ' + child.stderr.decode(errors='replace').strip())
    return child.stdout if binary else child.stdout.decode().strip()


def load_instance(name, host=None):
    path = INSTANCES / (name + '.json')
    if not re.fullmatch(r'[a-z0-9-]+', name) or not path.is_file():
        refuse('PACKET_INSTANCE_UNKNOWN', name)
    instance = json.loads(path.read_text())
    address = host or os.environ.get('HIMAWARI_PACKET_HOST') or instance.get('host', {}).get('address')
    if not isinstance(address, str) or re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.:-]*', address) is None:
        refuse('PACKET_HOST_UNKNOWN', 'give the target with --host <address> or HIMAWARI_PACKET_HOST')
    instance['host'] = {**instance.get('host', {}), 'address': address}
    return instance


def release_label(commit):
    if not re.fullmatch(r'[0-9a-f]{40}', commit):
        refuse('PACKET_COMMIT_INVALID', commit)
    return 'c' + commit[:12]


def retry_label(label):
    found = re.fullmatch(r'(?P<base>c[0-9a-f]{12})(?:r(?P<attempt>[0-9]+))?', label)
    if found is None:
        refuse('PACKET_LABEL_NOT_DERIVABLE', label)
    return found.group('base') + 'r' + str(int(found.group('attempt') or 1) + 1)


def resolve_commit(reference):
    commit = git('rev-parse', '--verify', reference + '^{commit}')
    if not re.fullmatch(r'[0-9a-f]{40}', commit):
        refuse('PACKET_COMMIT_INVALID', reference)
    return commit


def require_current_scripts(commit):
    head = git('rev-parse', 'HEAD')
    if subprocess.run(['git', '-C', str(REPO), 'merge-base', '--is-ancestor', commit, head], capture_output=True, check=False).returncode != 0:
        refuse('PACKET_SCRIPTS_OLDER_THAN_COMMIT', 'these scripts are at ' + head + ', which does not contain ' + commit + '; run make-packet.py from a checkout of that commit')


TIMESTAMP_MIGRATION = re.compile(r'([0-9]{14})_([a-z][a-z0-9_]*)\.sql')
MIGRATION_META = re.compile(r'[0-9]{14}_[a-z][a-z0-9_]*\.meta\.json')


def migration_files(commit):
    legacy, timestamped = [], []
    for name in (Path(name).name for name in git('ls-tree', '--name-only', commit, MIGRATIONS + '/').splitlines()):
        legacy_match = re.fullmatch(r'([0-9]{4})_[a-z0-9_]+\.sql', name)
        timestamp_match = TIMESTAMP_MIGRATION.fullmatch(name)
        if legacy_match:
            legacy.append(int(legacy_match.group(1)))
        elif timestamp_match:
            timestamped.append((timestamp_match.group(1), timestamp_match.group(2), name))
        elif not MIGRATION_META.fullmatch(name):
            refuse('PACKET_MIGRATION_FILE_NOT_RECOGNIZED', name)
    legacy.sort()
    timestamped.sort()
    if not legacy or legacy != list(range(1, len(legacy) + 1)):
        refuse('PACKET_MIGRATIONS_NOT_CONTIGUOUS', legacy[-3:])
    if len({entry[0] for entry in timestamped}) != len(timestamped):
        refuse('PACKET_MIGRATION_IDS_NOT_UNIQUE', [entry[0] for entry in timestamped][-3:])
    return legacy, timestamped


def target_migration_ids(commit):
    legacy, timestamped = migration_files(commit)
    return ['%04d' % number for number in legacy] + [entry[0] for entry in timestamped]


def check_migration_replay(commit, applied_ids=None):
    command = ['node', str(REPO / 'scripts' / 'check-migration-conflicts.mjs'), '--commit', commit]
    if applied_ids is not None:
        command += ['--applied', ','.join(applied_ids)]
    try:
        child = subprocess.run(command, capture_output=True, text=True, check=False, timeout=300)
    except subprocess.TimeoutExpired:
        raise PacketError('MIGRATION_REPLAY_TIMED_OUT ' + commit)
    if child.returncode != 0:
        raise PacketError('MIGRATION_REPLAY_FAILED ' + (child.stderr or child.stdout).strip()[:400])


def target_schema(commit):
    check_migration_replay(commit)
    return len(target_migration_ids(commit))


def startup_ready_budget(instance):
    seconds = instance.get('startupReadyBudgetSeconds')
    if type(seconds) is not int or seconds <= 0:
        refuse('PACKET_STARTUP_BUDGET_INVALID', str(seconds))
    return seconds * 1000


ROW_PRESERVING_REBUILDS = {'0083_model_invocation_owner_lost.sql': ('f268bbd8b8999496d5e2eaa50ad8c62e7e671934511a1439d8da700d94aa8acc', ('model_budget_allocations', 'model_invocation_identities')), '20261214040056_memory_batch_budget.sql': ('aaea72e0114ab6816250fd995a7a53c69e25dbae389474db60acc1e79bd3d581', ('model_budget_accounts',)), '20261217114721_round_title_budget.sql': ('3ee89ffa38fe3b035e0b1794c39a19c7c9f1e3576203d727beec4b61ca44f011', ('model_budget_accounts',))}


ADDED_COLUMN_BACKFILLS = {'20261115045512_thread_origin.sql': ('817407da2a5be720c26f6a8689af2508cd85d051a9567525dfe1d80b40fcf060', {'threads': 'origin'}), '20261218071421_run_handover_pause.sql': ('e7381d4445e7db0a6bf457730652ee8d3daa3703561d52ac3a42c8063833a1d1', {'run_coordination_checkpoints': 'handover_pause_json'}), '20261210004401_run_answer_visible.sql': ('b09551ab05af1620912d894c39e1d4760d19716e7cc92ccdb87f4a3cfe51019d', {'runs': 'answer_visible'})}


def added_column_backfills(file_name, sql, touched):
    digest, columns = ADDED_COLUMN_BACKFILLS.get(file_name, (None, {}))
    if hashlib.sha256(sql.strip().encode()).hexdigest() != digest:
        return []
    named = TIMESTAMP_MIGRATION.fullmatch(file_name)
    if not named:
        refuse('PACKET_ADDED_COLUMN_BACKFILL_NAME_INVALID', file_name)
    ignored = history_ignored_columns().get(named.group(2), {})
    return [table for table in touched if table in columns and columns[table] in ignored.get(table, ())]


def history_ignored_columns():
    source = (TEMPLATE / 'maintenance' / 'maintenance-common.mjs').read_text()
    match = re.search(r'^export const addedColumnBackfills = Object\.freeze\(\{(.*)\}\);$', source, re.M)
    if not match:
        refuse('PACKET_HISTORY_IGNORED_COLUMNS_NOT_FOUND')
    return {name: {table: tuple(re.findall(r'"([a-z_]+)"', names)) for table, names in re.findall(r'([a-z_]+): Object\.freeze\(\[(.*?)\]\)', body)} for name, body in re.findall(r'([a-z_]+): Object\.freeze\(\{(.*?)\}\)', match.group(1))}


def rebuilds_keeping_rows(file_name, sql, touched):
    digest, allowed = ROW_PRESERVING_REBUILDS.get(file_name, (None, ()))
    if hashlib.sha256(sql.strip().encode()).hexdigest() != digest:
        return []
    kept = []
    for table in touched:
        saved = 'saved_' + table
        steps = (
            r'CREATE\s+TEMP\s+TABLE\s+' + saved + r'\s+AS\s+SELECT\s+\*\s+FROM\s+' + table + r'\s*;',
            r'INSERT\s+INTO\s+' + table + r'\s+SELECT\s+\*\s+FROM\s+' + saved + r'\s*;',
            r'DROP\s+TABLE\s+' + saved + r'\s*;',
        )
        other = re.sub('|'.join(steps), '', sql, flags=re.I)
        written_elsewhere = re.search(r'\b(?:ALTER\s+TABLE|UPDATE|DELETE\s+FROM|INSERT(?:\s+OR\s+[A-Z]+)?\s+INTO|REPLACE\s+INTO)\s+"?' + table + r'\b', other, re.I)
        if table in allowed and all(re.search(step, sql, re.I) for step in steps) and not written_elsewhere:
            kept.append(table)
    return kept


def preserved_tables():
    source = (TEMPLATE / 's0-db' / 'read-s0-db.mjs').read_text()
    match = re.search(r'historyTables = Object\.freeze\(\[(.*?)\]\)', source, re.S)
    if not match:
        refuse('PACKET_HISTORY_TABLES_NOT_FOUND')
    return tuple(re.findall(r'"([a-z_]+)"', match.group(1))) + MIGRATION_COMPARED_TABLES


def migration_ledger(commit, current, target, applied_ids=None):
    if target == current and applied_ids is None:
        return []
    engine = git('show', commit + ':' + MIGRATION_ENGINE)
    entries = {int(sequence): {'sequence': int(sequence), 'name': name, 'phase': phase, 'file': filename} for sequence, name, phase, filename in re.findall(r'sequence: ([0-9]+),\s*name: "([a-z0-9_]+)",\s*changeSet: "[^"]*",\s*phase: "([a-z]+)" as const,\s*file: "([0-9]{4}_[a-z0-9_]+\.sql)"', engine)}
    _, timestamped = migration_files(commit)
    by_id = {entry[0]: entry for entry in timestamped}
    target_ids = target_migration_ids(commit)
    if applied_ids is None:
        target_ids = target_ids[:target]
    applied = list(applied_ids) if applied_ids is not None else target_ids[:current]
    if len(applied) != current or not set(applied) <= set(target_ids):
        refuse('PACKET_PRODUCTION_HAS_MIGRATIONS_NOT_IN_COMMIT', sorted(set(applied) - set(target_ids)))
    pending = [identifier for identifier in target_ids if identifier not in set(applied)]
    if len(pending) != target - current:
        refuse('PACKET_MIGRATION_COUNT_MISMATCH', str(len(pending)) + '/' + str(target - current))
    ledger = []
    tables = preserved_tables()
    for offset, identifier in enumerate(pending):
        sequence = current + offset + 1
        if identifier in by_id:
            file_name = by_id[identifier][2]
            entry = {'sequence': sequence, 'name': by_id[identifier][1], 'phase': 'expand', 'file': file_name}
        else:
            entry = entries.get(int(identifier))
            if entry is None or entry['file'] != '%04d_%s.sql' % (int(identifier), entry['name']):
                refuse('PACKET_MIGRATION_NOT_IN_ENGINE', identifier)
            entry = dict(entry, sequence=sequence)
        sql = git('show', commit + ':' + MIGRATIONS + '/' + entry['file'])
        touched = sorted(table for table in tables if re.search(r'\b(?:ALTER\s+TABLE|DROP\s+TABLE|UPDATE|DELETE\s+FROM|INSERT(?:\s+OR\s+[A-Z]+)?\s+INTO|REPLACE\s+INTO)\s+"?' + table + r'\b', sql, re.I))
        kept = rebuilds_keeping_rows(entry['file'], sql, touched) + added_column_backfills(entry['file'], sql, touched)
        touched = [table for table in touched if table not in kept]
        if touched:
            refuse('PACKET_MIGRATION_TOUCHES_PRESERVED_TABLES', entry['file'] + ' ' + ','.join(touched))
        ledger.append({key: entry[key] for key in ('sequence', 'name', 'phase')})
    return ledger


def discovery_script():
    return '\n'.join([
        'import hashlib, json, os, pathlib, platform, pwd, socket, subprocess, sys',
        'unit_name, unit_path, config_path, model_ref, prefix_new, operations_new, source_cache, account, node_path = sys.argv[1:10]',
        'service = pwd.getpwnam(account)',
        'unit = pathlib.Path(unit_path).read_bytes()',
        'config_bytes = pathlib.Path(config_path).read_bytes()',
        'config = json.loads(config_bytes)',
        "models = [entry for entry in config.get('modelDescriptors', []) if isinstance(entry, dict) and entry.get('ref') == model_ref]",
        "fetch = config.get('runPolicy', {}).get('publicFetch', {})",
        'print(json.dumps({',
        "    'hostname': socket.gethostname(),",
        "    'machine': platform.machine(),",
        "    'serviceUid': service.pw_uid,",
        "    'serviceGid': service.pw_gid,",
        "    'nodeSha256': hashlib.sha256(pathlib.Path(node_path).read_bytes()).hexdigest(),",
        "    'active': subprocess.run(['/usr/bin/systemctl', 'is-active', unit_name], capture_output=True, text=True).stdout.strip(),",
        "    'execStart': [line for line in unit.decode().splitlines() if line.startswith('ExecStart=')],",
        "    'staticRoot': config.get('http', {}).get('staticRoot'),",
        "    'modelCount': len(models),",
        "    'model': {key: models[0].get(key) for key in ('contextWindow', 'maxTokens')} if len(models) == 1 else None,",
        "    'publicFetchMaximumBytes': fetch.get('maximumBytes') if isinstance(fetch, dict) else None,",
        "    'budgetsPresent': 'budgets' in config,",
        "    'configSha256': hashlib.sha256(config_bytes).hexdigest(),",
        "    'unitSha256': hashlib.sha256(unit).hexdigest(),",
        "    'newPathsExist': [path for path in (prefix_new, operations_new) if os.path.lexists(path)],",
        "    'sourceCacheCommits': subprocess.run(['/usr/bin/git', '-C', source_cache, 'for-each-ref', '--format=%(objectname)', 'refs/release'], capture_output=True, text=True).stdout.split() if os.path.isdir(source_cache) else [],",
        '}))',
    ]) + '\n'


def ssh_command(instance, remote):
    return [os.environ.get('HIMAWARI_PACKET_SSH', 'ssh'), *SSH_OPTIONS, 'root@' + instance['host']['address'], remote]


def run_remote(instance, remote, stdin_bytes, timeout=300):
    child = subprocess.run(ssh_command(instance, remote), input=stdin_bytes, capture_output=True, timeout=timeout, check=False)
    if child.returncode != 0:
        refuse('PACKET_SSH_FAILED', 'exit=' + str(child.returncode) + ' ' + child.stderr.decode(errors='replace').strip()[-400:])
    return child.stdout


def source_cache(instance):
    return str(Path(instance['fixedByTemplate']['releasesRoot']).parent / SOURCE_CACHE_NAME)


def discover(instance, label, date):
    fixed = instance['fixedByTemplate']
    compact = date.replace('-', '')
    arguments = [fixed['unit'], fixed['unitPath'], fixed['config'], instance['configTargets']['modelRef'], fixed['releasesRoot'] + '/' + date + '-' + (label or 'unknown'), fixed['operationsRoot'] + '/' + (label or 'unknown') + '-' + compact, source_cache(instance), fixed['serviceAccount'], fixed['nodePath']]
    remote = '/usr/bin/python3 -I - ' + ' '.join(shlex.quote(argument) for argument in arguments)
    return json.loads(run_remote(instance, remote, discovery_script().encode(), timeout=60))


def free_label(instance, date, label):
    while True:
        facts = discover(instance, label, date)
        if not facts.get('newPathsExist'):
            return interpret_discovery(facts, instance, label)
        print('PACKET_LABEL_TAKEN ' + label + ' ' + json.dumps(facts['newPathsExist']) + ': an earlier attempt left these paths, so this attempt takes the next label', file=sys.stderr)
        label = retry_label(label)


def interpret_discovery(facts, instance, label=None):
    fixed = instance['fixedByTemplate']
    hostname = facts.get('hostname')
    if not isinstance(hostname, str) or re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]*', hostname) is None:
        refuse('PACKET_HOSTNAME_NOT_READABLE', hostname)
    expected_hostname = instance['host'].get('expectedHostname')
    if expected_hostname is not None and hostname != expected_hostname:
        refuse('PACKET_HOST_UNEXPECTED', hostname)
    machine = NODE_ARCHITECTURES.get(facts.get('machine'))
    if machine is None:
        refuse('PACKET_ARCHITECTURE_UNSUPPORTED', facts.get('machine'))
    for key in ('serviceUid', 'serviceGid'):
        if type(facts.get(key)) is not int or facts[key] <= 0:
            refuse('PACKET_SERVICE_ACCOUNT_NOT_READABLE', key + '=' + str(facts.get(key)))
    if not isinstance(facts.get('nodeSha256'), str) or re.fullmatch(r'[0-9a-f]{64}', facts['nodeSha256']) is None:
        refuse('PACKET_NODE_DIGEST_NOT_READABLE', facts.get('nodeSha256'))
    if facts.get('active') != 'active':
        refuse('PACKET_SERVICE_NOT_ACTIVE', facts.get('active'))
    pattern = r'ExecStart=\S+ --no-global-search-paths (?P<operations>' + re.escape(fixed['operationsRoot']) + r'/(?:(?P<label>[a-z][a-z0-9]*)-[0-9]{8}|(?P<first>first-install)))/pair-supervisor\.mjs --prefix (?P<prefix>' + re.escape(fixed['releasesRoot']) + r'/[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9]+) --config ' + re.escape(fixed['config']) + r' '
    starts = [re.match(pattern, line) for line in facts.get('execStart', [])]
    if len(starts) != 1 or starts[0] is None:
        refuse('PACKET_RUNNING_UNIT_NOT_RECOGNIZED', facts.get('execStart'))
    operations, running_label, prefix = starts[0].group('operations'), starts[0].group('label') or FIRST_INSTALL_LABEL, starts[0].group('prefix')
    if facts.get('staticRoot') not in (None, prefix + '/share/control-center'):
        refuse('PACKET_STATIC_ROOT_NOT_RUNNING_RELEASE', facts.get('staticRoot'))
    if facts.get('budgetsPresent') is not False:
        refuse('PACKET_CONFIG_BUDGETS_PRESENT')
    model = facts.get('model') or {}
    if facts.get('modelCount') != 1 or not all(type(model.get(key)) is int and model[key] > 0 for key in ('contextWindow', 'maxTokens')):
        refuse('PACKET_CONFIG_MODEL_LIMITS_NOT_READABLE', instance['configTargets']['modelRef'])
    fetch_bytes = facts.get('publicFetchMaximumBytes')
    if type(fetch_bytes) is not int or fetch_bytes <= 0:
        refuse('PACKET_CONFIG_PUBLIC_FETCH_NOT_READABLE', fetch_bytes)
    chosen = label
    if chosen is not None and (not LABEL_SHAPE.fullmatch(chosen) or chosen == running_label):
        refuse('PACKET_LABEL_INVALID', chosen)
    if facts.get('newPathsExist'):
        refuse('PACKET_TARGET_PATHS_EXIST', facts['newPathsExist'])
    return {
        'HOSTNAME': hostname,
        'SERVICE_UID': facts['serviceUid'],
        'SERVICE_GID': facts['serviceGid'],
        'NODE_SHA256': facts['nodeSha256'],
        'NODE_ARCH': machine,
        'LABEL': chosen,
        'OLD_LABEL': running_label,
        'OLD_PREFIX': prefix,
        'OLD_OPERATIONS': operations,
        'ORIGINAL_CONTEXT_WINDOW': model['contextWindow'],
        'ORIGINAL_MAX_TOKENS': model['maxTokens'],
        'ORIGINAL_PUBLIC_FETCH_BYTES': fetch_bytes,
        'DISCOVERED_CONFIG_SHA256': facts.get('configSha256'),
        'DISCOVERED_UNIT_SHA256': facts.get('unitSha256'),
        'SOURCE_CACHE_COMMITS': sorted(commit for commit in facts.get('sourceCacheCommits', []) if re.fullmatch(r'[0-9a-f]{40}', commit)),
    }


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


DEPLOY_FAILURE_CHOICES = ('rollback', 'keep')


def deploy_failure_choice(instance):
    choice = instance.get('onDeployFailure', 'rollback')
    if choice not in DEPLOY_FAILURE_CHOICES:
        refuse('PACKET_ON_DEPLOY_FAILURE_INVALID', choice)
    return choice


def material_cache(instance):
    setting = instance.get('materialCache')
    if setting is None:
        return json.dumps(None)
    if not isinstance(setting, dict) or set(setting) != {'minBytes', 'maxBytes'} or any(type(setting[key]) is not int or setting[key] <= 0 for key in setting) or setting['minBytes'] > setting['maxBytes']:
        refuse('PACKET_MATERIAL_CACHE_INVALID', json.dumps(setting, ensure_ascii=False))
    return json.dumps(setting, sort_keys=True, separators=(',', ':'))


def base_parameters(instance, commit, release_commit, date, discovered):
    targets = instance['configTargets']
    label = discovered['LABEL']
    if 'historyComparison' in instance:
        refuse('PACKET_HISTORY_COMPARISON_SWITCH_REMOVED', 'the instance file must not carry historyComparison: history is compared while the service is stopped and cannot be switched off')
    return {
        **discovered,
        'ON_DEPLOY_FAILURE': deploy_failure_choice(instance),
        'MATERIAL_CACHE_JSON': material_cache(instance),
        'LABEL_TITLE': label.capitalize(),
        'LABEL_UPPER': label.upper(),
        'DATE': date,
        'DATE_COMPACT': date.replace('-', ''),
        'ADDRESS': instance['host']['address'],
        'COMMIT': commit,
        'RELEASE_COMMIT': release_commit,
        'COMMIT8': commit[:8],
        'COMMIT7': commit[:7],
        'BUNDLE_NAME': 'source-' + commit[:7] + '.bundle',
        'TARGET_SCHEMA': target_schema(commit),
        'MODEL_REF': targets['modelRef'],
        'TARGET_CONTEXT_WINDOW': targets['contextWindow'],
        'TARGET_MAX_TOKENS': targets['maxTokens'],
        'TARGET_PUBLIC_FETCH_BYTES': targets['publicFetchMaximumBytes'],
        'TARGET_EMBEDDING_JSON': embedding_target(targets.get('embedding')),
        'TARGET_SPEECH_JSON': speech_target(targets.get('speech')),
        'TARGET_VOICE_CALL_JSON': voice_call_target(targets.get('voiceCall')),
        'TARGET_PICTURE_MAKER_JSON': json.dumps(picture_maker_target(targets.get('pictureMaker'), targets.get('judgments'))[0], sort_keys=True, separators=(',', ':'), ensure_ascii=False),
        'TARGET_RUN_POLICY_JSON': run_policy_target(targets.get('computers'), targets.get('appConnections'), targets.get('applePush'), targets.get('operator'), targets.get('mailbox'), targets.get('judgments'), targets.get('projectsGithub'), targets.get('runEndings'), targets.get('projectPace'), targets.get('phone')),
        'TARGET_SECRET_REFERENCES_JSON': secret_references_target(targets.get('appConnections'), targets.get('applePush'), targets.get('projectsGithub'), targets.get('phone'), targets.get('pictureMaker'), targets.get('judgments')),
        'TARGET_HTTP_SOCKET_JSON': json.dumps((instance.get('door') or {}).get('socket')),
        'TARGET_RUNTIME_DIRECTORY_JSON': json.dumps('/var/lib/himawari/state/runtime/' + label + '-' + date.replace('-', '') if (instance.get('door') or {}).get('socket') else None),
        'STARTUP_READY_BUDGET_MS': startup_ready_budget(instance),
    }


def schema_parameters(parameters, s0):
    schema = s0.get('schema', {})
    current, writer = schema.get('current'), schema.get('minimumWriter')
    if type(current) is not int or current <= 1 or type(writer) is not int or not 0 < writer <= current:
        refuse('PACKET_S0_SCHEMA_INVALID', schema)
    target = parameters['TARGET_SCHEMA']
    if target < current:
        refuse('PACKET_COMMIT_OLDER_THAN_PRODUCTION_SCHEMA', 'production=' + str(current) + ' commit=' + str(target))
    applied_ids = s0.get('migrationIds')
    if applied_ids is not None:
        digests = s0.get('migrationDigests')
        if not isinstance(digests, list) or len(digests) != len(applied_ids) or not all(isinstance(item, str) and item for item in digests):
            refuse('PACKET_S0_MIGRATION_DIGESTS_INVALID', 'ids=' + str(len(applied_ids)))
        names = s0.get('migrationNames')
        if not isinstance(names, list) or len(names) != len(applied_ids) or not all(isinstance(item, str) and item and ':' not in item for item in names):
            refuse('PACKET_S0_MIGRATION_NAMES_INVALID', 'ids=' + str(len(applied_ids)))
        pairs = [identifier + ':' + digest + ':' + name for identifier, digest, name in zip(applied_ids, digests, names)]
        check_migration_replay(parameters['COMMIT'], pairs)
    ledger = migration_ledger(parameters['COMMIT'], current, target, applied_ids) if target != current or applied_ids is not None else []
    return {'CURRENT_SCHEMA': current, 'PREVIOUS_SCHEMA': current - 1, 'MIGRATION_LEDGER': json.dumps(ledger, separators=(',', ':'))}


def substitute(text, parameters, where):
    def value(match):
        key = match.group(0)[6:-2]
        if key not in parameters:
            refuse('PACKET_PARAMETER_MISSING', key + ' in ' + where)
        return str(parameters[key])
    return PLACEHOLDER.sub(value, text)


def template_files(only=None):
    files = sorted(path for path in TEMPLATE.rglob('*') if path.is_file())
    if only is not None:
        files = [path for path in files if path.relative_to(TEMPLATE).as_posix() in only]
    return files


def render(target, parameters, only=None):
    parameters = {**parameters, 'RETIRED_CONFIGURATION_JSON': json.dumps(RETIRED_CONFIGURATION, separators=(',', ':'))}
    written = []
    for source in template_files(only):
        relative = substitute(source.relative_to(TEMPLATE).as_posix(), parameters, 'file names')
        text = substitute(source.read_text(), parameters, relative)
        if '__PKT_' in text or '__PKT_' in relative:
            refuse('PACKET_PLACEHOLDER_LEFT', relative)
        destination = target / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(text)
        destination.chmod(source.stat().st_mode & 0o777)
        written.append(relative)
    return written


def python_archive_name(version):
    return 'python-' + version + '.tar.gz'


def describe_materials(materials, commit, python_sha256, python_version):
    artifacts = sorted(materials.glob('linux-*-abi[0-9]*-' + commit + '-*-1.tar.gz'))
    if len(artifacts) != 1:
        refuse('PACKET_ARTIFACT_COUNT', len(artifacts))
    python_archive = python_archive_name(python_version)
    for name in MATERIAL_FILES + (python_archive, 'source-' + commit[:7] + '.bundle'):
        if not (materials / name).is_file():
            refuse('PACKET_MATERIAL_MISSING', name)
    if file_sha(materials / python_archive) != python_sha256:
        refuse('PACKET_PYTHON_MATERIAL_CHANGED')
    if json.loads((materials / 'context.json').read_text()).get('testedSha') != commit:
        refuse('PACKET_CONTEXT_OTHER_COMMIT')
    proof = json.loads((materials / 'source-build-inputs.json').read_text())
    if not (proof.get('passed') is True and proof.get('sourceHead') == commit and proof['sourceTreeDigestBefore'] == proof['sourceTreeDigestAfter'] and proof.get('sourceWritesPerformed') is False and proof.get('permissionChangesPerformed') is False):
        refuse('PACKET_SOURCE_PROOF_INVALID')
    bundle = materials / ('source-' + commit[:7] + '.bundle')
    heads = subprocess.run(['git', 'bundle', 'list-heads', str(bundle)], capture_output=True, text=True, check=False).stdout.strip()
    if heads != commit + ' HEAD':
        refuse('PACKET_BUNDLE_HEADS_UNEXPECTED', heads)
    artifact = artifacts[0]
    return {
        'PYTHON_BYTES': (materials / python_archive).stat().st_size,
        'ARTIFACT_NAME': artifact.name,
        'ARTIFACT_SHA256': file_sha(artifact),
        'ARTIFACT_BYTES': artifact.stat().st_size,
        'CONTEXT_SHA256': file_sha(materials / 'context.json'),
        'CONTEXT_BYTES': (materials / 'context.json').stat().st_size,
        'BUNDLE_SHA256': file_sha(bundle),
        'BUNDLE_BYTES': bundle.stat().st_size,
        'SOURCE_TREE_SHA256': proof['sourceTreeDigestBefore'],
        'NODE_MODULES_TAR_SHA256': file_sha(materials / 'node-modules.tar.gz'),
        'NODE_MODULES_TAR_BYTES': (materials / 'node-modules.tar.gz').stat().st_size,
        'NODE_MODULES_JSON_SHA256': file_sha(materials / 'node-modules.json'),
        'NODE_MODULES_JSON_BYTES': (materials / 'node-modules.json').stat().st_size,
        'NPM_LS_SHA256': file_sha(materials / 'npm-ls.json'),
        'NPM_LS_BYTES': (materials / 'npm-ls.json').stat().st_size,
        'SOURCE_INPUT_RECORD_COUNT': len(proof['records']),
    }


def candidate_values(packet, commit, materials):
    proof_path = materials / 'source-build-inputs.json'
    proof = json.loads(proof_path.read_text())
    archive = next(materials.glob('linux-*-abi[0-9]*-' + commit + '-*-1.tar.gz'))
    context = materials / 'context.json'
    bundle = materials / ('source-' + commit[:7] + '.bundle')
    not_run = 'not-run: Layer 3 and Layer 4 reruns at ' + commit[:8] + ' ' + FAST_MODE_NOTE + '; only the one build that made the release package was run'
    no_rehearsal = 'not-run: no installer rehearsal (fast delivery mode, ' + EXECUTION_NOTE + ')'
    values = {
        'candidate.testedCommit': commit,
        'candidate.archivePath': str(packet / 'materials' / archive.name),
        'candidate.archiveBytes': archive.stat().st_size,
        'candidate.archiveSha256': file_sha(archive),
        'candidate.contextPath': str(packet / 'materials' / 'context.json'),
        'candidate.contextBytes': context.stat().st_size,
        'candidate.contextSha256': file_sha(context),
        'candidate.sourceTreeDigest': proof['sourceTreeDigestBefore'],
        'candidate.materialReadback': 'release package built once on GitHub at ' + commit[:8] + ' (generated by scripts/delivery-mode/make-packet.py, build check passed); no installer rehearsal (fast delivery mode, ' + EXECUTION_NOTE + ')',
        'candidate.evidenceIds': ['G177', 'G180'],
        'candidate.artifactRuntimeAndUiContentSha256': no_rehearsal,
        'candidate.installationRehearsalEvidence': no_rehearsal,
        'candidate.installedPrefixDigestHermesOnly': no_rehearsal,
        'candidate.sourceBundlePath': 'materials/' + bundle.name,
        'candidate.sourceBundleBytes': bundle.stat().st_size,
        'candidate.sourceBundleSha256': file_sha(bundle),
        'candidate.sourceModeProofBytes': proof_path.stat().st_size,
        'candidate.sourceModeProofSha256': file_sha(proof_path),
        'candidate.sourceModeProofRecordCount': len(proof['records']),
        'candidate.sourceModeCounts': dict(sorted(Counter(format(entry['mode'], '04o') for entry in proof['records']).items())),
        'candidate.sourceModeProofDigestBeforeAndAfter': proof['sourceTreeDigestBefore'],
        'user.qualificationRule': EXECUTION_NOTE,
        'user.executionMethod': EXECUTION_NOTE,
    }
    for key in ('layer3Status', 'layer3Fingerprint', 'layer3Counts', 'layer3Projects', 'hermesLayer3Report', 'hermesLayer3ReportBytes', 'hermesLayer3ReportSha256', 'hermesLayer3TestsReport', 'hermesLayer3TestsReportBytes', 'hermesLayer3TestsReportSha256', 'hermesLayer4Report', 'hermesLayer4ReportBytes', 'hermesLayer4ReportSha256', 'layer4Scope', 'layer4FinalCandidateEvidence', 'layer4FinalCandidateEvidenceBytes', 'layer4FinalCandidateEvidenceSha256', 'layer4CandidateRelation'):
        values['candidate.' + key] = not_run
    return values


def fill_draft(packet, values):
    draft_path = packet / 'inputs/bindings.draft.json'
    used = set()

    def fill(value):
        if isinstance(value, dict):
            return {key: fill(item) for key, item in value.items()}
        if isinstance(value, list):
            return [fill(item) for item in value]
        if isinstance(value, str) and value.startswith(('PENDING:candidate.', 'PENDING:user.')):
            key = value.removeprefix('PENDING:')
            if key not in values:
                refuse('PACKET_DRAFT_VALUE_UNKNOWN', key)
            used.add(key)
            return values[key]
        return value

    filled = fill(json.loads(draft_path.read_text()))
    if used != set(values):
        refuse('PACKET_DRAFT_VALUES_UNUSED', sorted(set(values) - used))
    if 'PENDING:' in json.dumps(filled):
        refuse('PACKET_DRAFT_STILL_PENDING')
    draft_path.write_text(json.dumps(filled, ensure_ascii=False, indent=2) + '\n')


def regenerate_hashes(packet):
    for name, root in OWNED_SUMS.items():
        lines = []
        for line in (packet / name).read_text().splitlines():
            member = line.split('  ', 1)[1]
            path = packet / root / member
            if not path.is_file():
                refuse('PACKET_OWNED_MEMBER_MISSING', name + ' ' + member)
            lines.append(file_sha(path) + '  ' + member)
        (packet / name).write_text('\n'.join(lines) + '\n')


def read_s0(instance, scripts, output, hostname):
    hostname = shlex.quote(hostname)
    fixed = instance['fixedByTemplate']
    commands = {
        's0-db-readback': ('s0-db/read-s0-db.mjs', 'test "$(hostname)" = ' + hostname + ' && umask 022 && /usr/sbin/runuser -u ' + shlex.quote(fixed['serviceAccount']) + ' -- env -i HOME=' + shlex.quote(fixed['stateRoot']) + ' PATH=/opt/himawari/node/bin:/usr/bin:/bin LANG=C.UTF-8 /opt/himawari/node/bin/node --no-global-search-paths --input-type=module -'),
        'npm-observed': ('acceptance/helpers/observe-production-npm.py', 'test "$(hostname)" = ' + hostname + ' && /usr/bin/python3 -I - --approved-' + npm_observer_label(scripts) + '-production-npm-readonly-observation'),
    }
    output.mkdir(parents=True, exist_ok=True)

    def one(name):
        script, remote = commands[name]
        data = run_remote(instance, remote, (scripts / script).read_bytes())
        try:
            json.loads(data)
        except ValueError:
            refuse('PACKET_S0_OUTPUT_INVALID', name)
        target = output / (name + '.json')
        if target.exists():
            refuse('PACKET_S0_TARGET_EXISTS', name)
        target.write_bytes(data)
        return name

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(one, S0_OUTPUTS))
    return json.loads((output / 's0-db-readback.json').read_text())


def npm_observer_label(scripts):
    match = re.search('--approved-(' + LABEL_SHAPE.pattern + ')-production-npm-readonly-observation', (scripts / 'acceptance/helpers/observe-production-npm.py').read_text())
    if match is None:
        refuse('PACKET_NPM_OBSERVER_FLAG_NOT_FOUND')
    return match.group(1)


def load_check_account(hostname, address):
    return {**json.loads(CHECK_ACCOUNT.read_text()), 'hostname': hostname, 'address': address}


def python_material_version(commit):
    version = json.loads(git('show', commit + ':' + TOOLCHAIN_LOCK))['python'].get('version')
    if re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', str(version)) is None:
        refuse('PACKET_PYTHON_VERSION_UNSUPPORTED', str(version))
    return version


def python_material_sha(commit, arch):
    lock = json.loads(git('show', commit + ':' + TOOLCHAIN_LOCK))
    python = lock['python']
    artifact = python['artifacts'].get('linux-' + arch)
    if not isinstance(artifact, dict) or re.fullmatch(r'[0-9a-f]{64}', str(artifact.get('sha256'))) is None:
        refuse('PACKET_PYTHON_MATERIAL_NOT_LOCKED', arch)
    return artifact['sha256']


def check_parameters(commit, discovered):
    return {
        'PYTHON_SHA256': python_material_sha(commit, discovered['NODE_ARCH']),
        'PYTHON_VERSION': python_material_version(commit),
        'PYTHON_ARCHIVE_NAME': python_archive_name(python_material_version(commit)),
        'BUILDER_HOSTNAME': discovered['HOSTNAME'],
        'REHEARSAL_HOSTNAME': '',
    }


class CheckAccount:
    def __init__(self, run, settings):
        self.settings = settings
        self.poll_seconds = float(os.environ.get('HIMAWARI_PACKET_POLL_SECONDS', '2'))
        self.run_id = run
        self.work = self.settings['workRoot'] + '/' + run
        self.scripts = self.settings['scriptRoot'] + '/' + run

    def ssh_argv(self, command):
        return [os.environ.get('HIMAWARI_PACKET_SSH', 'ssh'), *SSH_OPTIONS, self.settings['sshUser'] + '@' + self.settings['address'], command]

    def upload_argv(self, local, remote):
        return [os.environ.get('HIMAWARI_PACKET_SCP', 'scp'), '-q', *SSH_OPTIONS, str(local), self.settings['sshUser'] + '@' + self.settings['address'] + ':' + remote]

    def ssh(self, command, stdout=None):
        child = subprocess.run(self.ssh_argv(command), stdout=stdout or subprocess.PIPE, stderr=subprocess.PIPE, timeout=320, check=False)
        if child.returncode != 0:
            refuse('PACKET_CHECK_ACCOUNT_COMMAND_FAILED', 'exit=' + str(child.returncode) + ' ' + command[:120] + ' ' + child.stderr.decode(errors='replace').strip()[-400:])
        return b'' if stdout else child.stdout

    def upload(self, local, remote, code='PACKET_CHECK_ACCOUNT_UPLOAD_FAILED'):
        child = subprocess.run(self.upload_argv(local, remote), capture_output=True, timeout=320, check=False)
        if child.returncode != 0:
            refuse(code, str(local) + ' -> ' + remote + ' ' + child.stderr.decode(errors='replace').strip()[-400:])

    def probe_uploads(self):
        probe = Path(tempfile.mkdtemp(prefix='packet-probe-')) / 'upload-probe'
        probe.write_text(self.run_id + '\n')
        self.ssh('mkdir -p ' + shlex.quote(self.scripts) + ' ' + shlex.quote(self.work + '-inputs'))
        targets = [self.work + '-inputs/upload-probe', self.scripts + '/upload-probe']
        try:
            for target in targets:
                self.upload(probe, target, 'PACKET_CHECK_ACCOUNT_UPLOAD_AREA_REFUSED')
        finally:
            shutil.rmtree(probe.parent)
        self.ssh('rm -f ' + ' '.join(shlex.quote(target) for target in targets))

    def install_scripts(self):
        self.upload(HERE / 'run-packet-checks.py', self.scripts + '/run-packet-checks.py')

    def upload_materials(self, materials):
        self.ssh('mkdir -p ' + shlex.quote(self.work + '/materials'))
        for path in sorted(materials.iterdir()):
            self.upload(path, self.work + '/materials/' + path.name)

    def start(self, name, command):
        log_root = self.work + '-inputs'
        exit_file = shlex.quote(log_root + '/' + name + '.exit')
        wrapped = '(' + command + '); echo $? > ' + exit_file + '.tmp && mv ' + exit_file + '.tmp ' + exit_file
        self.ssh('nohup bash -c ' + shlex.quote(wrapped) + ' > ' + shlex.quote(log_root + '/' + name + '.log') + ' 2>&1 < /dev/null & echo started')

    def wait(self, name):
        log_root = self.work + '-inputs'
        while True:
            state = self.ssh('cat ' + shlex.quote(log_root + '/' + name + '.exit') + ' 2>/dev/null || echo running').decode().strip()
            if state not in ('running', ''):
                break
            time.sleep(self.poll_seconds)
        if state != '0':
            tail = self.ssh('tail -n 60 ' + shlex.quote(log_root + '/' + name + '.log')).decode(errors='replace')
            refuse('PACKET_CHECK_ACCOUNT_STEP_FAILED', name + ' exit=' + state + '\n' + tail)

    def check_packet(self, packet, artifact, node):
        archive = Path(tempfile.mkdtemp(prefix='packet-upload-')) / 'packet.tgz'
        with tarfile.open(archive, 'w:gz') as stream:
            stream.add(packet, arcname='packet', filter=lambda member: None if member.name.startswith('packet/materials/') else member)
        remote = self.work + '-inputs/packet.tgz'
        self.upload(archive, remote)
        shutil.rmtree(archive.parent)
        checks = self.work + '-checks'
        self.start('checks', ' && '.join([
            'rm -rf ' + shlex.quote(checks), 'mkdir -p ' + shlex.quote(checks),
            'tar -xzf ' + shlex.quote(remote) + ' -C ' + shlex.quote(checks),
            'rmdir ' + shlex.quote(checks + '/packet/materials'),
            'ln -s ' + shlex.quote(self.work + '/materials') + ' ' + shlex.quote(checks + '/packet/materials'),
            'tar -xzf ' + shlex.quote(self.work + '/materials/' + artifact) + ' -C ' + shlex.quote(checks) + ' --no-same-owner runtime',
            '/usr/bin/python3 -I ' + shlex.quote(self.scripts + '/run-packet-checks.py') + ' ' + shlex.quote(checks + '/packet') + ' --node ' + shlex.quote(node) + ' --source ' + shlex.quote(checks + '/runtime') + ' --logs ' + shlex.quote(checks + '/logs') + ' --record ' + shlex.quote(checks + '/record.json'),
        ]))

    def cleanup(self):
        child = subprocess.run(self.ssh_argv(check_cleanup_command(self.work)), capture_output=True, timeout=320, check=False)
        print(('PACKET_CHECK_ACCOUNT_CLEANED ' if child.returncode == 0 else 'PACKET_CHECK_ACCOUNT_CLEANUP_FAILED ') + self.work, flush=True)
        try:
            swept = subprocess.run(self.ssh_argv(check_sweep_command(self.settings)), capture_output=True, text=True, timeout=CHECK_SWEEP_SECONDS + 60, check=False)
            print('PACKET_CHECK_ACCOUNT_SWEPT ' + (swept.stdout.strip() if swept.returncode == 0 else 'failed ' + swept.stderr.strip()[-300:]), flush=True)
        except subprocess.TimeoutExpired:
            print('PACKET_CHECK_ACCOUNT_SWEPT failed: no answer in time; the next packet sweeps the rest', flush=True)

    def fetch_checks(self, packet, commit):
        record = json.loads(self.ssh('cat ' + shlex.quote(self.work + '-checks/record.json')))
        if record.get('passed') is not True:
            refuse('PACKET_CHECKS_FAILED', record)
        for check in record['checks']:
            print('PACKET_CHECK ' + check['name'] + ' passed', flush=True)
        record.update(commit=commit, host=self.settings['hostname'], checkedAt=datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'))
        (packet / CHECKS_RECORD).write_text(json.dumps(record, indent=2) + '\n')

CHECK_SWEEP = '''
import json, os, re, shutil, sys, time
roots, keep, seconds = json.loads(sys.argv[1]), int(sys.argv[2]), float(sys.argv[3])
run = re.compile(r"[a-z][a-z0-9]*-[0-9a-f]{8}-([0-9]{8}t[0-9]{6})")
found = {}
for root in roots:
    for name in os.listdir(root) if os.path.isdir(root) else []:
        match = run.search(name)
        if match:
            found.setdefault((match[1], match[0]), []).append(os.path.join(root, name))
old = sorted(found)[:-keep]
deadline = time.monotonic() + seconds
swept = 0
for key in old:
    if time.monotonic() > deadline:
        break
    for path in found[key]:
        shutil.rmtree(path) if os.path.isdir(path) and not os.path.islink(path) else os.unlink(path)
    swept += 1
print("runs=%d swept=%d left=%d" % (len(found), swept, len(found) - swept))
'''
CHECK_RUNS_KEPT = 5
CHECK_SWEEP_SECONDS = 60


def check_sweep_command(settings):
    roots = [settings[name] for name in ('workRoot', 'scriptRoot')]
    return ' '.join(['/usr/bin/nice -n 19 /usr/bin/ionice -c 3 /usr/bin/python3 -I -c', shlex.quote(CHECK_SWEEP), shlex.quote(json.dumps(roots)), str(CHECK_RUNS_KEPT), str(CHECK_SWEEP_SECONDS)])


def check_cleanup_command(work):
    targets = [work + '/materials', work + '-checks/packet', work + '-checks/runtime', work + '-inputs/packet.tgz']
    return 'rm -rf ' + ' '.join(shlex.quote(target) for target in targets)


def step(name, started):
    print('PACKET_STEP ' + name + ' ' + str(round(time.monotonic() - started, 1)) + 's', flush=True)


def bundle_prerequisites(bundle):
    prerequisites = []
    with open(bundle, 'rb') as stream:
        stream.readline()
        for line in stream:
            if line.strip() == b'':
                break
            if line.startswith(b'-'):
                prerequisites.append(line[1:41].decode())
    return prerequisites


def commit_is_ancestor(ancestor, descendant):
    return subprocess.run(['git', '-C', str(REPO), 'merge-base', '--is-ancestor', ancestor, descendant], capture_output=True, check=False).returncode == 0


def choose_source_base(commit, cache_commits):
    best = None
    for cached in cache_commits:
        found = subprocess.run(['git', '-C', str(REPO), 'merge-base', cached, commit], capture_output=True, text=True, check=False).stdout.strip()
        if not found:
            continue
        shared = commit + '^' if found == commit else found
        base = subprocess.run(['git', '-C', str(REPO), 'rev-parse', '--verify', '--quiet', shared + '^{commit}'], capture_output=True, text=True, check=False).stdout.strip()
        if not base:
            continue
        distance = int(git('rev-list', '--count', commit, '^' + base))
        if best is None or (distance, base) < best:
            best = (distance, base)
    return best[1] if best else None


def create_bundle(commit, target, base=None):
    clone = Path(tempfile.mkdtemp(prefix='packet-bundle-'))
    try:
        subprocess.run(['git', 'clone', '-q', '--shared', '--no-checkout', str(REPO), str(clone / 'repo')], check=True)
        subprocess.run(['git', '-C', str(clone / 'repo'), 'update-ref', '--no-deref', 'HEAD', commit], check=True)
        subprocess.run(['git', '-C', str(clone / 'repo'), 'bundle', 'create', '-q', str(target), 'HEAD', *(['^' + base] if base else [])], check=True)
    finally:
        shutil.rmtree(clone, ignore_errors=True)
    heads = subprocess.run(['git', 'bundle', 'list-heads', str(target)], capture_output=True, text=True, check=True).stdout.strip()
    if heads != commit + ' HEAD':
        refuse('PACKET_BUNDLE_HEADS_UNEXPECTED', heads)
    prerequisites = bundle_prerequisites(target)
    if base is None and prerequisites:
        refuse('PACKET_BUNDLE_UNEXPECTED_PREREQUISITES', prerequisites)
    if base is not None and (not prerequisites or any(not (item == base or commit_is_ancestor(item, base)) for item in prerequisites)):
        refuse('PACKET_BUNDLE_PREREQUISITES_UNEXPECTED', ','.join(prerequisites))


def make_source_bundle(commit, parameters, materials):
    base = choose_source_base(commit, parameters.get('SOURCE_CACHE_COMMITS', []))
    parameters['SOURCE_BASE_COMMIT'] = base or ''
    create_bundle(commit, materials / parameters['BUNDLE_NAME'], base)


def packet_directory(root, date, label):
    for attempt in range(1, 100):
        candidate = root / (date + '-' + label + '-change-packet-' + format(attempt, '02d'))
        if not candidate.exists():
            return candidate
    refuse('PACKET_DIRECTORY_EXHAUSTED')


def tree_of(commit):
    return git('rev-parse', '--verify', commit + '^{tree}')


def adopt_package(package, release_commit):
    manifest = json.loads((package / PACKAGE_MANIFEST).read_text())
    commit = manifest['commit']
    reference = PACKAGE_REFS + commit
    git('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', str(package / PACKAGE_BUNDLE), '+HEAD:' + reference)
    if git('rev-parse', '--verify', reference + '^{commit}') != commit:
        refuse('PACKET_PACKAGE_COMMIT_DIFFERENT', commit)
    trees = {'package': manifest['tree'], 'built': tree_of(commit), 'release': tree_of(release_commit)}
    if len(set(trees.values())) != 1:
        refuse('PACKET_PACKAGE_OTHER_CONTENT', json.dumps(trees))
    others = [name for name in git('for-each-ref', '--sort=-committerdate', '--format=%(refname)', PACKAGE_REFS).splitlines() if name != reference]
    for old in others[PACKAGE_REFS_KEPT - 1:]:
        git('update-ref', '-d', old)
    print('PACKET_PACKAGE_ADOPTED ' + json.dumps({'release': release_commit, 'built': commit, 'tree': manifest['tree']}), flush=True)
    return manifest


def take_materials(package, manifest, materials):
    for name in manifest['files']:
        if name not in (PACKAGE_BUNDLE, PACKAGE_COMPUTER_IMAGES):
            shutil.move(str(package / name), str(materials / name))


def assemble(packet, parameters, materials):
    render(packet, parameters)
    fill_draft(packet, candidate_values(packet, parameters['COMMIT'], materials))
    regenerate_hashes(packet)
    (packet / PARAMETERS).write_text(json.dumps(dict(sorted(parameters.items())), indent=2) + '\n')


def finalize(packet, *arguments):
    child = subprocess.run([sys.executable, '-I', str(packet / 'inputs/finalize-bindings.py'), *arguments], capture_output=True, text=True, check=False)
    if child.returncode != 0:
        refuse('PACKET_FINALIZE_FAILED', ' '.join(arguments) + ' ' + (child.stdout + child.stderr).strip()[-800:])


REHEARSAL_DRIVER = """import base64, hashlib, json, pwd, sys, types
payload = json.loads(base64.b64decode(sys.stdin.buffer.read()))
module = types.ModuleType('workspace_grant_binding')
exec(compile(payload['module'], 'workspace-grant-binding.py', 'exec'), module.__dict__)
account = pwd.getpwnam(payload['serviceAccount'])
try:
    checked, problems = module.check_production_authorization(payload['frozen'], payload['s0'], configuration_path=payload['configuration'], service_uid=account.pw_uid, service_gid=account.pw_gid)
except Exception as error:
    problems = [module.problem_code(error)]
with open(payload['unitPath'], 'rb') as source:
    if hashlib.sha256(source.read()).hexdigest() != payload['frozen']['service']['oldUnitSha256']:
        problems.append('ORIGINAL_UNIT_CHANGED_BEFORE_SWITCH')
print(json.dumps({'passed': not problems, 'problems': problems}))
"""

MAINTENANCE_REHEARSAL_DRIVER = """import { readFileSync } from 'node:fs';
const payload = JSON.parse(Buffer.from(readFileSync(0, 'utf8'), 'base64').toString());
const problems = [];
const original = JSON.parse(readFileSync(payload.configuration, 'utf8'));
const common = await import(payload.module);
const steps = [['staticRootConfiguration', () => common.staticRootConfiguration(original)]];
for (const [name, run] of steps) {
  try { run(); } catch (error) { problems.push(name + ':' + String(error.code === 'ERR_ASSERTION' ? error.message : error).split('\\n')[0]); }
}
console.log(JSON.stringify({ passed: problems.length === 0, problems }));
"""


def remote_json(instance, remote, payload, code):
    output = run_remote(instance, remote, base64.b64encode(json.dumps(payload).encode()))
    try:
        return json.loads(output)
    except ValueError:
        refuse(code, output.decode(errors='replace')[-400:])


def rehearse_production_data(packet, instance, parameters):
    fixed = instance['fixedByTemplate']
    frozen = json.loads((packet / 'inputs/bindings.json').read_text())
    host = 'test "$(hostname)" = ' + shlex.quote(parameters['HOSTNAME']) + ' && '
    authorization = remote_json(instance, host + '/usr/bin/python3 -I -c ' + shlex.quote(REHEARSAL_DRIVER), {
        'module': (packet / 'inputs/workspace-grant-binding.py').read_text(),
        'frozen': frozen,
        's0': json.loads((packet / 'inputs/s0-db-readback.json').read_text()),
        'serviceAccount': fixed['serviceAccount'],
        'configuration': fixed['config'],
        'unitPath': fixed['unitPath'],
    }, 'PACKET_PRODUCTION_REHEARSAL_OUTPUT_INVALID')
    maintenance = remote_json(instance, host + shlex.quote(fixed['nodePath']) + ' --no-global-search-paths --input-type=module -e ' + shlex.quote(MAINTENANCE_REHEARSAL_DRIVER), {
        'module': (packet / 'maintenance/maintenance-common.mjs').resolve().as_uri(),
        'configuration': fixed['config'],
    }, 'PACKET_PRODUCTION_REHEARSAL_OUTPUT_INVALID')
    problems = (authorization.get('problems') or []) + (maintenance.get('problems') or [])
    if problems or authorization.get('passed') is not True or maintenance.get('passed') is not True:
        refuse('PACKET_PRODUCTION_REHEARSAL_FAILED', ' '.join(problems or ['unknown']))
    return {'authorization': authorization, 'maintenance': maintenance}


def freeze(packet, instance):
    parameters = json.loads((packet / PARAMETERS).read_text())
    discovered = interpret_discovery(discover(instance, parameters['LABEL'], parameters['DATE']), instance, parameters['LABEL'])
    changed = sorted(key for key in DISCOVERED_KEYS if discovered[key] != parameters[key])
    if changed:
        refuse('PACKET_PRODUCTION_CHANGED_SINCE_PREPARE', changed)
    for relative in FREEZE_OUTPUTS:
        (packet / relative).unlink(missing_ok=True)
    for name in S0_OUTPUTS:
        (packet / 'inputs' / (name + '.json')).unlink(missing_ok=True)
    s0 = read_s0(instance, packet, packet / 'inputs', parameters['HOSTNAME'])
    if s0.get('schema', {}).get('current') != parameters['CURRENT_SCHEMA']:
        refuse('PACKET_PRODUCTION_SCHEMA_CHANGED_SINCE_PREPARE', s0.get('schema'))
    configuration = s0.get('service', {}).get('configurationSha256')
    if not isinstance(configuration, str) or re.fullmatch(r'[0-9a-f]{64}', configuration) is None:
        refuse('PACKET_S0_CONFIGURATION_DIGEST_INVALID')
    regenerate_hashes(packet)
    finalize(packet, '--candidate-from-s0')
    finalize(packet, '--freeze-reviewed-packet', 'round2/R2-L13/' + parameters['LABEL'] + '-' + parameters['DATE_COMPACT'] + '/reviewed')
    rehearse_production_data(packet, instance, parameters)
    child = subprocess.run([sys.executable, '-I', str(packet / 'inputs/check-packet-consistency.py'), str(packet)], capture_output=True, text=True, check=False)
    if child.returncode != 0:
        refuse('PACKET_FROZEN_CHECK_FAILED', 'check-packet-consistency.py ' + child.stdout.strip()[-800:])
    return configuration


def write_readme(packet, parameters):
    lines = [
        '# ' + parameters['DATE'] + ' ' + parameters['LABEL'] + ' 操作包',
        '',
        '由 `scripts/delivery-mode/make-packet.py` 生成，模板是 `scripts/delivery-mode/packet-template/`，参数全部记在 `' + PARAMETERS + '`。不要手改包里的文件：要改就改模板或参数，再重新生成。',
        '',
        '- 上线的提交：`' + parameters['RELEASE_COMMIT'] + '`',
        '- 安装包是用这个提交编译的，内容和上面那个一样：`' + parameters['COMMIT'] + '`',
        '- 正在运行的版本：`' + parameters['OLD_PREFIX'] + '`',
        '- 新版本目录：`/opt/himawari/releases/' + parameters['DATE'] + '-' + parameters['LABEL'] + '`',
        '- 数据库版本：生产 ' + str(parameters['CURRENT_SCHEMA']) + '，代码 ' + str(parameters['TARGET_SCHEMA']),
        '- 冻结后服务只要重启过一次，上线前检查就会拒绝；这时运行 `python3 scripts/delivery-mode/make-packet.py freeze <本目录>` 重新冻结，约一分钟。',
        '- 上线：`bash scripts/delivery-mode/deploy.sh <本目录>`；回滚：`bash scripts/delivery-mode/rollback.sh <本目录>`。',
    ]
    (packet / 'README.md').write_text('\n'.join(lines) + '\n')


def run_id(parameters):
    return parameters['LABEL'] + '-' + parameters['RELEASE_COMMIT'][:8] + '-' + datetime.now(timezone.utc).strftime('%Y%m%dt%H%M%S')


def previous_release_commit(root):
    found = []
    for path in sorted(root.glob('*-change-packet-*/' + PARAMETERS)) if root.is_dir() else []:
        try:
            recorded = json.loads(path.read_text())
            found.append(recorded.get('RELEASE_COMMIT') or recorded['COMMIT'])
        except (OSError, ValueError, KeyError):
            continue
    return found[-1] if found else None


def require_claims_proven(commit, since, root):
    since = resolve_commit(since) if since else previous_release_commit(root)
    if since is None:
        refuse('PACKET_SINCE_UNKNOWN', 'no earlier packet under ' + str(root) + '; pass --since <commit of the release now in production>')
    if subprocess.run(['git', '-C', str(REPO), 'merge-base', '--is-ancestor', since, commit], capture_output=True, check=False).returncode != 0:
        refuse('PACKET_SINCE_NOT_ANCESTOR', since + ' is not an ancestor of ' + commit)
    problem = UNTESTED_CLAIMS.check_range(since, commit, repo=str(REPO))
    if problem:
        refuse('PACKET_UNTESTED_CLAIM_WITHOUT_PROOF', problem)


def unpack_runtime(package, manifest, target):
    artifact = next(name for name in manifest['files'] if name.startswith('linux-'))
    target.mkdir()
    child = subprocess.run(['tar', '-xzf', str(package / artifact), '-C', str(target), '--no-same-owner', 'runtime'], capture_output=True, text=True, check=False)
    if child.returncode != 0:
        refuse('PACKET_PACKAGE_RUNTIME_UNREADABLE', child.stderr.strip()[-400:])
    return target / 'runtime'


def prepare(arguments):
    started = time.monotonic()
    instance = load_instance(arguments.instance, getattr(arguments, 'host', None))
    release_commit = resolve_commit(arguments.commit)
    require_current_scripts(release_commit)
    require_claims_proven(release_commit, arguments.since, Path(arguments.output_root).resolve())
    package = Path(arguments.package).resolve()
    manifest = adopt_package(package, release_commit)
    commit = manifest['commit']
    work = Path(tempfile.mkdtemp(prefix='packet-work-'))
    account = None
    try:
        os.environ['HIMAWARI_SQLITE_FROM'] = str(unpack_runtime(package, manifest, work / 'unpacked') / 'package.json')
        date = arguments.date or datetime.now(timezone.utc).strftime('%Y-%m-%d')
        discovered = interpret_discovery(discover(instance, arguments.label, date), instance, arguments.label)
        if arguments.label is None:
            discovered = free_label(instance, date, release_label(release_commit))
        if manifest['arch'] != discovered['NODE_ARCH']:
            refuse('PACKET_PACKAGE_OTHER_MACHINE', 'package=' + manifest['arch'] + ' host=' + discovered['NODE_ARCH'])
        parameters = base_parameters(instance, commit, release_commit, date, discovered)
        parameters.update(check_parameters(commit, discovered))
        account = CheckAccount(run_id(parameters), load_check_account(discovered['HOSTNAME'], instance['host']['address']))
        make_packet(arguments, instance, commit, date, parameters, (package, manifest), account, work, started)
    finally:
        os.environ.pop('HIMAWARI_SQLITE_FROM', None)
        if account is not None:
            account.cleanup()
        shutil.rmtree(work, ignore_errors=True)


def make_packet(arguments, instance, commit, date, parameters, packaged, account, work, started):
    account.probe_uploads()
    account.install_scripts()
    step('discover', started)
    packet = packet_directory(Path(arguments.output_root).resolve(), date, parameters['LABEL'])
    render(work / 's0-scripts', parameters, only=set(S0_SCRIPTS))
    parameters.update(schema_parameters(parameters, read_s0(instance, work / 's0-scripts', work / 's0', parameters['HOSTNAME'])))
    step('s0-schema', started)
    materials = work / 'materials'
    materials.mkdir()
    take_materials(*packaged, materials)
    make_source_bundle(commit, parameters, materials)
    parameters.update(describe_materials(materials, commit, parameters['PYTHON_SHA256'], parameters['PYTHON_VERSION']))
    account.upload_materials(materials)
    step('materials', started)
    packet.mkdir(parents=True)
    shutil.move(str(materials), str(packet / 'materials'))
    assemble(packet, parameters, packet / 'materials')
    for name in S0_OUTPUTS:
        shutil.copy(work / 's0' / (name + '.json'), packet / 'inputs' / (name + '.json'))
    write_readme(packet, parameters)
    step('render', started)
    account.check_packet(packet, parameters['ARTIFACT_NAME'], instance['fixedByTemplate']['nodePath'])
    account.wait('checks')
    account.fetch_checks(packet, commit)
    step('packet-checks', started)
    configuration = freeze(packet, instance)
    step('freeze', started)
    print('PACKET_READY ' + json.dumps({'packet': str(packet), 'commit': parameters['RELEASE_COMMIT'], 'built': commit, 'label': parameters['LABEL'], 'schema': parameters['CURRENT_SCHEMA'], 'oldConfigSha256': configuration, 'seconds': round(time.monotonic() - started, 1)}))


def main(argv=None):
    parser = argparse.ArgumentParser(prog='make-packet.py')
    commands = parser.add_subparsers(dest='command', required=True)
    prepare_parser = commands.add_parser('prepare')
    prepare_parser.add_argument('--instance', default='andy-production')
    prepare_parser.add_argument('--host')
    prepare_parser.add_argument('--commit', default='origin/main')
    prepare_parser.add_argument('--label')
    prepare_parser.add_argument('--date')
    prepare_parser.add_argument('--output-root', default=str(REPO / '.ci-output' / 'production'))
    prepare_parser.add_argument('--package', required=True)
    prepare_parser.add_argument('--since')
    freeze_parser = commands.add_parser('freeze')
    freeze_parser.add_argument('packet')
    freeze_parser.add_argument('--instance', default='andy-production')
    freeze_parser.add_argument('--host')
    arguments = parser.parse_args(argv)
    try:
        if arguments.command == 'prepare':
            prepare(arguments)
        else:
            started = time.monotonic()
            configuration = freeze(Path(arguments.packet).resolve(), load_instance(arguments.instance, getattr(arguments, 'host', None)))
            print('PACKET_FROZEN ' + json.dumps({'packet': str(Path(arguments.packet).resolve()), 'oldConfigSha256': configuration, 'seconds': round(time.monotonic() - started, 1)}))
    except PacketError as error:
        print('PACKET_REFUSED ' + str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
