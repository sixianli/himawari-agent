import http.client
import http.server
import importlib.util
import json
import os
from pathlib import Path
import shutil
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import unittest

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent.parent
INSTANCE = REPO / 'scripts/delivery-mode/instances/andy-production.json'

spec = importlib.util.spec_from_file_location('door', HERE / 'door.py')
door = importlib.util.module_from_spec(spec)
spec.loader.exec_module(door)
CADDY = shutil.which('caddy')


def instance():
    return json.loads(INSTANCE.read_text())


class ConfigurationFileTest(unittest.TestCase):
    def test_the_service_account_can_read_the_caddyfile_even_when_root_writes_it_under_a_strict_umask(self):
        with tempfile.TemporaryDirectory() as root:
            caddyfile = Path(root) / 'himawari-door' / 'Caddyfile'
            previous = os.umask(0o077)
            try:
                door.write_if_changed(caddyfile, 'first\n', 0o644, directory_mode=0o755)
            finally:
                os.umask(previous)
            self.assertEqual(caddyfile.parent.stat().st_mode & 0o777, 0o755)
            self.assertEqual(caddyfile.stat().st_mode & 0o777, 0o644)

    def test_a_directory_left_private_by_an_earlier_install_is_opened_even_when_the_file_is_unchanged(self):
        with tempfile.TemporaryDirectory() as root:
            caddyfile = Path(root) / 'himawari-door' / 'Caddyfile'
            door.write_if_changed(caddyfile, 'same\n', 0o644, directory_mode=0o755)
            os.chmod(caddyfile.parent, 0o700)
            changed = door.write_if_changed(caddyfile, 'same\n', 0o644, directory_mode=0o755)
            self.assertFalse(changed)
            self.assertEqual(caddyfile.parent.stat().st_mode & 0o777, 0o755)


class SettingsTest(unittest.TestCase):
    def test_the_door_waits_as_long_as_cloudflare_waits_for_the_origin_minus_the_margin(self):
        values = door.settings(INSTANCE)
        data = instance()
        self.assertEqual(data['handoffProbe']['cloudflareOriginTimeoutSeconds'] - data['door']['cloudflareMarginSeconds'], values['trySeconds'])
        self.assertIn('lb_try_duration ' + str(values['trySeconds']) + 's', door.caddyfile(values))

    def test_the_door_holds_the_port_cloudflared_forwards_to_and_forwards_to_the_socket_the_release_listens_on(self):
        data = instance()
        text = door.caddyfile(door.settings(INSTANCE))
        self.assertIn('http://:' + data['door']['listen'].rsplit(':', 1)[1] + ' {', text)
        self.assertIn('\tbind fd/3\n', text)
        socket_text = door.socket_unit(door.settings(INSTANCE))
        self.assertIn('ListenStream=' + data['door']['listen'] + '\n', socket_text)
        self.assertIn('Service=' + data['door']['unit'] + '\n', socket_text)
        self.assertNotIn('__', socket_text)
        self.assertIn('reverse_proxy unix/' + data['door']['socket'] + ' {', text)
        runbook = (REPO / 'docs/runbooks/production-web-entry-runbook.md').read_text()
        self.assertIn('http://' + data['door']['listen'], runbook)

    def test_a_margin_that_leaves_no_time_to_wait_is_refused(self):
        with tempfile.TemporaryDirectory() as work:
            data = instance()
            data['door']['cloudflareMarginSeconds'] = data['handoffProbe']['cloudflareOriginTimeoutSeconds']
            path = Path(work) / 'instance.json'
            path.write_text(json.dumps(data))
            with self.assertRaises(ValueError):
                door.settings(path)

    def test_the_unit_runs_as_the_service_account_without_reach_into_its_state_or_configuration(self):
        values = door.settings(INSTANCE)
        text = door.unit(values, '/usr/bin/caddy')
        self.assertIn('User=' + instance()['fixedByTemplate']['serviceAccount'], text)
        self.assertIn('InaccessiblePaths=' + instance()['fixedByTemplate']['stateRoot'] + ' /etc/himawari', text)
        self.assertIn('Type=notify', text)
        self.assertIn('Restart=always', text)
        self.assertIn('Requires=' + instance()['door']['socketUnit'] + '\n', text)
        self.assertIn('grace_period ' + str(instance()['door']['shutdownGraceSeconds']) + 's', door.caddyfile(values))
        self.assertNotIn('__', text)

    def test_the_service_unit_keeps_the_socket_directory_private_and_alive_across_restarts(self):
        text = (REPO / 'scripts/delivery-mode/packet-template/systemd/himawari-prod.service.draft').read_text()
        socket_directory = Path(instance()['door']['socket']).parent
        self.assertEqual('/run', str(socket_directory.parent))
        self.assertIn('RuntimeDirectory=' + socket_directory.name + '\n', text)
        self.assertIn('RuntimeDirectoryMode=0700\n', text)
        self.assertIn('RuntimeDirectoryPreserve=yes\n', text)


