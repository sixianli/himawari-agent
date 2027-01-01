import json
import re
import sys
from pathlib import Path


def asked_of(inventory, way):
    return [check for check in inventory['checks'] if check.get('way', way) == way]


def missing(checks, logs):
    texts = {}
    found = []
    for check in checks:
        name = check['log']
        if name not in texts:
            path = Path(logs) / name
            texts[name] = path.read_text(errors='replace').splitlines() if path.is_file() else []
        wanted = check.get('times', 1)
        seen = sum(1 for line in texts[name] if re.search(check['line'], line))
        if seen < wanted:
            found.append('REHEARSAL_CHECK_MISSING ' + check['id'] + ' (' + check['what'] + '): ' + name + ' has ' + str(seen) + ' of ' + str(wanted) + ' lines like ' + check['line'])
    return found


def dropped(inventory, before):
    kept = {check['id'] for check in inventory['checks']} | {item['id'] for item in inventory['retired'] if item.get('why', '').strip()}
    return ['REHEARSAL_CHECK_DROPPED ' + check['id'] + ' (' + check['what'] + '): the release before this one was rehearsed with it; put it back, or name it under retired with the reason' for check in before['checks'] if check['id'] not in kept]


def main():
    if len(sys.argv) not in (4, 5):
        raise SystemExit('usage: check_inventory.py <checks.json> <packet or folder> <directory of the rehearsal logs> [checks.json of the old release]')
    inventory = json.loads(Path(sys.argv[1]).read_text())
    checks = asked_of(inventory, sys.argv[2])
    before = Path(sys.argv[4]).read_text() if len(sys.argv) == 5 else ''
    problems = missing(checks, sys.argv[3]) + (dropped(inventory, json.loads(before)) if before.strip() else [])
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print('REHEARSAL_CHECKS_PRESENT ' + str(len(checks)) + '/' + str(len(checks)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
