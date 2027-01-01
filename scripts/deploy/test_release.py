import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import release

CONTENT = {
    'runtime/apps/cli/main.js': (b'console.log(process.argv.slice(2).join(" "), process.env.NODE_PATH ?? "no NODE_PATH")\n', 0o644),
    'runtime/apps/service/main.js': (b'service\n', 0o644),
    'runtime/bin/tool': (b'#!/bin/sh\n', 0o755),
    'build-manifest.json': (b'{}\n', 0o644),
}
ENTRYPOINTS = {'himawari': 'apps/cli/main.js', 'agentService': 'apps/service/main.js'}


def package(path, content=CONTENT, recorded=CONTENT, extra=(), entrypoints=None):
    record = {'entrypoints': entrypoints or ENTRYPOINTS, 'files': [{'path': name, 'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data), 'mode': mode} for name, (data, mode) in recorded.items()]}
    with tarfile.open(path, 'w:gz') as archive:
        for name, (data, mode) in {**content, 'artifact-record.json': (json.dumps(record).encode(), 0o644)}.items():
            member = tarfile.TarInfo(name)
            member.size, member.mode = len(data), mode
            archive.addfile(member, io.BytesIO(data))
        for member in extra:
            archive.addfile(member)
    return path


class ReleaseTest(unittest.TestCase):
    TAG = '[ADR 0447]'

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.releases = self.root / 'releases'
        self.releases.mkdir()

    def install(self, name='2027-01-02-abcdef12', fill=lambda staged: None, **changes):
        return release.install(self.releases, name, package(self.root / 'package.tar.gz', **changes), fill)

    def folder(self, name, runtime=None):
        folder = self.releases / name
        folder.mkdir()
        (folder / release.RECORD).write_text(json.dumps({'runtimeDirectory': str(runtime)} if runtime else {}))
        return folder

    def test_an_installed_release_holds_exactly_what_was_packed_and_its_commands_run(self):
        folder = self.install(fill=lambda staged: (staged / 'config.json').write_text('{}'))
        installed = {str(path.relative_to(folder / release.RUNTIME)): path.stat().st_mode & 0o777 for path in (folder / release.RUNTIME).rglob('*') if path.is_file()}
        self.assertEqual(installed, {'apps/cli/main.js': 0o644, 'apps/service/main.js': 0o644, 'bin/tool': 0o755})
        self.assertEqual((folder / 'config.json').read_text(), '{}')
        said = subprocess.run([folder / 'bin/himawari', 'db', 'status'], capture_output=True, text=True, env={**os.environ, 'NODE_PATH': '/elsewhere'}, check=True).stdout
        self.assertEqual(said, 'db status no NODE_PATH\n')
        self.assertIn('apps/service/main.js', (folder / 'bin/himawari-agent-service').read_text())

    def assert_nothing_installed(self, code, **changes):
        with self.assertRaisesRegex(release.ReleaseRefused, code):
            self.install(**changes)
        self.assertEqual([path.name for path in self.releases.iterdir() if not path.name.startswith(release.UNFINISHED)], [])
        self.assertEqual(len(release.remove_unfinished(self.releases)), 1)
        self.assertEqual(list(self.releases.iterdir()), [])

    def test_a_changed_missing_or_added_file_or_mode_is_refused(self):
        name = 'runtime/bin/tool'
        for content in ({**CONTENT, name: (b'#!/bin/sh\nrm\n', 0o755)}, {**CONTENT, name: (b'#!/bin/sh\n', 0o644)}, {key: value for key, value in CONTENT.items() if key != name}):
            with self.subTest(content=content.get(name)):
                self.assert_nothing_installed('RELEASE_FILES_DIFFERENT runtime/bin/tool', content=content)
        self.assert_nothing_installed('RELEASE_FILES_DIFFERENT runtime/added', content={**CONTENT, 'runtime/added': (b'', 0o644)})

    def test_a_link_or_a_path_outside_the_release_is_refused(self):
        link = tarfile.TarInfo('runtime/link')
        link.type, link.linkname = tarfile.SYMTYPE, '/etc/passwd'
        for member in (link, tarfile.TarInfo('runtime/../../outside'), tarfile.TarInfo('/outside')):
            with self.subTest(member=member.name):
                self.assert_nothing_installed('RELEASE_FILE_UNSAFE', extra=[member])

    def test_a_release_without_its_program_or_with_a_failing_last_step_never_gets_its_name(self):
        self.assert_nothing_installed('RELEASE_ENTRYPOINT_MISSING', entrypoints={**ENTRYPOINTS, 'agentService': 'gone.js'})
        self.assert_nothing_installed('CONFIGURATION', fill=lambda staged: release.refuse('CONFIGURATION'))

    def test_a_name_that_is_taken_gets_a_number(self):
        runtimes = self.root / 'runtime'
        runtimes.mkdir()
        name = lambda: release.free_name((self.releases, runtimes), 'abcdef1234', '2027-01-02')
        self.assertEqual(name(), '2027-01-02-abcdef12')
        (self.releases / name()).mkdir()
        self.assertEqual(name(), '2027-01-02-abcdef12r2')
        (runtimes / name()).mkdir()
        self.assertEqual(name(), '2027-01-02-abcdef12r3')

    def test_the_pointer_says_which_release_serves_and_before_there_is_one_the_unit_does(self):
        unit, config = self.root / 'unit', self.root / 'config.json'
        old = self.folder('2026-12-31-oldold12')
        unit.write_text('ExecStart=/node supervisor --prefix ' + str(old) + ' --config ' + str(config) + '\n')
        self.assertEqual(release.serving(self.releases, unit, config), (old, config, False))
        new = self.folder('2027-01-02-abcdef12')
        release.point(release.pointer(self.releases), new)
        self.assertEqual(release.serving(self.releases, unit, config), (new, new / 'config.json', True))
        release.point(release.pointer(self.releases), old)
        self.assertEqual(release.serving(self.releases, unit, config).folder, old)

    def test_a_pointer_to_something_that_is_not_an_installed_release_is_refused(self):
        for target in (self.releases / '2027-01-02-deleted1', self.root):
            with self.subTest(target=target):
                release.point(release.pointer(self.releases), target)
                with self.assertRaisesRegex(release.ReleaseRefused, 'CURRENT_RELEASE_UNUSABLE'):
                    release.serving(self.releases, self.root / 'unit', self.root / 'config.json')

    def test_cleaning_up_removes_only_older_release_folders_and_their_runtime_directory(self):
        runtimes = self.root / 'state' / 'runtime'
        names = ('2027-01-01-aaaaaaa1', '2027-01-02-bbbbbbb2', '2027-01-03-ccccccc3')
        oldest, before, current = [self.folder(name, runtimes / name) for name in names]
        for name in names:
            (runtimes / name).mkdir(parents=True)
        not_ours = self.releases / '2026-10-26-eleventh'
        not_ours.mkdir()
        (self.releases / 'notes').mkdir()
        self.assertEqual(release.remove_older(self.releases, [current, before]), [oldest])
        self.assertEqual(sorted(path.name for path in self.releases.iterdir()), sorted([before.name, current.name, not_ours.name, 'notes']))
        self.assertEqual(sorted(path.name for path in runtimes.iterdir()), [before.name, current.name])

    def test_cleaning_up_never_touches_a_runtime_directory_outside_the_usual_place(self):
        precious = self.root / 'state' / 'data'
        precious.mkdir(parents=True)
        release.remove(self.folder('2027-01-01-aaaaaaa1', precious))
        self.assertTrue(precious.is_dir())


if __name__ == '__main__':
    unittest.main(verbosity=2)
