import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
TEMPLATE = HERE / 'packet-template'
COLLECTOR = TEMPLATE / 'acceptance/helpers/collect-installer-dependencies.mjs'
EXTRACTOR = TEMPLATE / 'install/extract-node-modules.py'
REPOSITORY = HERE.parent.parent
LOCK_READER = ('install-gate-dependencies.mjs', 'install-tools.mjs', 'verified-download.mjs', 'runner-tracking.mjs', 'platforms.mjs')
PINNED_NODE = 'v22.22.3'
LOCKED_PYTHON = '3.12.10'


def git(root, *arguments):
    return subprocess.run(['git', '-C', str(root), *arguments], check=True, capture_output=True, text=True, env={**os.environ, 'GIT_AUTHOR_NAME': 't', 'GIT_AUTHOR_EMAIL': 't@example.invalid', 'GIT_COMMITTER_NAME': 't', 'GIT_COMMITTER_EMAIL': 't@example.invalid', 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_COUNT': '2', 'GIT_CONFIG_KEY_0': 'maintenance.auto', 'GIT_CONFIG_VALUE_0': 'false', 'GIT_CONFIG_KEY_1': 'gc.auto', 'GIT_CONFIG_VALUE_1': '0'}).stdout.strip()


class CollectedDependenciesTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.source = self.root / 'source'
        self.source.mkdir()
        def locked(name, version, **more):
            return {'version': version, 'resolved': 'https://registry.npmjs.org/' + name + '.tgz', 'integrity': 'sha512-probe', **more}
        packages = {'node_modules/ajv': locked('ajv', '8.0.0', dependencies={'@scope/tool': '2.0.0', 'uri': '1.0.0'}), 'node_modules/ajv/node_modules/uri': locked('uri', '1.0.0'), 'node_modules/typescript': locked('typescript', '5.0.0'), 'node_modules/yaml': locked('yaml', '2.0.0'), 'node_modules/@scope/tool': locked('tool', '2.0.0'), 'node_modules/uri': locked('uri', '9.0.0'), 'node_modules/left-pad': locked('left-pad', '1.3.0')}
        lock = {'name': 'probe', 'lockfileVersion': 3, 'packages': {'': {'name': 'probe'}, **packages}}
        for name in LOCK_READER:
            self.write(self.source / 'scripts/ci' / name, (REPOSITORY / 'scripts/ci' / name).read_text())
        (self.source / 'package.json').write_text(json.dumps({'name': 'probe'}))
        (self.source / 'package-lock.json').write_text(json.dumps(lock))
        (self.source / '.gitignore').write_text('node_modules\n')
        git(self.source, 'init', '-q')
        git(self.source, 'add', '.')
        git(self.source, 'commit', '-q', '-m', 'probe')
        self.head = git(self.source, 'rev-parse', 'HEAD')
        modules = self.source / 'node_modules'
        for location, item in packages.items():
            name = location.rsplit('node_modules/', 1)[1]
            self.write(self.source / location / 'package.json', json.dumps({'name': name, 'version': item['version']}))
        self.write(modules / 'left-pad/index.js', 'module.exports = 1;\n')
        self.write(modules / 'ajv/dist/ajv.js', 'module.exports = 2;\n')
        self.write(modules / '.package-lock.json', '{}\n')
        (modules / '.bin').mkdir()
        os.symlink('../left-pad/index.js', modules / '.bin/left-pad')
        npm = self.root / 'npm/package'
        self.write(npm / 'package.json', json.dumps({'version': '11.8.0'}))
        self.write(npm / 'bin/npm-cli.js', 'process.stdout.write("{}\\n");\n')
        self.npm = npm / 'bin/npm-cli.js'
        self.preload = self.write(self.root / 'pin-node.mjs', 'Object.defineProperty(process, "version", { value: "' + PINNED_NODE + '" });\n')
        self.collector = self.write(self.root / 'collect.mjs', COLLECTOR.read_text().replace('__PKT_COMMIT__', self.head).replace('__PKT_NODE_ARCH__', subprocess.run(['node', '-p', 'process.arch'], capture_output=True, text=True, check=True).stdout.strip()))

    def tearDown(self):
        self.directory.cleanup()

    def write(self, path, text):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path

    def collect(self, name):
        output = self.root / name
        child = subprocess.run(['node', '--import', str(self.preload), str(self.collector), '--source-root', str(self.source), '--modules-root', str(self.source / 'node_modules'), '--output', str(output), '--npm-cli', str(self.npm)], capture_output=True, text=True)
        return child, output

    def test_the_two_template_copies_are_the_same_file(self):
        self.assertEqual((TEMPLATE / 'install/collect-installer-dependencies.mjs').read_bytes(), COLLECTOR.read_bytes())

    def test_only_the_packages_the_installer_runs_with_are_packed_and_the_archive_is_the_same_each_time(self):
        self.write(self.source / 'node_modules/.vite/vitest/results.json', '{"run": 1}\n')
        self.write(self.source / 'node_modules/.vite-temp/config.mjs', 'export default 1;\n')
        first, first_output = self.collect('first')
        self.assertEqual(first.returncode, 0, first.stderr)
        self.write(self.source / 'node_modules/.vite/vitest/results.json', '{"run": 2, "duration": 17}\n')
        shutil.rmtree(self.source / 'node_modules/.vite-temp')
        second, second_output = self.collect('second')
        self.assertEqual(second.returncode, 0, second.stderr)
        record = json.loads((first_output / 'node-modules.json').read_text())
        paths = [entry['path'] for entry in record['entries']]
        self.assertEqual(sorted(path for path in paths if path.endswith(('.js', '.json', '.mjs'))), ['node_modules/@scope/tool/package.json', 'node_modules/ajv/dist/ajv.js', 'node_modules/ajv/node_modules/uri/package.json', 'node_modules/ajv/package.json', 'node_modules/typescript/package.json', 'node_modules/yaml/package.json'])
        self.assertEqual([path for path in paths if '.vite' in path or '.bin' in path or 'left-pad' in path], [])
        self.assertEqual({(item['path'], item['version']) for item in record['packages']}, {('node_modules/@scope/tool', '2.0.0'), ('node_modules/ajv', '8.0.0'), ('node_modules/ajv/node_modules/uri', '1.0.0'), ('node_modules/typescript', '5.0.0'), ('node_modules/yaml', '2.0.0')})
        listed = subprocess.run(['tar', '-tzf', str(first_output / 'node-modules.tar.gz')], capture_output=True, text=True, check=True).stdout.split()
        self.assertEqual(sorted(name.rstrip('/') for name in listed), sorted(paths))
        digest = lambda output: hashlib.sha256((output / 'node-modules.tar.gz').read_bytes()).hexdigest()
        self.assertEqual(digest(first_output), digest(second_output))

    def test_a_package_that_is_not_the_locked_version_is_refused(self):
        self.write(self.source / 'node_modules/yaml/package.json', json.dumps({'name': 'yaml', 'version': '2.0.1'}))
        child, output = self.collect('changed')
        self.assertNotEqual(child.returncode, 0)
        self.assertIn('P5_DEPENDENCY_LOCK_MISMATCH:node_modules/yaml', child.stderr)

    def test_the_installer_unpacks_exactly_what_was_packed_and_refuses_a_package_the_lock_does_not_name(self):
        child, output = self.collect('packed')
        self.assertEqual(child.returncode, 0, child.stderr)
        extractor = self.write(self.root / 'extract.py', EXTRACTOR.read_text().replace('__PKT_COMMIT__', self.head))
        def unpack(name, record):
            target = self.root / name
            target.mkdir()
            shutil.copyfile(self.source / 'package-lock.json', target / 'package-lock.json')
            listing = self.write(self.root / (name + '.json'), json.dumps(record))
            return target, subprocess.run(['/usr/bin/python3', '-I', str(extractor), str(output / 'node-modules.tar.gz'), str(listing), str(target)], capture_output=True, text=True)
        record = json.loads((output / 'node-modules.json').read_text())
        target, passed = unpack('fresh', record)
        self.assertEqual(passed.returncode, 0, passed.stderr)
        self.assertEqual((target / 'node_modules/ajv/dist/ajv.js').read_text(), 'module.exports = 2;\n')
        self.assertFalse((target / 'node_modules/left-pad').exists())
        stranger = json.loads(json.dumps(record))
        stranger['packages'][0]['version'] = '6.6.6'
        target, refused = unpack('stranger', stranger)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('P5_MODULE_PACKAGE_NOT_LOCKED', refused.stderr)
        self.assertFalse((target / 'node_modules').exists())


FAKE_NODE = r"""#!/bin/bash
root="${0%/tools/bin/node}"
case "$*" in
  "-p process.arch") echo arm64 ;;
  *local.mjs*)
    echo build-started > "$root/build.started"
    for _ in $(seq 100); do [[ -e "$root/collect.started" ]] && break; sleep 0.05; done
    [[ -e "$root/collect.started" ]] || { echo "dependencies were not being packed while the build ran" >&2; exit 9; }
    [[ ! -e "$root/slow-image" ]] || for _ in $(seq 100); do [[ -s "$root/image.started" ]] && break; sleep 0.05; done
    [[ ! -e "$root/break-build" ]] || exit 1
    output="${@: -1}"
    [[ ! -e "$root/other-build" ]] || { exec /usr/bin/python3 -I "$root/fake-build.py" "$output" "$(git rev-parse HEAD)" "another archive"; }
    exec /usr/bin/python3 -I "$root/fake-build.py" "$output" "$(git rev-parse HEAD)"
    ;;
  *capture-build-source-inputs.mjs*) echo '{}' > "$(dirname "$1")/source-build-inputs.json" ;;
  *collect-installer-dependencies.mjs*)
    echo $$ > "$root/collect.started"
    [[ ! -e "$root/break-collect" ]] || exit 1
    [[ ! -e "$root/slow-collect" ]] || { trap 'kill "$!"; sleep 1; exit 143' TERM; sleep 30 & wait "$!"; }
    while [[ "$#" -gt 0 ]]; do [[ "$1" == --output ]] && output="$2"; shift; done
    mkdir -p "$output"
    for name in node-modules.tar.gz node-modules.json npm-ls.json; do echo "$name" > "$output/$name"; done
    ;;
esac
"""
FAKE_BUILD = r"""
import hashlib, json, pathlib, sys
output, revision = pathlib.Path(sys.argv[1]), sys.argv[2]
report = output / 'build-linux-arm64'
(report / 'build').mkdir(parents=True)
archive = report / ('linux-arm64-abi127-' + revision + '-local-1.tar.gz')
archive.write_bytes(b'archive')
context = {'testedSha': revision}
(report / 'context.json').write_text(json.dumps(context))
(output / 'local-summary.json').write_text(json.dumps({'context': context, 'checks': [{'checkId': 'build', 'status': 'passed'}], 'publicationFailures': []}))
(report / 'build/build.json').write_text(json.dumps({'status': 'passed', 'archiveSha256': hashlib.sha256(sys.argv[3].encode() if len(sys.argv) == 4 else b'archive').hexdigest(), 'archiveBytes': 7, 'manifest': {'context': context, 'sourceTreeSha256': 'a' * 64}}))
"""


FAKE_REGISTRY = '''#!/usr/bin/python3 -I
import hashlib, json, os, pathlib, sys, time
root = pathlib.Path(__file__).resolve().parents[2]
pushed_file = root / 'registry.json'
pushed = json.loads(pushed_file.read_text()) if pushed_file.is_file() else {}
command = sys.argv[1:]
if command[:3] == ['buildx', 'imagetools', 'inspect']:
    anonymous = 'DOCKER_CONFIG' in os.environ
    known = pushed.get(command[-1]) or (command[-1].split('@')[-1] in pushed.values() and command[-1].split('@')[-1])
    if not known or (anonymous and (root / 'registry-private').exists()):
        sys.exit('denied')
    print(known)
elif command[:2] == ['buildx', 'build']:
    if (root / 'break-image').exists():
        sys.exit('the image does not build')
    if (root / 'slow-image').exists():
        (root / 'image.started').write_text(str(os.getpid()))
        time.sleep(30)
    stage = command[command.index('--target') + 1]
    with open(root / 'images-built', 'a') as built:
        built.write(stage + '\\n')
    for index, word in enumerate(command):
        if word == '--tag':
            pushed[command[index + 1]] = 'sha256:' + hashlib.sha256(command[command.index('--tag') + 1].encode()).hexdigest()
    pushed_file.write_text(json.dumps(pushed))
elif command[:2] == ['buildx', 'inspect']:
    sys.exit(1)
elif command[:2] not in (['buildx', 'create'], ['buildx', 'rm']):
    sys.exit('unexpected ' + ' '.join(command))
'''


class BuildPackageTest(unittest.TestCase):
    CHECKS = ['source-clean', 'git-modes', 'build', 'build-record', 'source-inputs', 'installed-dependencies', 'python-material', 'computer-images']

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name).resolve()
        self.source = self.root / 'source'
        (self.source / 'ci').mkdir(parents=True)
        (self.source / 'scripts/ci').mkdir(parents=True)
        for name in ('verify-artifact.mjs', 'source-inputs.mjs'):
            (self.source / 'scripts/ci' / name).write_text('export {};\n')
        python = {'filename': 'cpython.tar.gz', 'sha256': hashlib.sha256(b'python').hexdigest()}
        (self.source / 'ci/toolchain-lock.json').write_text(json.dumps({'python': {'version': LOCKED_PYTHON, 'artifacts': {'linux-arm64': python}}}))
        (self.source / 'package-lock.json').write_text('{}')
        (self.source / '.gitignore').write_text('node_modules\n.ci-output\n__pycache__\n')
        here = self.source / 'scripts/delivery-mode'
        shutil.copytree(HERE / 'release-package', here / 'release-package', ignore=shutil.ignore_patterns('__pycache__'))
        collector = here / COLLECTOR.relative_to(HERE)
        collector.parent.mkdir(parents=True)
        shutil.copy(COLLECTOR, collector)
        self.image = self.source / 'packages/runtime-sandbox/computer-image/Dockerfile'
        self.image.parent.mkdir(parents=True)
        self.image.write_text('FROM scratch AS computer\n')
        settings = self.source / 'scripts/operations/computers/settings.json'
        settings.parent.mkdir(parents=True)
        settings.write_text(json.dumps({'image': {'registry': 'registry.example/owner', 'repository': 'computer', 'projectRepository': 'project-computer'}}))
        git(self.source, 'init', '-q')
        git(self.source, 'add', '.')
        git(self.source, 'commit', '-q', '-m', 'the commit on main')
        self.base = git(self.source, 'rev-parse', 'HEAD')
        git(self.source, 'update-ref', 'refs/remotes/origin/main', self.base)
        (self.source / 'change.txt').write_text('change\n')
        git(self.source, 'add', '.')
        git(self.source, 'commit', '-q', '-m', 'the candidate')
        self.head = git(self.source, 'rev-parse', 'HEAD')
        (self.source / 'node_modules').mkdir()
        node = self.root / 'tools/bin/node'
        node.parent.mkdir(parents=True)
        node.write_text(FAKE_NODE)
        node.chmod(0o755)
        docker = node.with_name('docker')
        docker.write_text(FAKE_REGISTRY)
        docker.chmod(0o755)
        (self.root / 'tools/downloads').mkdir()
        (self.root / 'tools/downloads/cpython.tar.gz').write_text('python')
        (self.root / 'fake-build.py').write_text(FAKE_BUILD)
        self.package = self.root / 'made/release-package.tar'

    def tearDown(self):
        self.directory.cleanup()

    def build(self, timeout=20):
        environment = {key: value for key, value in os.environ.items() if key != 'GITHUB_ACTIONS'}
        return subprocess.run(['bash', str(self.source / 'scripts/delivery-mode/release-package/build-package.sh'), str(self.root / 'tools'), str(self.package)], capture_output=True, text=True, timeout=timeout, cwd=self.source, env=environment)

    def unpack(self, name='unpacked', *arguments):
        return subprocess.run(['/usr/bin/python3', '-I', str(HERE / 'release-package/package.py'), 'unpack', str(self.package), str(self.root / name), *arguments], capture_output=True, text=True)

    def test_one_build_makes_one_package_that_says_which_content_it_holds_and_which_checks_passed(self):
        child = self.build()
        self.assertEqual(child.returncode, 0, child.stdout + child.stderr)
        self.assertEqual([line.split()[1] for line in child.stdout.splitlines() if line.startswith('PACKAGE_BUILD_STEP ')], self.CHECKS)
        tree = git(self.source, 'rev-parse', 'HEAD^{tree}')
        unpacked = self.unpack('unpacked', '--tree', tree)
        self.assertEqual(unpacked.returncode, 0, unpacked.stderr)
        self.assertEqual([line for line in unpacked.stdout.splitlines() if line.startswith('RELEASE_PACKAGE_CHECK ')], ['RELEASE_PACKAGE_CHECK ' + check + ' passed' for check in self.CHECKS])
        manifest = json.loads((self.root / 'unpacked/package.json').read_text())
        self.assertEqual((manifest['commit'], manifest['tree'], manifest['base'], manifest['arch']), (self.head, tree, self.base, 'arm64'))
        self.assertEqual(sorted(manifest['files']), ['computer-images.json', 'context.json', 'linux-arm64-abi127-' + self.head + '-local-1.tar.gz', 'node-modules.json', 'node-modules.tar.gz', 'npm-ls.json', 'python-' + LOCKED_PYTHON + '.tar.gz', 'source-build-inputs.json', 'source.bundle'])
        self.assertEqual(git(self.source, 'status', '--porcelain'), '')

    def test_a_receiver_that_only_has_main_gets_the_commit_from_the_package(self):
        self.assertEqual(self.build().returncode, 0)
        self.assertEqual(self.unpack().returncode, 0)
        receiver = self.root / 'receiver'
        subprocess.run(['git', 'init', '-q', str(receiver)], check=True)
        git(receiver, 'fetch', '-q', str(self.source), self.base)
        git(receiver, 'fetch', '-q', str(self.root / 'unpacked/source.bundle'), 'HEAD:refs/heads/built')
        self.assertEqual(git(receiver, 'rev-parse', 'built'), self.head)

    def images_of(self, name):
        self.package.unlink(missing_ok=True)
        child = self.build()
        self.assertEqual(child.returncode, 0, child.stdout + child.stderr)
        self.assertEqual(self.unpack(name).returncode, 0)
        return json.loads((self.root / name / 'computer-images.json').read_text()), [line.split()[1:3] for line in child.stdout.splitlines() if line.startswith('COMPUTER_IMAGE ')]

    def test_the_computer_images_are_made_once_and_made_again_only_when_their_content_changes(self):
        first, how = self.images_of('first')
        self.assertEqual(how, [['made', 'computer'], ['made', 'project']])
        self.assertRegex(first['computer'], '^registry\\.example/owner/computer@sha256:[0-9a-f]{64}$')
        self.assertRegex(first['project'], '^registry\\.example/owner/project-computer@sha256:[0-9a-f]{64}$')
        (self.source / 'change.txt').write_text('another change of the program\n')
        git(self.source, 'commit', '-q', '-a', '-m', 'the program only')
        second, how = self.images_of('second')
        self.assertEqual(how, [['reused', 'computer'], ['reused', 'project']])
        self.assertEqual(second, first)
        self.image.write_text('FROM scratch AS computer\nRUN true\n')
        git(self.source, 'commit', '-q', '-a', '-m', 'the image')
        third, how = self.images_of('third')
        self.assertEqual(how, [['made', 'computer'], ['made', 'project']])
        self.assertNotEqual(third['computer'], first['computer'])

    def test_images_that_do_not_build_or_need_an_account_to_fetch_make_no_package(self):
        for name in ('break-image', 'registry-private'):
            (self.root / name).write_text('')
            self.refused('COMPUTER_IMAGES_FAILED', 4)
            (self.root / name).unlink()

    def refused(self, code, exit):
        child = self.build(timeout=15)
        self.assertIn('PACKAGE_BUILD_FAILED ' + code, child.stderr)
        self.assertEqual(child.returncode, exit)
        self.assertFalse(self.package.exists())

    def test_a_checkout_with_changes_makes_no_package(self):
        (self.source / 'change.txt').write_text('not committed\n')
        self.refused('SOURCE_DIRTY', 3)

    def test_a_build_whose_archive_is_not_the_recorded_one_makes_no_package(self):
        (self.root / 'other-build').write_text('')
        self.refused('BUILD_RECORD_MISMATCH', 8)

    def test_another_python_than_the_locked_one_makes_no_package(self):
        (self.root / 'tools/downloads/cpython.tar.gz').write_text('another python')
        self.refused('PYTHON_MATERIAL_DIGEST', 4)

    def test_a_failed_packing_of_the_dependencies_fails_the_whole_build(self):
        (self.root / 'break-collect').write_text('')
        self.refused('COLLECT_FAILED', 4)

    def test_a_failed_build_stops_the_packing_that_runs_beside_it(self):
        for name in ('break-build', 'slow-collect'):
            (self.root / name).write_text('')
        self.refused('BUILD_NOT_PASSED', 8)
        packing = (self.root / 'collect.started').read_text().strip()
        self.assertFalse(Path('/proc/' + packing).exists())

    def test_a_failed_build_stops_the_image_being_built_beside_it(self):
        for name in ('break-build', 'slow-image'):
            (self.root / name).write_text('')
        self.refused('BUILD_NOT_PASSED', 8)
        building = (self.root / 'image.started').read_text()
        self.assertFalse(Path('/proc/' + building).exists())


class GitModesTest(unittest.TestCase):
    def test_modes_git_records_are_put_back_and_only_what_cannot_be_put_back_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            git(root, 'init', '-q')
            for name, mode in (('run.sh', 0o755), ('说明.txt', 0o644)):
                (root / name).write_text(name)
                (root / name).chmod(mode)
            git(root, 'add', '.')
            command = ['/usr/bin/python3', '-I', str(HERE / 'release-package/git_modes.py'), str(root)]
            kept = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual((kept.returncode, kept.stdout), (0, 'GIT_MODES_OK files=2 fixed=0\n'))
            (root / 'run.sh').chmod(0o777)
            (root / '说明.txt').chmod(0o600)
            put_back = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual((put_back.returncode, put_back.stdout), (0, 'GIT_MODES_OK files=2 fixed=2\n'))
            self.assertEqual([(root / name).stat().st_mode & 0o777 for name in ('run.sh', '说明.txt')], [0o755, 0o644])

    def test_a_tree_without_tracked_files_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            git(Path(directory), 'init', '-q')
            child = subprocess.run(['/usr/bin/python3', '-I', str(HERE / 'release-package/git_modes.py'), directory], capture_output=True, text=True)
            self.assertEqual(child.returncode, 3)


class ReceivedPackageTest(unittest.TestCase):
    TREE, COMMIT = 'c' * 40, 'a' * 40

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.files = {name: name.encode() for name in ('computer-images.json', 'context.json', 'node-modules.json', 'node-modules.tar.gz', 'npm-ls.json', 'source-build-inputs.json', 'source.bundle', 'python-3.12.1.tar.gz', 'linux-arm64-abi127-' + self.COMMIT + '-0.1.0-1.tar.gz')}
        self.manifest = {'schemaVersion': 1, 'commit': self.COMMIT, 'tree': self.TREE, 'base': 'b' * 40, 'arch': 'arm64', 'checks': list(BuildPackageTest.CHECKS), 'files': {name: {'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)} for name, data in self.files.items()}}

    def tearDown(self):
        self.directory.cleanup()

    def send(self, members=None, cut=None):
        package = io.BytesIO()
        with tarfile.open(fileobj=package, mode='w') as archive:
            for name, data in members or [('package.json', json.dumps(self.manifest).encode()), *self.files.items()]:
                member = tarfile.TarInfo(name)
                member.size = len(data)
                archive.addfile(member, io.BytesIO(data))
        return subprocess.run(['/usr/bin/python3', '-I', str(HERE / 'release-package/package.py'), 'unpack', '-', str(self.root / 'received'), '--tree', self.TREE], input=package.getvalue()[:cut], capture_output=True)

    def refused(self, code, **how):
        child = self.send(**how)
        self.assertEqual(child.returncode, 1, child.stderr)
        self.assertIn('RELEASE_PACKAGE_REFUSED ' + code, child.stderr.decode())
        self.assertEqual(child.stdout, b'')
        self.assertEqual(list(self.root.iterdir()), [])

    def test_a_whole_package_is_unpacked_with_every_file_as_listed(self):
        child = self.send()
        self.assertEqual(child.returncode, 0, child.stderr)
        self.assertEqual({path.name: path.read_bytes() for path in (self.root / 'received').iterdir() if path.name != 'package.json'}, self.files)

    def test_a_package_cut_off_on_the_way_is_refused(self):
        self.refused('PACKAGE_UNREADABLE', cut=6000)

    def test_a_file_changed_on_the_way_is_refused(self):
        self.files['context.json'] = b'context.jsoX'
        self.refused('PACKAGE_FILE_DIGEST_DIFFERENT context.json')

    def test_a_file_that_is_missing_or_unlisted_is_refused(self):
        listed = [('package.json', json.dumps(self.manifest).encode()), *self.files.items()]
        self.refused('PACKAGE_FILE_MISSING', members=listed[:-1])
        self.refused('PACKAGE_FILE_UNLISTED', members=[*listed, ('extra.sh', b'x')])

    def test_a_name_that_leaves_the_directory_is_refused(self):
        self.refused('PACKAGE_MEMBER_UNSAFE', members=[('package.json', json.dumps(self.manifest).encode()), ('../outside', b'x')])

    def test_a_package_that_skipped_a_check_is_refused(self):
        self.manifest['checks'].remove('source-inputs')
        self.refused('PACKAGE_CHECKS_INCOMPLETE source-inputs')

    def test_a_package_of_other_content_is_refused(self):
        self.manifest['tree'] = 'd' * 40
        self.refused('PACKAGE_OTHER_CONTENT')


if __name__ == '__main__':
    unittest.main()