class DeployOrderTest(unittest.TestCase):
    def test_a_deploy_installs_the_door_before_it_changes_anything_and_opens_it_before_reading_the_new_release_back(self):
        text = (REPO / 'scripts/delivery-mode/ci-deploy.sh').read_text()
        install = text.index('door install ||')
        self.assertLess(install, text.index('\nhandoff_start\n'))
        self.assertLess(install, text.index('bash "$here/deploy.sh" "$packet"'))
        opened = text.index('door start ||')
        self.assertLess(text.index('bash "$here/deploy.sh" "$packet"'), opened)
        self.assertLess(opened, text.index('echo "CI_DEPLOY_READBACK"'))
        self.assertIn('http://$door_listen/health/ready', text)
        self.assertNotIn('8400', text)
        self.assertIn('--connect-host "$door_host" --port "$door_port"', text)

    def test_a_new_machine_puts_the_door_in_front_of_a_release_that_listens_on_the_socket(self):
        text = (REPO / 'scripts/install/first-install.sh').read_text()
        self.assertIn('door/door.py" install', text)
        self.assertIn('door/door.py" start', text)
        self.assertIn('RuntimeDirectory=himawari\n', text)
        self.assertIn('RuntimeDirectoryPreserve=yes\n', text)


class UnixHttp(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def address_string(self):
        return 'unix'

    def log_message(self, *_):
        pass

    def answer(self):
        length = int(self.headers.get('Content-Length') or 0)
        body = json.dumps({'method': self.command, 'host': self.headers.get('Host'), 'body': self.rfile.read(length).decode()}).encode()
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = answer
    do_POST = answer


def free_port():
    with socket.socket() as holder:
        holder.bind(('127.0.0.1', 0))
        return holder.getsockname()[1]


@unittest.skipIf(CADDY is None, 'caddy is not installed here; the deploy rehearsal installs it with door.py and runs every deploy through it')
class LiveDoorTest(unittest.TestCase):
    def setUp(self):
        self.assertGreaterEqual(door.caddy_version(CADDY), door.settings(INSTANCE)['minimumVersion'], 'an older caddy drops a POST body when it retries; install the version the instance file names')
        self.work = tempfile.mkdtemp()
        self.socket = self.work + '/active.sock'
        self.port = free_port()
        values = {**door.settings(INSTANCE), 'host': '127.0.0.1', 'port': self.port, 'socket': self.socket, 'trySeconds': 10}
        text = door.caddyfile(values).replace(door.ADMIN_SOCKET, self.work + '/admin.sock')
        Path(self.work + '/Caddyfile').write_text(text)
        environment = {**os.environ, 'HOME': self.work, 'XDG_DATA_HOME': self.work, 'XDG_CONFIG_HOME': self.work}
        self.environment = {**os.environ, 'HOME': self.work, 'XDG_DATA_HOME': self.work, 'XDG_CONFIG_HOME': self.work}
        self.listener = socket.socket()
        self.listener.bind(('127.0.0.1', self.port))
        self.listener.listen(128)
        self.caddy = self.start_caddy()

    def start_caddy(self):
        listener = self.listener.fileno()
        caddy = subprocess.Popen([CADDY, 'run', '--adapter', 'caddyfile', '--config', self.work + '/Caddyfile'], env=self.environment, pass_fds=(listener,), preexec_fn=lambda: os.dup2(listener, 3), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if Path(self.work + '/admin.sock').exists():
                return caddy
            time.sleep(0.1)
        self.fail('caddy did not start')

    def tearDown(self):
        self.caddy.terminate()
        self.caddy.wait(10)
        self.listener.close()
        shutil.rmtree(self.work, ignore_errors=True)

    def request(self, method, body, results):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=30)
        started = time.monotonic()
        connection.request(method, '/api/device/v1/messages', body=body, headers={'Host': 'himawari.test', 'Content-Type': 'application/json'})
        response = connection.getresponse()
        results.append((response.status, json.loads(response.read() or b'null'), time.monotonic() - started))

    def serve(self):
        server = UnixHttp(self.socket, Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return server

    def test_requests_sent_while_no_release_listens_wait_and_reach_the_release_that_starts(self):
        results = []
        workers = [threading.Thread(target=self.request, args=(method, body, results)) for method, body in (('GET', None), ('POST', '{"text":"hi"}'))]
        for worker in workers:
            worker.start()
        time.sleep(1.5)
        server = self.serve()
        for worker in workers:
            worker.join(30)
        server.shutdown()
        server.server_close()
        self.assertEqual(2, len(results))
        for status, echoed, waited in results:
            self.assertEqual(200, status)
            self.assertEqual('himawari.test', echoed['host'])
            self.assertGreater(waited, 1.0)
        self.assertIn({'method': 'POST', 'host': 'himawari.test', 'body': '{"text":"hi"}'}, [echoed for _, echoed, _ in results])

    def test_a_socket_file_left_by_a_release_that_is_gone_is_waited_out_too(self):
        left = socket.socket(socket.AF_UNIX)
        left.bind(self.socket)
        left.close()
        results = []
        worker = threading.Thread(target=self.request, args=('GET', None, results))
        worker.start()
        time.sleep(1.0)
        os.unlink(self.socket)
        server = self.serve()
        worker.join(30)
        server.shutdown()
        server.server_close()
        self.assertEqual(200, results[0][0])

    def test_a_request_sent_while_the_door_itself_restarts_waits_on_the_port_systemd_keeps(self):
        server = self.serve()
        self.caddy.terminate()
        self.caddy.wait(10)
        Path(self.work + '/admin.sock').unlink(missing_ok=True)
        results = []
        worker = threading.Thread(target=self.request, args=('POST', '{"text":"during restart"}', results))
        worker.start()
        time.sleep(1.0)
        self.caddy = self.start_caddy()
        worker.join(30)
        server.shutdown()
        server.server_close()
        self.assertEqual(200, results[0][0])
        self.assertEqual('{"text":"during restart"}', results[0][1]['body'])
        self.assertGreater(results[0][2], 1.0)


if __name__ == '__main__':
    unittest.main()
