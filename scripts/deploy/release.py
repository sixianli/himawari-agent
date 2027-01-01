from collections import namedtuple
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile

NAME = r'[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-z]{3,40}'
UNFINISHED = '.unfinished-'
RECORD = 'release.json'
RUNTIME = 'lib/himawari-agent'
COMMANDS = {'himawari': 'himawari', 'himawari-agent-service': 'agentService'}
WRAPPER = "#!/bin/sh\nunset NODE_PATH\nexec node --no-global-search-paths '{entry}' \"$@\"\n"

Serving = namedtuple('Serving', 'folder config pointed')


class ReleaseRefused(Exception):
    pass


def refuse(code, detail=''):
    raise ReleaseRefused((code + ' ' + str(detail)).strip())


def pointer(releases, name='current'):
    return Path(releases).parent / name


def serving(releases, unit_path, config):
    current = pointer(releases)
    if current.is_symlink():
        folder = current.resolve()
        if folder.parent != Path(releases).resolve() or not folder.is_dir():
            refuse('CURRENT_RELEASE_UNUSABLE', str(current) + ' -> ' + os.readlink(current))
        return Serving(folder, folder / 'config.json', True)
    found = re.search(re.escape(str(releases).rstrip('/')) + '/' + NAME, Path(unit_path).read_text())
    if found is None:
        refuse('RUNNING_RELEASE_UNREADABLE', unit_path)
    return Serving(Path(found.group(0)), Path(config), False)


def previous(releases):
    link = pointer(releases, 'previous')
    return link.resolve() if link.is_symlink() and link.resolve().is_dir() else None


def record(folder):
    path = Path(folder) / RECORD
    return json.loads(path.read_text()) if path.is_file() else {}


def free_name(places, commit, today=None):
    base = (today or datetime.now(timezone.utc).strftime('%Y-%m-%d')) + '-' + commit[:8]
    attempt = 1
    while True:
        name = base if attempt == 1 else base + 'r' + str(attempt)
        if not any(os.path.lexists(parent / name) for parent in map(Path, places)):
            return name
        attempt += 1


def write(path, text, mode, group=0):
    path = Path(path)
    staged = path.with_name('.' + path.name + '.next')
    staged.unlink(missing_ok=True)
    with open(staged, 'x', encoding='utf-8') as output:
        os.fchmod(output.fileno(), mode)
        if os.getuid() == 0:
            os.fchown(output.fileno(), 0, group)
        output.write(text)
        output.flush()
        os.fsync(output.fileno())
    os.replace(staged, path)
    sync_folder(path.parent)


def sync_folder(folder):
    descriptor = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def point(link, target):
    link = Path(link)
    staged = link.with_name('.' + link.name + '.next')
    staged.unlink(missing_ok=True)
    os.symlink(target, staged)
    os.replace(staged, link)
    sync_folder(link.parent)


def unpack(archive, folder):
    found, recorded = {}, None
    with tarfile.open(archive, 'r|gz') as stream:
        for member in stream:
            parts = Path(member.name).parts
            if member.isdir():
                continue
            if not member.isreg() or member.name.startswith('/') or '..' in parts:
                refuse('RELEASE_FILE_UNSAFE', repr(member.name))
            data = stream.extractfile(member).read()
            name = '/'.join(parts)
            if name == 'artifact-record.json':
                recorded = json.loads(data)
                continue
            found[name] = (hashlib.sha256(data).hexdigest(), len(data), member.mode & 0o777)
            if parts[0] != 'runtime':
                continue
            target = Path(folder) / RUNTIME / Path(*parts[1:])
            target.parent.mkdir(parents=True, exist_ok=True)
            with open(target, 'xb') as output:
                output.write(data)
                os.fchmod(output.fileno(), member.mode & 0o777)
    wanted = {entry['path']: (entry['sha256'], entry['bytes'], entry['mode']) for entry in (recorded or {}).get('files', [])}
    if not wanted or found != wanted:
        differing = sorted(name for name in {*found, *wanted} if found.get(name) != wanted.get(name))
        refuse('RELEASE_FILES_DIFFERENT', ', '.join(differing[:5]) or 'artifact-record.json is missing')
    return recorded


def install(releases, name, archive, fill):
    releases = Path(releases)
    staged, folder = releases / (UNFINISHED + name), releases / name
    staged.mkdir(mode=0o755)
    recorded = unpack(archive, staged)
    (staged / 'bin').mkdir()
    for command, entrypoint in COMMANDS.items():
        entry = recorded['entrypoints'][entrypoint]
        if not (staged / RUNTIME / entry).is_file():
            refuse('RELEASE_ENTRYPOINT_MISSING', entry)
        write(staged / 'bin' / command, WRAPPER.format(entry=folder / RUNTIME / entry), 0o755)
    fill(staged)
    subprocess.run(['/usr/bin/sync', '--file-system', str(staged)], check=True)
    os.rename(staged, folder)
    sync_folder(releases)
    return folder


def remove(folder):
    folder = Path(folder)
    runtime = record(folder).get('runtimeDirectory')
    going = folder.with_name(UNFINISHED + folder.name)
    os.rename(folder, going)
    shutil.rmtree(going)
    if runtime and Path(runtime).parent.name == 'runtime':
        shutil.rmtree(runtime, ignore_errors=True)


def remove_unfinished(releases):
    left = sorted(Path(releases).glob(UNFINISHED + '*'))
    for folder in left:
        shutil.rmtree(folder)
    return left


def remove_older(releases, keep):
    kept = {Path(folder).name for folder in keep if folder}
    older = [folder for folder in sorted(Path(releases).iterdir()) if re.fullmatch(NAME, folder.name) and (folder / RECORD).is_file() and folder.name not in kept]
    for folder in older:
        remove(folder)
    return older
