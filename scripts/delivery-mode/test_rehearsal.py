import importlib.util
import json
import re
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
REHEARSAL = HERE / 'rehearsal'


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, REHEARSAL / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


expect = load('rehearsal_expect', 'expect.py')
TEMPLATE = HERE / 'packet-template/maintenance/production-shape-config-template.json'
INSTANCE = HERE / 'instances/andy-production.json'


def key_facts(path):
    return subprocess.run(['openssl', 'pkey', '-in', str(path), '-noout', '-text'], check=True, capture_output=True, text=True).stdout


def workflow_jobs():
    text = (REPO / '.github/workflows/deploy-rehearsal.yml').read_text()
    replay = text[text.index('\n  replay:\n'):text.index('\n  rehearse:\n')]
    rehearse = text[text.index('\n  rehearse:\n'):]
    return replay, rehearse


def result_line(stopped_at, code):
    return 'DEPLOY_RESULT ' + json.dumps({'result': 'failed' if stopped_at else 'passed', 'stoppedAt': stopped_at, 'exit': code, 'log': '/x'})


class SeedTest(unittest.TestCase):
    def test_every_secret_the_config_and_its_deploy_targets_name_gets_a_file(self):
        with tempfile.TemporaryDirectory() as work:
            seed = Path(work) / 'seed'
            subprocess.run([sys.executable, '-I', str(REHEARSAL / 'make-seed.py'), str(TEMPLATE), str(INSTANCE), str(seed)], check=True, capture_output=True)
            config = json.loads((seed / 'etc/himawari/config.json').read_text())
            secrets = seed / config['stateRoot'].lstrip('/') / 'secrets'
            names = {path.name for path in secrets.iterdir()}
            wanted = {entry['ref'] + '.' + entry['version'] for entry in config['secretReferences']}
            targets = json.loads(INSTANCE.read_text())['configTargets']
            wanted |= {connection['clientSecret']['ref'] + '.' + connection['clientSecret']['version'] for connection in targets['appConnections']}
            wanted |= {targets[key]['secret']['ref'] + '.' + targets[key]['secret']['version'] for key in ('applePush', 'projectsGithub')}
            self.assertEqual(names, wanted)
            self.assertTrue(all(len((secrets / name).read_text()) == 64 for name in names))

    def test_model_descriptors_are_not_mistaken_for_secrets(self):
        with tempfile.TemporaryDirectory() as work:
            template = Path(work) / 'config.json'
            instance = Path(work) / 'instance.json'
            template.write_text(json.dumps({'stateRoot': '/var/lib/x', 'modelDescriptors': [{'ref': 'model-a', 'version': 'v9', 'secretRef': 'gateway'}], 'secretReferences': [{'ref': 'gateway', 'version': 'v1', 'purpose': 'model-provider', 'scope': 's'}]}))
            instance.write_text(json.dumps({'configTargets': {}}))
            seed = Path(work) / 'seed'
            subprocess.run([sys.executable, '-I', str(REHEARSAL / 'make-seed.py'), str(template), str(instance), str(seed)], check=True, capture_output=True)
            self.assertEqual(sorted(path.name for path in (seed / 'var/lib/x/secrets').iterdir()), ['gateway.v1'])


    def test_I120_a_seed_for_a_release_behind_the_door_listens_on_the_doors_socket_as_production_does(self):
        with tempfile.TemporaryDirectory() as work:
            seed = Path(work) / 'seed'
            subprocess.run([sys.executable, '-I', str(REHEARSAL / 'make-seed.py'), str(TEMPLATE), str(INSTANCE), str(seed)], check=True, capture_output=True)
            config = json.loads((seed / 'etc/himawari/config.json').read_text())
            self.assertEqual(config['http']['listenSocketPath'], json.loads(INSTANCE.read_text())['door']['socket'])
            self.assertNotIn('listenPort', config['http'])
            self.assertNotIn('listenHost', config['http'])
            self.assertEqual(Path(config['runtimeDirectory']).parent, Path(config['stateRoot']) / 'runtime')

    def test_a_seed_for_a_release_without_a_door_keeps_its_port(self):
        with tempfile.TemporaryDirectory() as work:
            instance = Path(work) / 'instance.json'
            instance.write_text(json.dumps({key: value for key, value in json.loads(INSTANCE.read_text()).items() if key != 'door'}))
            seed = Path(work) / 'seed'
            subprocess.run([sys.executable, '-I', str(REHEARSAL / 'make-seed.py'), str(TEMPLATE), str(instance), str(seed)], check=True, capture_output=True)
            config = json.loads((seed / 'etc/himawari/config.json').read_text())
            self.assertEqual(config['http']['listenPort'], json.loads(TEMPLATE.read_text())['http']['listenPort'])
            self.assertEqual(config['runtimeDirectory'], json.loads(TEMPLATE.read_text())['runtimeDirectory'])


