import os
import stat
import subprocess
import sys

WANTED = {'100755': 0o755, '100644': 0o644}


def tracked(tree):
    listing = subprocess.run(['git', '-C', tree, 'ls-files', '-s', '-z'], stdout=subprocess.PIPE, check=True).stdout
    for entry in listing.split(b'\0'):
        if not entry:
            continue
        meta, path = entry.split(b'\t', 1)
        wanted = WANTED.get(meta.split(b' ', 1)[0].decode())
        if wanted is not None:
            yield os.path.join(os.fsencode(tree), path), wanted


def differing(files):
    for path, wanted in files:
        try:
            found = os.lstat(path)
        except FileNotFoundError:
            continue
        if stat.S_ISREG(found.st_mode) and stat.S_IMODE(found.st_mode) != wanted:
            yield path, wanted


def main():
    tree = sys.argv[1]
    files = list(tracked(tree))
    fixed = 0
    for path, wanted in differing(files):
        os.chmod(path, wanted)
        fixed += 1
    left = [path for path, _ in differing(files)]
    for path in left:
        print('GIT_MODES_MISMATCH ' + os.fsdecode(path))
    if left or not files:
        print('GIT_MODES_FAILED files=' + str(len(files)) + ' left=' + str(len(left)) + ' fixed=' + str(fixed))
        return 3
    print('GIT_MODES_OK files=' + str(len(files)) + ' fixed=' + str(fixed))
    return 0


if __name__ == '__main__':
    sys.exit(main())
