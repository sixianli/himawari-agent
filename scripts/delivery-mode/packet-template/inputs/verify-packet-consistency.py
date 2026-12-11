import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
packet = Path(__file__).resolve().parents[1]
scratch = Path(sys.argv[1]).resolve()
checker = packet / 'inputs/check-packet-consistency.py'
results = []


def copy(root):
    target = root / packet.name
    shutil.copytree(packet, target, ignore=shutil.ignore_patterns('materials', '.DS_Store'))
    (target / 'materials').symlink_to(packet / 'materials', target_is_directory=True)
    return target


def run(target):
    completed = subprocess.run([sys.executable, '-I', str(checker), str(target)], text=True, capture_output=True)
    return completed.returncode, json.loads(completed.stdout)['problems'] if completed.stdout.startswith('{') else [completed.stderr]


def case(name, mutate, expected):
    with tempfile.TemporaryDirectory(prefix='consistency-', dir=scratch) as temporary:
        target = copy(Path(temporary))
        mutate(target)
        code, problems = run(target)
        passed = code == 0 and not problems if expected is None else code == 1 and any(problem.startswith(expected) for problem in problems)
        results.append({'name': name, 'passed': passed, 'exitCode': code, 'problems': problems})


def stale_owned_digest(target):
    path = target / 'acceptance/OWNED-SHA256SUMS'
    lines = path.read_text().splitlines()
    lines[0] = '0' * 64 + lines[0][64:]
    path.write_text('\n'.join(lines) + '\n')


def unlisted_imported_module(target):
    path = target / 'maintenance/OWNED-SHA256SUMS'
    path.write_text(''.join(line + '\n' for line in path.read_text().splitlines() if not line.endswith('  maintenance/raw-copy-recovery.mjs')))


case('accepts the current packet', lambda target: None, None)
case('rejects a stale owned digest', stale_owned_digest, 'OWNED_DIGEST_STALE acceptance/OWNED-SHA256SUMS')
case('rejects an imported module missing from an owned list', unlisted_imported_module, 'REFERENCED_BUT_UNLISTED maintenance/raw-copy-recovery.mjs')
report = {'schema': 'himawari-packet-consistency-fixtures.v1', 'passed': all(item['passed'] for item in results), 'total': len(results), 'failed': sum(not item['passed'] for item in results), 'results': results}
print(json.dumps(report, indent=1))
sys.exit(0 if report['passed'] else 1)