class ExpectTest(unittest.TestCase):
    def test_the_seed_carries_the_public_fetch_route_every_deploy_packet_reads(self):
        for coding in ({'hostId': 'himawari-prod-host'}, {'hostId': 'himawari-prod-host', 'workerInstanceId': 'execution-worker:himawari-prod-deployment'}):
            with self.subTest(coding=coding), tempfile.TemporaryDirectory() as directory:
                template = Path(directory) / 'template.json'
                template.write_text(json.dumps({'stateRoot': '/var/lib/himawari/state', 'runPolicy': {'coding': coding}}))
                instance = Path(directory) / 'instance.json'
                instance.write_text(json.dumps({'configTargets': {'publicFetchMaximumBytes': 102400}}))
                seed = Path(directory) / 'seed'
                subprocess.run([sys.executable, '-I', str(REHEARSAL / 'make-seed.py'), str(template), str(instance), str(seed)], check=True, capture_output=True)
                route = json.loads((seed / 'etc/himawari/config.json').read_text())['runPolicy']['publicFetch']
                self.assertEqual(route['maximumBytes'], 102400)
                self.assertEqual(route['scopeSource'], 'private_temp')
                self.assertEqual({name: value for name, value in route.items() if name in ('hostId', 'workerInstanceId')}, coding)

    def test_the_seed_carries_what_earlier_deploys_added_to_the_run_policy(self):
        with tempfile.TemporaryDirectory() as directory:
            seed = Path(directory) / 'seed'
            subprocess.run([sys.executable, '-I', str(REHEARSAL / 'make-seed.py'), str(TEMPLATE), str(INSTANCE), str(seed), str(REHEARSAL.parent / 'make-packet.py')], check=True, capture_output=True)
            config = json.loads((seed / 'etc/himawari/config.json').read_text())
            self.assertTrue(config['runPolicy']['userComputers']['socketPath'].startswith('/'))
            speech_model = json.loads(INSTANCE.read_text())['configTargets']['speech']['magpieModelRef']
            primary = next(descriptor for descriptor in config['modelDescriptors'] if descriptor['ref'] == speech_model)
            self.assertEqual(primary['provider'], 'magpie')
            self.assertTrue(primary['baseUrl'].startswith('http://127.0.0.1:'))
            self.assertNotIn('providerRouting', primary)
            names = {path.name for path in (seed / config['stateRoot'].lstrip('/') / 'secrets').iterdir()}
            for reference in config['secretReferences']:
                self.assertIn(reference['ref'] + '.' + reference['version'], names)
            for reference in config['secretReferences']:
                if reference.get('purpose') == 'apple-push':
                    pem = (seed / config['stateRoot'].lstrip('/') / 'secrets' / (reference['ref'] + '.' + reference['version'])).read_text()
                    self.assertTrue(pem.startswith('-----BEGIN PRIVATE KEY-----'))

    def test_I261228_9cto_the_seed_is_made_from_only_what_the_rehearsal_unpacks_of_the_old_release(self):
        unpacked = re.search(r'archive "\$old" (.+?) \|', (REHEARSAL / 'rehearse.sh').read_text()).group(1).split()
        with tempfile.TemporaryDirectory() as directory:
            old = Path(directory) / 'old'
            for part in unpacked:
                shutil.copytree(REPO / part, old / part, ignore=shutil.ignore_patterns('node_modules', 'dist', '__pycache__'))
            delivery = old / 'scripts/delivery-mode'
            seed = Path(directory) / 'seed'
            made = subprocess.run([sys.executable, '-I', str(REHEARSAL / 'make-seed.py'), str(delivery / 'packet-template/maintenance/production-shape-config-template.json'), str(delivery / 'instances/andy-production.json'), str(seed), str(delivery / 'make-packet.py')], capture_output=True, text=True)
            self.assertEqual(made.returncode, 0, made.stderr)
            self.assertIn('recallPick', json.loads((seed / 'etc/himawari/config.json').read_text())['runPolicy']['judgments'])

    def test_the_seed_leaves_out_the_fields_earlier_deploys_already_removed_from_production(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            stale = json.loads(TEMPLATE.read_text())
            stale['runPolicy']['ownerIntentCheck'] = {'enabled': True}
            template = root / 'template.json'
            template.write_text(json.dumps(stale))
            seed = root / 'seed'
            made = subprocess.run([sys.executable, '-I', str(REHEARSAL / 'make-seed.py'), str(template), str(INSTANCE), str(seed), str(REHEARSAL.parent / 'make-packet.py')], check=True, capture_output=True, text=True)
            config = json.loads((seed / 'etc/himawari/config.json').read_text())
            self.assertNotIn('ownerIntentCheck', config['runPolicy'])
            self.assertEqual(config['runPolicy']['coding']['hostId'], stale['runPolicy']['coding']['hostId'])
            self.assertIn('REHEARSAL_SEED_RETIRED runPolicy.ownerIntentCheck\n', made.stdout)

    def test_the_seed_passes_an_earlier_packet_only_the_targets_it_knew(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            earlier = root / 'make-packet.py'
            earlier.write_text('import json\ndef run_policy_target(target, app_connections=None):\n    return json.dumps({"kept": app_connections})\ndef secret_references_target(app_connections):\n    return "[]"\n')
            instance = json.loads(INSTANCE.read_text())
            instance['configTargets']['projectsGithub'] = {'appId': '7', 'secret': {'ref': 'projects-github', 'version': 'v1'}}
            changed = root / 'instance.json'
            changed.write_text(json.dumps(instance))
            seed = root / 'seed'
            subprocess.run([sys.executable, '-I', str(REHEARSAL / 'make-seed.py'), str(TEMPLATE), str(changed), str(seed), str(earlier)], check=True, capture_output=True)
            config = json.loads((seed / 'etc/himawari/config.json').read_text())
            self.assertEqual(config['runPolicy']['kept'], instance['configTargets']['appConnections'])
            again = root / 'again'
            subprocess.run([sys.executable, '-I', str(REHEARSAL / 'make-seed.py'), str(TEMPLATE), str(changed), str(again), str(REHEARSAL.parent / 'make-packet.py')], check=True, capture_output=True)
            config = json.loads((again / 'etc/himawari/config.json').read_text())
            self.assertEqual(config['runPolicy']['projectsGithub'], {'secretRef': 'projects-github', 'appId': '7'})
            key = again / config['stateRoot'].lstrip('/') / 'secrets/projects-github.v1'
            self.assertIn('modulus', key_facts(key))

    def test_the_seed_holds_the_secrets_the_new_version_will_ask_for(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            shutil.copytree(REPO / 'scripts', root / 'new/scripts')
            instance = json.loads(INSTANCE.read_text())
            instance['configTargets']['projectsGithub'] = {'appId': '7', 'secret': {'ref': 'projects-github', 'version': 'v1'}}
            instance['configTargets']['judgments']['lookAllowed'] = {'modelRef': 'magpie:jev/jev-1.16', 'minConfidence': 800, 'timeoutMs': 15000}
            instance['configTargets']['pictureMaker'] = {'company': 'Meta', 'baseUrl': 'https://api.meta.ai/v1', 'secret': {'ref': 'picture-maker', 'version': 'v1'}, 'model': 'muse-image-2.0', 'size': '1024x1024', 'timeoutMs': 120000, 'usdMicrosPerPicture': 10000, 'mostUsdCentsAMonth': 200}
            (root / 'new/scripts/delivery-mode/instances/andy-production.json').write_text(json.dumps(instance))
            del instance['configTargets']['projectsGithub']
            del instance['configTargets']['pictureMaker']
            old = root / 'old.json'
            old.write_text(json.dumps(instance))
            seed = root / 'seed'
            subprocess.run([sys.executable, '-I', str(root / 'new/scripts/delivery-mode/rehearsal/make-seed.py'), str(TEMPLATE), str(old), str(seed), str(REHEARSAL.parent / 'make-packet.py')], check=True, capture_output=True)
            config = json.loads((seed / 'etc/himawari/config.json').read_text())
            self.assertNotIn('projects-github', [reference['ref'] for reference in config['secretReferences']])
            key = seed / config['stateRoot'].lstrip('/') / 'secrets/projects-github.v1'
            self.assertIn('modulus', key_facts(key))
            self.assertTrue((key.parent / 'picture-maker.v1').read_text())

    def test_the_magpie_catalog_lists_every_magpie_model_of_the_seed(self):
        import socket
        import time
        import urllib.request
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / 'config.json'
            config.write_text(json.dumps({'modelDescriptors': [
                {'ref': 'deepseek-primary', 'role': 'primary', 'provider': 'magpie', 'model': 'deepseek/deepseek-v4.1-flash', 'contextWindow': 1000000, 'maxTokens': 32768, 'input': ['text'], 'reasoning': True, 'baseUrl': 'http://127.0.0.1:8317/v1'},
                {'ref': 'local-embedding', 'role': 'embedding', 'provider': 'local-onnx', 'model': 'jina'},
            ]}))
            held = self.enterContext(socket.socket())
            held.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            held.bind(('127.0.0.1', 0))
            port = held.getsockname()[1]
            server = subprocess.Popen([sys.executable, '-I', str(REHEARSAL / 'magpie-catalog.py'), str(config), str(port)])
            try:
                for _ in range(50):
                    try:
                        request = urllib.request.Request(f'http://127.0.0.1:{port}/v1/models', headers={'authorization': 'Bearer key'})
                        body = json.loads(urllib.request.urlopen(request, timeout=1).read())
                        break
                    except OSError:
                        time.sleep(0.1)
                self.assertEqual([entry['id'] for entry in body['data']], ['deepseek/deepseek-v4.1-flash'])
                self.assertEqual(body['data'][0]['context_window'], 1000000)
                self.assertEqual(body['data'][0]['max_output_tokens'], 32768)
            finally:
                server.terminate()
                server.wait()

    def test_a_replayed_failure_must_stop_at_the_same_step_with_the_same_error(self):
        text = '\n'.join(['DEPLOY_STEP_START S7_SWITCH_START', "KeyError: 'ExecStartPre'", result_line('S7_SWITCH_START', 1)])
        self.assertIsNone(expect.verdict(text, 4, 'S7_SWITCH_START', 'KeyError'))

    def test_stopping_at_another_step_is_not_the_same_failure(self):
        text = '\n'.join(['invalid mount config', result_line('S6_COMPUTER_CHECK', 1)])
        self.assertIn('REHEARSAL_STOPPED_ELSEWHERE', expect.verdict(text, 4, 'S7_SWITCH_START', 'KeyError'))

    def test_the_same_step_without_the_same_error_is_not_the_same_failure(self):
        text = result_line('S7_SWITCH_START', 1)
        self.assertIn('REHEARSAL_EVIDENCE_MISSING', expect.verdict(text, 4, 'S7_SWITCH_START', 'KeyError'))

    def test_a_deploy_refused_before_any_step_is_not_a_replayed_failure(self):
        self.assertIn('REHEARSAL_EXPECTED_STOP_BUT_NO_DEPLOY_RESULT', expect.verdict('CI_DEPLOY_REFUSED PREPARE_FAILED', 3, 'S6_COMPUTER_CHECK', ''))

    def test_the_new_release_must_pass_with_exit_zero(self):
        self.assertIsNone(expect.verdict(result_line('', 0), 0, 'passed', ''))
        self.assertIn('REHEARSAL_EXPECTED_PASS', expect.verdict(result_line('S7_SWITCH_START', 1), 4, 'passed', ''))


    def test_I261213_2367_a_backup_during_the_deploy_fails_it_wherever_it_stopped(self):
        text = '\n'.join([result_line('', 0), 'REHEARSAL_BACKUP_DURING_DEPLOY count=9 window=03:21:12-03:22:15'])
        self.assertIsNone(expect.verdict(text, 86, 'any', 'REHEARSAL_BACKUP_DURING_DEPLOY'))
        self.assertIn('REHEARSAL_EXPECTED_FAILURE', expect.verdict(result_line('', 0), 0, 'any', 'REHEARSAL_BACKUP_DURING_DEPLOY'))
        self.assertIn('REHEARSAL_EVIDENCE_MISSING', expect.verdict(result_line('S7_CONFIG_APPLY', 1), 4, 'any', 'REHEARSAL_BACKUP_DURING_DEPLOY'))


class ReplayListTest(unittest.TestCase):
    def test_each_replayed_failure_names_a_recorded_incident(self):
        replay = json.loads((REHEARSAL / 'replay.json').read_text())
        self.assertRegex(replay['old'], r'^[0-9a-f]{40}$')
        self.assertTrue(replay['deploys'])
        for deploy in replay['deploys']:
            self.assertTrue((REPO / 'docs/incidents' / (deploy['incident'] + '.md')).is_file(), deploy)
            if deploy.get('backupStorm'):
                self.assertEqual((deploy['stoppedAt'], deploy['evidence']), ('any', 'REHEARSAL_BACKUP_DURING_DEPLOY'))
            else:
                self.assertRegex(deploy['stoppedAt'], r'^S[0-9]_[A-Z0-9_]+$')
            self.assertTrue(deploy['evidence'])

    def test_I261213_2367_the_deploy_that_took_production_down_is_replayed_with_backups_firing(self):
        replay = json.loads((REHEARSAL / 'replay.json').read_text())
        stormy = [deploy for deploy in replay['deploys'] if deploy.get('backupStorm')]
        self.assertEqual([(deploy['commit'], deploy['incident']) for deploy in stormy], [('2df0e781f', 'I-261213-2367')])
        self.assertIs(replay['deploys'][-1], stormy[-1])

    def test_changing_the_rehearsal_reruns_the_replay(self):
        table = json.loads((REPO / 'ci/deploy-rehearsal-paths.json').read_text())
        self.assertIn('scripts/delivery-mode/rehearsal/**', table['replay'])
        replay, _ = workflow_jobs()
        self.assertIn("if: ${{ needs.scope.outputs.replay == '1' }}", replay)
        self.assertIn('rehearsal/replay.json)"', replay)
        self.assertIn('rehearse.sh deploy "$commit"', replay)

    def test_run_49727224318_the_new_commit_starts_from_the_release_production_runs_not_from_the_replayed_one(self):
        _, rehearse = workflow_jobs()
        self.assertNotIn('replay.json', rehearse)
        self.assertIn('old="$(git rev-parse HEAD^1)"', rehearse)
        self.assertIn('rehearse.sh deploy "$NEW"', rehearse)

    def test_a_failed_or_cancelled_replay_fails_the_required_rehearsal_check(self):
        _, rehearse = workflow_jobs()
        self.assertIn('needs: [scope, replay]', rehearse)
        self.assertIn('REPLAY_RESULT: ${{ needs.replay.result }}', rehearse)
        self.assertIn('success|skipped) ;;', rehearse)
        self.assertLess(rehearse.index('REHEARSAL_REPLAY_NOT_PASSED'), rehearse.index('actions/checkout'))


class LastDeployCheckoutTest(unittest.TestCase):
    MARKER = '.ci-output/installed-package-lock.sha256'

    def leave(self, work, marker, writable=False):
        built, builder, deploy, origin = (work / name for name in ('src', 'packet-builder', 'deploy', 'origin.git'))
        environment = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'HOME': str(work), 'GIT_CONFIG_NOSYSTEM': '1'}
        subprocess.run(['git', 'init', '--quiet', '--bare', str(origin)], check=True, env=environment)
        for package in ('node_modules/zod', 'packages/platform-node/node_modules/zod'):
            (built / package).mkdir(parents=True)
            (built / package / 'package.json').write_text(package)
        if writable:
            for place in ('.', 'packages', 'packages/platform-node'):
                (built / place).chmod(0o777)
        if marker:
            (built / self.MARKER).parent.mkdir()
            (built / self.MARKER).write_text('locked\n')
        builder.mkdir()
        script = (REHEARSAL / 'rehearse.sh').read_text()
        start = script.index('leave_checkouts_of_the_last_deploy() {')
        function = script[start:script.index('\n}\n', start) + 3]
        unowned = 'install() { local words=(); while (($#)); do case "$1" in -o|-g) shift 2;; *) words+=("$1"); shift;; esac; done; command install "${words[@]}"; }\n'
        refuse = 'refuse() { echo "REFUSED $*"; exit 1; }\n'
        done = subprocess.run(
            ['bash', '-uo', 'pipefail', '-c', unowned + refuse + function + 'leave_checkouts_of_the_last_deploy "$built" "$builder"'],
            capture_output=True, text=True, env={**environment, 'built': str(built), 'builder': str(builder), 'deploy_base': str(deploy), 'origin': str(origin)})
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        return done.stdout, builder, deploy / 'checkout'

    def test_both_places_a_deploy_installs_into_already_have_what_the_old_release_installed(self):
        with tempfile.TemporaryDirectory() as work:
            said, *places = self.leave(Path(work), marker=True)
            self.assertIn('REHEARSAL_OLD_CHECKOUT ', said)
            for place in places:
                self.assertEqual((place / self.MARKER).read_text(), 'locked\n')
                for package in ('node_modules/zod', 'packages/platform-node/node_modules/zod'):
                    self.assertEqual((place / package / 'package.json').read_text(), package)

    def test_run_51411676616_the_deploy_checkout_does_not_take_over_who_may_write_where_the_old_release_was_built(self):
        with tempfile.TemporaryDirectory() as work:
            _, _, checkout = self.leave(Path(work), marker=True, writable=True)
            for place in ('.', 'packages', 'packages/platform-node'):
                self.assertEqual((checkout / place).stat().st_mode & 0o022, 0, place)

    def test_an_old_release_that_does_not_record_its_install_leaves_the_deploy_to_install(self):
        with tempfile.TemporaryDirectory() as work:
            said, builder, checkout = self.leave(Path(work), marker=False)
            self.assertIn('REHEARSAL_OLD_CHECKOUT_COLD', said)
            self.assertEqual(list(builder.iterdir()), [])
            self.assertFalse(checkout.exists())

    def test_run_51406540979_only_an_old_release_from_before_packages_leaves_installed_dependencies_behind(self):
        script = (REHEARSAL / 'rehearse.sh').read_text()
        step = script[script.index('    step last-checkout\n'):script.index('    step computers\n')]
        before, packaged = step.split('    else\n')
        self.assertIn('if [[ -z "$old_package" ]]; then\n      leave_checkouts_of_the_last_deploy "$installed_from" /home/himawari-build/packet-builder/source\n', before)
        self.assertNotIn('node_modules', packaged)
        self.assertIn('installed_from=/home/himawari-build/src\n', script)


class CheckInventoryTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.inventory = {'retired': [], 'checks': [
            {'id': 'runs', 'log': 'host.log', 'what': '能起来', 'line': '^HOST_READY '},
            {'id': 'answers', 'log': 'deploy.log', 'what': '一直有人答', 'line': '^PROBE down=0 ', 'times': 2},
        ]}
        (self.root / 'logs').mkdir()
        self.logs({'host.log': 'HOST_READY commit=1\n', 'deploy.log': 'PROBE down=0 a\nother\nPROBE down=0 b\n'})

    def tearDown(self):
        self.directory.cleanup()

    def logs(self, files):
        for name, text in files.items():
            (self.root / 'logs' / name).write_text(text)

    def check(self, before=None, way='packet'):
        (self.root / 'checks.json').write_text(json.dumps(self.inventory, ensure_ascii=False))
        command = ['/usr/bin/python3', '-I', str(REHEARSAL / 'check_inventory.py'), str(self.root / 'checks.json'), way, str(self.root / 'logs')]
        if before is not None:
            (self.root / 'before.json').write_text(before)
            command.append(str(self.root / 'before.json'))
        child = subprocess.run(command, capture_output=True, text=True)
        return child.returncode, child.stdout

    def test_every_check_with_its_result_line_passes(self):
        self.assertEqual(self.check(), (0, 'REHEARSAL_CHECKS_PRESENT 2/2\n'))

    def test_a_check_that_left_no_result_line_fails_and_is_named(self):
        self.logs({'deploy.log': 'PROBE down=0 a\nPROBE down=3 b\n'})
        code, said = self.check()
        self.assertEqual(code, 1)
        self.assertIn('REHEARSAL_CHECK_MISSING answers (一直有人答): deploy.log has 1 of 2 lines', said)
        self.assertNotIn('REHEARSAL_CHECKS_PRESENT', said)

    def test_a_missing_log_fails_every_check_it_should_hold(self):
        (self.root / 'logs/host.log').unlink()
        code, said = self.check()
        self.assertEqual(code, 1)
        self.assertIn('REHEARSAL_CHECK_MISSING runs ', said)

    def test_a_check_the_old_release_had_cannot_vanish_without_a_reason(self):
        before = json.dumps(self.inventory)
        dropped = self.inventory['checks'].pop()
        self.assertIn('REHEARSAL_CHECK_DROPPED answers ', self.check(before)[1])
        self.inventory['retired'] = [{'id': dropped['id'], 'why': ' '}]
        self.assertEqual(self.check(before)[0], 1)
        self.inventory['retired'] = [{'id': dropped['id'], 'why': '这个入口已经删了'}]
        self.assertEqual(self.check(before)[0], 0)

    def test_adr_0447_a_check_of_one_way_to_deploy_is_not_asked_of_the_other(self):
        self.inventory['checks'].append({'id': 'pointer', 'log': 'deploy.log', 'what': '换了指向', 'line': '^POINTER ', 'way': 'folder'})
        self.assertEqual(self.check(), (0, 'REHEARSAL_CHECKS_PRESENT 2/2\n'))
        self.assertIn('REHEARSAL_CHECK_MISSING pointer ', self.check(way='folder')[1])
        self.logs({'deploy.log': 'PROBE down=0 a\nPROBE down=0 b\nPOINTER new\n'})
        self.assertEqual(self.check(way='folder'), (0, 'REHEARSAL_CHECKS_PRESENT 3/3\n'))

    def test_an_old_release_from_before_the_list_is_not_compared(self):
        self.assertEqual(self.check('')[0], 0)

    def test_the_real_list_names_each_check_once_and_in_plain_words(self):
        checks = json.loads((REHEARSAL / 'checks.json').read_text())['checks']
        self.assertEqual(len({check['id'] for check in checks}), len(checks))
        for check in checks:
            re.compile(check['line'])
            self.assertTrue(check['what'].strip() and check['log'].endswith('.log'), check['id'])
            self.assertTrue(check.get('way') in (None, 'folder') or (check['way'] == 'packet' and check['why'].strip()), check['id'])


class SameContentCommitTest(unittest.TestCase):
    def test_the_rehearsed_release_has_the_content_of_the_candidate_under_another_number(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            git = lambda *arguments: subprocess.run(['git', '-C', directory, '-c', 'user.name=t', '-c', 'user.email=t@localhost', *arguments], check=True, capture_output=True, text=True).stdout.strip()
            git('init', '-q')
            (repo / 'app').write_text('app')
            git('add', '-A')
            git('commit', '-q', '-m', 'one')
            (repo / 'app').write_text('app 2')
            git('commit', '-q', '-a', '-m', 'two')
            script = (REHEARSAL / 'rehearse.sh').read_text()
            body = script[script.index('same_content_as() {'):script.index('\nrunning_release() {')]
            made = subprocess.run(['bash', '-c', 'set -euo pipefail\n' + body + '\nsame_content_as "$1" HEAD', 'same', directory], check=True, capture_output=True, text=True).stdout.strip()
            self.assertNotEqual(made, git('rev-parse', 'HEAD'))
            self.assertEqual(git('rev-parse', made + '^{tree}', made + '^'), git('rev-parse', 'HEAD^{tree}', 'HEAD^'))


class BackupWindowTest(unittest.TestCase):
    PAUSED = 1797395523.19
    RESUMED = 1797395551.0
    MARKS = '1797395523.190000000\n1797395552.011000000\n'
    BACKUP = '1797395551.512000 runnervmhf5zu systemd[1]: Starting himawari-backup.service - Himawari hourly incremental off-site backup...\n'

    def output(self, paused=PAUSED, resumed=RESUMED):
        lines = [
            {'mode': 'pause-backups', 'passed': True, 'pausedBackupTimers': ['himawari-backup.timer', 'himawari-backup-drill.timer'], **({} if paused is None else {'pausedAt': paused})},
            {'mode': 'prepare', 'passed': True, 'route': 'restore'},
            {'mode': 'start', 'passed': True},
            {'mode': 'resume-backups', 'passed': True, 'resumedBackupTimers': ['himawari-backup.timer', 'himawari-backup-drill.timer'], **({} if resumed is None else {'resumedAt': resumed})},
        ]
        return '\n'.join('ROLLBACK_REMOTE_RESULT ' + json.dumps(line) for line in lines) + '\nROLLBACK_BACKUP_TIMERS_RESUMED himawari-backup.timer himawari-backup-drill.timer\nROLLBACK_PASSED route=restore release=/x\n'

    def run_check(self, what, journal, marks, output):
        with tempfile.TemporaryDirectory() as directory:
            paths = {}
            for name, text in (('journal', journal), ('window', marks), ('output', output)):
                paths[name] = Path(directory) / name
                paths[name].write_text(text or '')
            argument = '-' if output is None else str(paths['output'])
            done = subprocess.run([sys.executable, '-I', str(REHEARSAL / 'backup_window.py'), what, str(paths['journal']), str(paths['window']), argument], capture_output=True, text=True, check=False)
        return done.returncode, done.stdout

    def test_run_49716701375_the_backup_the_resumed_timer_fired_is_after_the_rollback_and_not_counted(self):
        code, text = self.run_check('ROLLBACK', self.BACKUP, self.MARKS, self.output())
        self.assertEqual((code, text.strip()), (0, 'REHEARSAL_NO_BACKUP_DURING_ROLLBACK window=04:32:03.190-04:32:31.000 next_backup=04:32:31.512'))

    def test_run_49716701375_the_old_window_from_when_the_lines_were_read_counts_that_backup(self):
        code, text = self.run_check('ROLLBACK', self.BACKUP, self.MARKS, None)
        self.assertEqual(code, 1)
        self.assertTrue(text.startswith('REHEARSAL_BACKUP_DURING_ROLLBACK count=1 window=04:32:03.190-04:32:32.011'), text)

    def test_I261213_2367_a_backup_that_starts_while_the_rollback_holds_the_timers_still_fails_the_rehearsal(self):
        journal = '1797395540.000000 runnervmhf5zu systemd[1]: Starting himawari-backup.service - Himawari hourly incremental off-site backup...\n' + self.BACKUP
        code, text = self.run_check('ROLLBACK', journal, self.MARKS, self.output())
        self.assertEqual(code, 1)
        self.assertIn('REHEARSAL_BACKUP_DURING_ROLLBACK count=1 window=04:32:03.190-04:32:31.000', text)
        self.assertIn('1797395540.000000', text)

    def test_a_rollback_that_reports_no_pause_time_is_judged_by_the_marked_window(self):
        code, text = self.run_check('ROLLBACK', self.BACKUP, self.MARKS, self.output(paused=None, resumed=None))
        self.assertEqual(code, 1)
        self.assertIn('window=04:32:03.190-04:32:32.011', text)

    def test_a_rollback_that_holds_no_timers_is_judged_by_the_marked_window(self):
        output = self.output().replace('"pausedBackupTimers": ["himawari-backup.timer", "himawari-backup-drill.timer"]', '"pausedBackupTimers": []')
        code, text = self.run_check('ROLLBACK', self.BACKUP, self.MARKS, output)
        self.assertEqual(code, 1)
        self.assertIn('window=04:32:03.190-04:32:32.011', text)

    def test_a_rollback_whose_timers_were_not_resumed_holds_the_window_until_it_ended(self):
        code, text = self.run_check('ROLLBACK', self.BACKUP, self.MARKS, self.output(resumed=None))
        self.assertEqual(code, 1)
        self.assertIn('window=04:32:03.190-04:32:32.011', text)

    def test_a_deploy_is_judged_by_its_marked_window(self):
        code, text = self.run_check('DEPLOY', self.BACKUP, self.MARKS, None)
        self.assertEqual(code, 1)
        self.assertIn('REHEARSAL_BACKUP_DURING_DEPLOY count=1', text)

    def test_nothing_marked_means_the_database_was_not_touched(self):
        code, text = self.run_check('DEPLOY', self.BACKUP, '', None)
        self.assertEqual((code, text.strip()), (0, 'REHEARSAL_BACKUP_WINDOW_NONE DEPLOY: the database was not touched'))


if __name__ == '__main__':
    unittest.main()
