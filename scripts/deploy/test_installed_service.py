import json
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import unittest

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(HERE))
import handover

INSTANCE = json.loads((REPO / 'scripts/delivery-mode/instances/andy-production.json').read_text())
FIRST_INSTALL = (REPO / 'scripts/install/first-install.sh').read_text()


def service_in_start_order(entry='runAgentService', directory=REPO / 'apps/agent-service/src'):
    defined = {}
    for path in sorted([directory / 'service-main.ts', *directory.glob('tenant-*.ts')]):
        source = path.read_text()
        for found in re.finditer(r'^(?:export )?(?:async )?function (\w+)\b', source, re.M):
            defined[found.group(1)] = source[found.end():source.index('\n}\n', found.end())]
    written = set()

    def spelled_out(name):
        written.add(name)
        return re.sub(r'\b(\w+)\(', lambda call: (spelled_out(call.group(1)) if call.group(1) in defined and call.group(1) not in written else '') + call.group(0), defined[name])

    return spelled_out(entry)


class ServiceAccountContractTest(unittest.TestCase):
    def test_first_install_gives_the_service_account_the_state_root_as_home(self):
        line = next(line for line in FIRST_INSTALL.splitlines() if 'useradd' in line and '"$service_user"' in line)
        home = re.search(r'--home-dir "([^"]+)"', line).group(1).replace('$state_parent', '/var/lib/himawari')
        self.assertEqual((home, re.search(r'--shell (\S+)', line).group(1)), ('/var/lib/himawari/state', '/usr/sbin/nologin'))


class FirstInstallUnitTest(unittest.TestCase):
    TAG = '[I-120]'

    def started_with(self, text):
        return next(line for line in text.splitlines() if line.startswith('ExecStart='))

    def test_I120_a_first_installed_service_can_hand_over_like_one_a_deploy_installed(self):
        asked_through = '--handover-file /etc/himawari/handover.json'
        self.assertIn(asked_through, self.started_with(FIRST_INSTALL).replace('$config_dir', '/etc/himawari'))
        self.assertIn(asked_through, self.started_with((HERE / 'himawari-prod.service').read_text()))

    def test_a_first_install_takes_the_program_every_release_carries(self):
        self.assertIn('scripts/deploy/pair-supervisor.mjs', FIRST_INSTALL)


class StartupEventsTest(unittest.TestCase):
    TAG = '[I-120]'

    def test_the_service_reports_its_last_startup_step_before_any_background_work(self):
        service = service_in_start_order()
        marker = 'writeStartupStep(output, "' + handover.IN_SERVICE + '")'
        self.assertEqual(service.count(marker), 1)
        for start in ('proactive?.start()', 'pushOutbox?.start()', 'runs.loop.start()', 'runs.memoryBackground?.start()', 'runs.roundTitleBackground?.start()'):
            self.assertGreater(service.index(start), service.index(marker), start)

    def test_the_service_writes_every_event_the_handover_reads(self):
        service = service_in_start_order()
        for event in (*handover.OWN_FAILURE_EVENTS, 'runs.handover_settling', 'http.closed', 'service.stop_step_stuck'):
            self.assertIn('"' + event + '"', service)

    def test_production_waits_at_least_twice_the_slowest_start_measured(self):
        self.assertGreaterEqual(INSTANCE['startupReadyBudgetSeconds'], 2 * 37.7)


class ComputerCheckBeforeMergeTest(unittest.TestCase):
    TAG = '[I-261210-lo65]'

    def test_the_computer_check_a_deploy_runs_also_runs_before_merge(self):
        self.assertIn('computer-check.mjs', (HERE / 'deploy.py').read_text())
        self.assertIn('scripts/deploy/computer-check.mjs', (REPO / '.github/workflows/user-computer.yml').read_text())


class ComputerCheckAlwaysNamesNewReleaseTest(unittest.TestCase):
    TAG = '[I-261212-drea]'

    def test_every_computer_call_names_the_new_release(self):
        with tempfile.TemporaryDirectory(dir='/tmp') as directory:
            root = Path(directory)
            runtime = root / 'release' / 'lib' / 'himawari-agent'
            runner = runtime / 'node_modules/@himawari-agent/agent-service/dist/capability-programs/container-pi-main.js'
            runner.parent.mkdir(parents=True)
            runner.write_text('')
            socket_path = str(root / 'c.sock')
            config = root / 'config.json'
            config.write_text(json.dumps({'runPolicy': {'userComputers': {'socketPath': socket_path}}}))
            requests = []
            server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            server.bind(socket_path)
            server.listen(16)
            server.settimeout(30)

            def serve():
                while True:
                    try:
                        connection, _ = server.accept()
                    except OSError:
                        return
                    with connection:
                        data = b''
                        while not data.endswith(b'\n'):
                            chunk = connection.recv(65536)
                            if not chunk:
                                break
                            data += chunk
                        requests.append(json.loads(data))
                        connection.sendall(json.dumps({'ok': True, 'result': {'exitCode': 0, 'stdout': '', 'stderr': ''}}).encode())

            thread = threading.Thread(target=serve, daemon=True)
            thread.start()
            try:
                subprocess.run([shutil.which('node'), str(HERE / 'computer-check.mjs'), str(config), str(runtime)], capture_output=True, text=True, timeout=60)
            finally:
                server.close()
                thread.join(5)
        self.assertEqual(len(requests), 9, self.TAG)
        self.assertEqual([request['params'].get('runtime') for request in requests], [str(runtime)] * len(requests), self.TAG)


if __name__ == '__main__':
    unittest.main(verbosity=2)
