import hashlib
import json
import re
import sys
from pathlib import Path

sys.dont_write_bytecode = True
packet = Path(sys.argv[1]).resolve() if len(sys.argv) == 2 else None
if packet is None or not packet.is_dir():
    raise SystemExit('usage: check-packet-consistency.py <packet>')
problems = []


def sha(data):
    return hashlib.sha256(data).hexdigest()


def files_under(root):
    return sorted(str(path.relative_to(root)) for path in root.rglob('*') if path.is_file() and path.name != '.DS_Store')


def referenced_but_unlisted(root, scope, listed, ignored):
    texts = {member: (root / member).read_bytes().decode('utf-8', 'replace') for member in listed}
    for candidate in files_under(scope):
        relative = str((scope / candidate).relative_to(root))
        if relative in listed or relative in ignored:
            continue
        name = Path(relative).name
        holders = sorted(member for member, text in texts.items() if member != relative and (relative in text or re.search(r'(?<![\w.-])' + re.escape(name) + r'(?![\w.-])', text)))
        if holders:
            problems.append(f'REFERENCED_BUT_UNLISTED {relative} referenced by {holders[:3]}')


owned = {
    'systemd/OWNED-SHA256SUMS': (packet / 'systemd', packet / 'systemd'),
    'acceptance/OWNED-SHA256SUMS': (packet / 'acceptance', packet / 'acceptance'),
    'maintenance/OWNED-SHA256SUMS': (packet, packet / 'maintenance'),
}
for name, (root, scope) in owned.items():
    listed = set()
    for line in (packet / name).read_text().splitlines():
        expected, member = line.split('  ', 1)
        path = root / member
        listed.add(member)
        if not path.is_file():
            problems.append(f'OWNED_MEMBER_MISSING {name} {member}')
        elif sha(path.read_bytes()) != expected:
            problems.append(f'OWNED_DIGEST_STALE {name} {member}')
    referenced_but_unlisted(root, scope, {member for member in listed if (root / member).is_file()}, {str((packet / name).relative_to(root))})

scripts = {str(path.relative_to(packet)): path.read_text(errors='replace') for path in packet.rglob('*') if path.is_file() and path.suffix in {'.py', '.mjs', '.sh', '.sql'} and 'fixtures' not in path.parts and 'materials' not in path.parts}
step_names = set(re.findall(r'\b(S[0-9]+_[A-Z0-9_]+)\b', '\n'.join(scripts.values())))
templated_results = {step.lower() + '-result.json' for step in step_names} if any('-result.json`' in text for text in scripts.values()) else set()
for reader in ['systemd/S7-switch-start-readback.py', 'systemd/S7-startup-readback.mjs']:
    text = scripts.get(reader)
    if text is None:
        problems.append(f'EVIDENCE_READER_MISSING {reader}')
        continue
    for name in sorted(set(re.findall(r"""['"](s[0-9][a-z0-9_.-]*\.json)['"]""", text))):
        written_here = re.search(r'retain_json\([^)]*' + re.escape(name), text)
        writers = [member for member, body in scripts.items() if member != reader and re.search(r"""['"`/]""" + re.escape(name) + r"""['"`]""", body)]
        if not (written_here or writers or name in templated_results):
            problems.append(f'EVIDENCE_NAME_WITHOUT_PRODUCER {reader} {name}')

print(json.dumps({'schema': 'himawari-packet-consistency.v1', 'packet': packet.name, 'passed': not problems, 'problems': problems}, indent=1))
sys.exit(1 if problems else 0)
