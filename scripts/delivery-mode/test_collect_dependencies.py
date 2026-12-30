import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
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
  *local.mjs*)
    echo build-started > "$root/build.started"
    for _ in $(seq 100); do [[ -e "$root/collect.started" ]] && break; sleep 0.05; done
    [[ -e "$root/collect.started" ]] || { echo "dependencies were not being packed while the build ran" >&2; exit 9; }
    [[ ! -e "$root/break-build" ]] || exit 1
    output="${@: -1}"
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
(report / 'build/build.json').write_text(json.dumps({'status': 'passed', 'archiveSha256': hashlib.sha256(b'archive').hexdigest(), 'archiveBytes': 7, 'manifest': {'context': context, 'sourceTreeSha256': 'a' * 64}}))
"""


class BuildCandidateTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name).resolve()
        self.source = self.root / 'source'
        (self.source / 'ci').mkdir(parents=True)
        (self.source / 'scripts/ci').mkdir(parents=True)
        for name in ('verify-artifact.mjs', 'source-inputs.mjs'):
            (self.source / 'scripts/ci' / name).write_text('export {};\n')
        (self.source / 'ci/toolchain-lock.json').write_text(json.dumps({'python': {'version': LOCKED_PYTHON}}))
        (self.source / 'package-lock.json').write_text('{}')
        (self.source / '.gitignore').write_text('node_modules\n.ci-output\n')
        git(self.source, 'init', '-q')
        git(self.source, 'add', '.')
        git(self.source, 'commit', '-q', '-m', 'probe')
        self.head = git(self.source, 'rev-parse', 'HEAD')
        git(self.source, 'bundle', 'create', '-q', str(self.root / 'source.bundle'), 'HEAD')
        (self.source / 'node_modules').mkdir()
        (self.source / '.ci-output').mkdir()
        (self.source / '.ci-output/installed-package-lock.sha256').write_text(hashlib.sha256(b'{}').hexdigest())
        scripts = self.root / 'scripts'
        shutil.copytree(HERE / 'hermes', scripts)
        shutil.copy(COLLECTOR, scripts / COLLECTOR.name)
        node = self.root / 'tools/bin/node'
        node.parent.mkdir(parents=True)
        node.write_text(FAKE_NODE)
        node.chmod(0o755)
        (self.root / 'fake-build.py').write_text(FAKE_BUILD)
        (self.root / 'python.tar.gz').write_text('python')
        (self.root / 'evidence').mkdir()
        settings = json.loads((HERE / 'hermes/builder-arm64.json').read_text())
        settings.update(hostname=os.uname().nodename, workRoot=str(self.root / 'work'), lockFile=str(self.root / 'builder.lock'), source=str(self.source), evidenceRoot=str(self.root / 'evidence'), tools=str(self.root / 'tools'), browsers=str(self.root / 'browsers'), pythonMaterial=str(self.root / 'python.tar.gz'))
        (scripts / 'builder.json').write_text(json.dumps(settings))
        self.script = scripts / 'build-candidate.sh'
        self.work = self.root / 'work/run-1'

    def tearDown(self):
        self.directory.cleanup()

    def build(self, timeout=20):
        return subprocess.run(['bash', str(self.script), str(self.root / 'source.bundle'), self.head, 'run-1'], capture_output=True, text=True, timeout=timeout)

    def test_the_dependencies_are_packed_while_the_build_runs_and_every_part_reports_its_time(self):
        child = self.build()
        self.assertEqual(child.returncode, 0, child.stderr + (self.work / 'build.log').read_text())
        self.assertEqual(sorted(path.name for path in (self.work / 'materials').iterdir()), ['context.json', 'linux-arm64-abi127-' + self.head + '-local-1.tar.gz', 'node-modules.json', 'node-modules.tar.gz', 'npm-ls.json', 'python-' + LOCKED_PYTHON + '.tar.gz', 'source-build-inputs.json'])
        steps = [line.split()[1] for line in (self.work / 'summary').read_text().splitlines() if line.startswith('BUILD_STEP ')]
        self.assertEqual(steps, ['dependencies', 'build', 'source-inputs', 'installed-dependencies-in-parallel', 'waited-for-dependencies', 'materials'])

    def test_a_failed_packing_fails_the_whole_build(self):
        (self.root / 'break-collect').write_text('')
        child = self.build()
        self.assertEqual(child.returncode, 4)
        self.assertIn('HERMES_BUILD_FAILED COLLECT_FAILED', child.stderr)

    def test_a_failed_build_stops_the_packing_and_leaves_the_builder_free(self):
        for name in ('break-build', 'slow-collect'):
            (self.root / name).write_text('')
        child = self.build(timeout=15)
        self.assertEqual(child.returncode, 8)
        self.assertEqual(subprocess.run(['flock', '-n', str(self.root / 'builder.lock'), 'true']).returncode, 0)
        packing = (self.root / 'collect.started').read_text().strip()
        self.assertFalse(Path('/proc/' + packing).exists())


if __name__ == '__main__':
    unittest.main()
