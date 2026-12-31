import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent


def problems(packet, checkout):
    parameters = json.loads((packet / 'packet-parameters.json').read_text())
    built = str(parameters.get('COMMIT'))
    commit = str(parameters.get('RELEASE_COMMIT', built))
    head = subprocess.run(['git', '-C', str(checkout), 'rev-parse', 'HEAD'], capture_output=True, text=True, check=False)
    if head.returncode != 0:
        return ['SCRIPT_CHECKOUT_NOT_GIT ' + str(checkout)]
    if subprocess.run(['git', '-C', str(checkout), 'merge-base', '--is-ancestor', commit, head.stdout.strip()], capture_output=True, check=False).returncode != 0:
        return ['SCRIPT_CHECKOUT_OLDER_THAN_PACKET scripts=' + head.stdout.strip() + ' packet=' + commit]
    trees = [subprocess.run(['git', '-C', str(checkout), 'rev-parse', '--verify', '--quiet', name + '^{tree}'], capture_output=True, text=True, check=False).stdout.strip() for name in (commit, built)]
    if not trees[0] or trees[0] != trees[1]:
        return ['SCRIPT_CHECKOUT_PACKAGE_OTHER_CONTENT release=' + commit + ' built=' + built]
    return []


def main():
    found = problems(Path(sys.argv[1]).resolve(), HERE)
    for problem in found:
        print(problem)
    print('SCRIPT_CHECKOUT ' + ('failed' if found else 'passed'))
    return 1 if found else 0


if __name__ == '__main__':
    sys.exit(main())
