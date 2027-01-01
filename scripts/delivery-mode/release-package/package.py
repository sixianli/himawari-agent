import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tarfile

MANIFEST = 'package.json'
MANIFEST_LIMIT = 1 << 20
NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,199}')
OBJECT = re.compile(r'[0-9a-f]{40}')
DIGEST = re.compile(r'[0-9a-f]{64}')
CHECKS = ('source-clean', 'git-modes', 'build', 'build-record', 'source-inputs', 'installed-dependencies', 'python-material', 'computer-images')
FIXED_MATERIALS = ('computer-images.json', 'context.json', 'node-modules.json', 'node-modules.tar.gz', 'npm-ls.json', 'source-build-inputs.json', 'source.bundle')


class PackageError(Exception):
    pass


def refuse(code, detail=''):
    raise PackageError((code + ' ' + str(detail)).strip())


class Measured:
    def __init__(self, stream):
        self.stream = stream
        self.digest = hashlib.sha256()
        self.bytes = 0

    def read(self, size=-1):
        block = self.stream.read(size)
        self.digest.update(block)
        self.bytes += len(block)
        return block


def file_digest(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for block in iter(lambda: stream.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def material_problems(names, commit, arch):
    artifacts = [name for name in names if re.fullmatch('linux-' + re.escape(arch) + '-abi[0-9]+-' + commit + '-[A-Za-z0-9._-]+-1\\.tar\\.gz', name)]
    pythons = [name for name in names if re.fullmatch(r'python-[0-9]+\.[0-9]+\.[0-9]+\.tar\.gz', name)]
    problems = ['missing ' + name for name in FIXED_MATERIALS if name not in names]
    if len(artifacts) != 1:
        problems.append('artifacts=' + str(len(artifacts)))
    if len(pythons) != 1:
        problems.append('pythons=' + str(len(pythons)))
    problems += ['unexpected ' + name for name in names if name not in FIXED_MATERIALS and name not in artifacts and name not in pythons]
    return problems


def checked_manifest(manifest):
    if not isinstance(manifest, dict) or manifest.get('schemaVersion') != 1 or set(manifest) != {'schemaVersion', 'commit', 'tree', 'base', 'arch', 'checks', 'files'}:
        refuse('PACKAGE_MANIFEST_SHAPE_INVALID')
    for key in ('commit', 'tree', 'base'):
        if OBJECT.fullmatch(str(manifest[key])) is None:
            refuse('PACKAGE_MANIFEST_SHAPE_INVALID', key)
    if manifest['arch'] not in ('arm64', 'x64'):
        refuse('PACKAGE_MANIFEST_SHAPE_INVALID', 'arch')
    missing = [check for check in CHECKS if check not in manifest['checks']]
    if missing or len(manifest['checks']) != len(CHECKS):
        refuse('PACKAGE_CHECKS_INCOMPLETE', ','.join(missing) or manifest['checks'])
    files = manifest['files']
    if not isinstance(files, dict):
        refuse('PACKAGE_MANIFEST_SHAPE_INVALID', 'files')
    for name, entry in files.items():
        if NAME.fullmatch(name) is None or name == MANIFEST or set(entry) != {'sha256', 'bytes'} or DIGEST.fullmatch(str(entry['sha256'])) is None or type(entry['bytes']) is not int or entry['bytes'] <= 0:
            refuse('PACKAGE_MANIFEST_SHAPE_INVALID', name)
    problems = material_problems(files, manifest['commit'], manifest['arch'])
    if problems:
        refuse('PACKAGE_MATERIALS_UNEXPECTED', '; '.join(problems))
    return manifest


def pack(arguments):
    materials = Path(arguments.materials)
    files = {path.name: {'sha256': file_digest(path), 'bytes': path.stat().st_size} for path in sorted(materials.iterdir())}
    manifest = checked_manifest({'schemaVersion': 1, 'commit': arguments.commit, 'tree': arguments.tree, 'base': arguments.base, 'arch': arguments.arch, 'checks': arguments.check, 'files': files})
    text = (json.dumps(manifest, indent=2) + '\n').encode()
    target = Path(arguments.package)
    partial = target.with_name(target.name + '.partial')
    with tarfile.open(partial, 'w', format=tarfile.PAX_FORMAT) as archive:
        for name, size, source in [(MANIFEST, len(text), io.BytesIO(text))] + [(name, entry['bytes'], open(materials / name, 'rb')) for name, entry in files.items()]:
            member = tarfile.TarInfo(name)
            member.size, member.mode = size, 0o644
            with source:
                archive.addfile(member, source)
    partial.rename(target)
    report(manifest, file_digest(target), target.stat().st_size)


def member_bytes(archive, member, target, expected):
    if member.size != expected['bytes']:
        refuse('PACKAGE_FILE_SIZE_DIFFERENT', member.name)
    digest = hashlib.sha256()
    with archive.extractfile(member) as source, open(target / member.name, 'xb') as output:
        for block in iter(lambda: source.read(1 << 20), b''):
            digest.update(block)
            output.write(block)
    if digest.hexdigest() != expected['sha256']:
        refuse('PACKAGE_FILE_DIGEST_DIFFERENT', member.name)


def unpack_into(stream, target):
    measured = Measured(stream)
    manifest, seen = None, set()
    try:
        with tarfile.open(fileobj=measured, mode='r|') as archive:
            for member in archive:
                if not member.isreg() or NAME.fullmatch(member.name) is None or member.name in seen:
                    refuse('PACKAGE_MEMBER_UNSAFE', repr(member.name))
                seen.add(member.name)
                if manifest is None:
                    if member.name != MANIFEST or member.size > MANIFEST_LIMIT:
                        refuse('PACKAGE_MANIFEST_NOT_FIRST', repr(member.name))
                    text = archive.extractfile(member).read()
                    manifest = checked_manifest(json.loads(text))
                    (target / MANIFEST).write_bytes(text)
                    continue
                if member.name not in manifest['files']:
                    refuse('PACKAGE_FILE_UNLISTED', member.name)
                member_bytes(archive, member, target, manifest['files'][member.name])
    except (tarfile.TarError, ValueError, KeyError, TypeError, EOFError) as error:
        if measured.bytes == 0:
            refuse('PACKAGE_MISSING', 'nothing was sent')
        refuse('PACKAGE_UNREADABLE', type(error).__name__ + ' ' + str(error)[:200])
    if manifest is None:
        refuse('PACKAGE_MISSING', 'nothing was sent')
    missing = sorted(set(manifest['files']) - seen)
    if missing:
        refuse('PACKAGE_FILE_MISSING', ','.join(missing))
    for _ in iter(lambda: measured.read(1 << 20), b''):
        pass
    return manifest, measured.digest.hexdigest(), measured.bytes


def unpack(arguments):
    target = Path(arguments.directory)
    staging = target.with_name(target.name + '.partial')
    if target.exists():
        refuse('PACKAGE_TARGET_EXISTS', target)
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True, mode=0o755)
    try:
        stream = sys.stdin.buffer if arguments.package == '-' else open(arguments.package, 'rb')
        with stream:
            manifest, digest, size = unpack_into(stream, staging)
        if arguments.tree and manifest['tree'] != arguments.tree:
            refuse('PACKAGE_OTHER_CONTENT', 'package=' + manifest['tree'] + ' wanted=' + arguments.tree)
        os.rename(staging, target)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    report(manifest, digest, size)


def report(manifest, digest, size):
    print('RELEASE_PACKAGE ' + json.dumps({key: manifest[key] for key in ('commit', 'tree', 'base', 'arch')} | {'sha256': digest, 'bytes': size}))
    for check in CHECKS:
        print('RELEASE_PACKAGE_CHECK ' + check + ' passed')


def main(argv=None):
    parser = argparse.ArgumentParser(prog='package.py')
    commands = parser.add_subparsers(dest='command', required=True)
    packing = commands.add_parser('pack')
    packing.add_argument('materials')
    packing.add_argument('package')
    for name in ('commit', 'tree', 'base', 'arch'):
        packing.add_argument('--' + name, required=True)
    packing.add_argument('--check', action='append', default=[])
    unpacking = commands.add_parser('unpack')
    unpacking.add_argument('package')
    unpacking.add_argument('directory')
    unpacking.add_argument('--tree')
    arguments = parser.parse_args(argv)
    try:
        (pack if arguments.command == 'pack' else unpack)(arguments)
    except PackageError as error:
        print('RELEASE_PACKAGE_REFUSED ' + str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
