from datetime import datetime
import http.server
import importlib.util
import json
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
PROBE = HERE / 'handoff_probe.py'
INSTANCE = HERE / 'instances/andy-production.json'
RUN_50043717881 = HERE / 'fixtures/run-50043717881-deploy-steps.txt'

spec = importlib.util.spec_from_file_location('handoff_probe', PROBE)
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def settings():
    return json.loads(INSTANCE.read_text())['handoffProbe']


def app_grace():
    return probe.grace_seconds((REPO / settings()['appGraceSource']).read_text())


class Service:
    def __init__(self, port=0, stream=True):
        self.stream = stream
        self.reconnect_notice = False
        owner = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def log_message(self, *_):
                pass

            def do_GET(self):
                if self.path == probe.REQUEST_PATH:
                    body = b'{"status":"ready"}'
                    self.send_response(200)
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if self.path == probe.STREAM_PATH and owner.stream:
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/event-stream')
                    self.end_headers()
                    try:
                        while not owner.closing.is_set():
                            self.wfile.write(b'event: gateway.heartbeat\ndata: {}\n\n')
                            self.wfile.flush()
                            owner.closing.wait(0.1)
                        if owner.reconnect_notice:
                            self.wfile.write(b'event: ' + probe.RECONNECT_EVENT.encode() + b'\ndata: {}\n\n')
                            self.wfile.flush()
                    except OSError:
                        pass
                    self.close_connection = True
                    return
                self.send_response(404)
                self.send_header('Content-Length', '0')
                self.end_headers()

        self.closing = threading.Event()
        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', port), Handler)
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def stop(self):
        self.closing.set()
        self.server.shutdown()
        self.server.server_close()


def start_probe(port, samples):
    return subprocess.Popen([sys.executable, '-I', str(PROBE), 'run', '--port', str(port), '--authority', 'himawari.test', '--request-timeout', str(settings()['cloudflareOriginTimeoutSeconds']), '--interval', str(settings()['intervalSeconds']), '--samples', samples])


def stop_probe(process):
    process.send_signal(signal.SIGTERM)
    process.wait(timeout=30)


def free_port():
    with socket.socket() as holder:
        holder.bind(('127.0.0.1', 0))
        return holder.getsockname()[1]


class GraceTest(unittest.TestCase):
    def test_the_threshold_is_the_apps_own_grace_before_it_shows_reconnecting(self):
        self.assertEqual(3.0, app_grace())

    def test_a_grace_that_cannot_be_read_stops_the_report_instead_of_guessing(self):
        with self.assertRaises(ValueError):
            probe.grace_seconds('public static let grace = 3')


class LiveProbeTest(unittest.TestCase):
    def test_a_service_that_stops_and_starts_again_is_over_the_gate(self):
        with tempfile.TemporaryDirectory() as work:
            samples = work + '/samples.jsonl'
            old = Service()
            port = old.port
            process = start_probe(port, samples)
            time.sleep(1.5)
            old.stop()
            time.sleep(1.5)
            new = Service(port)
            time.sleep(1.5)
            stop_probe(process)
            new.stop()
            summary = probe.summarize(probe.read_samples(samples), app_grace())
        self.assertIn('failed-requests', summary['over'])
        self.assertGreater(summary['failedRequests'], 0)
        self.assertTrue(summary['streamMeasured'])
        self.assertEqual(1, summary['streamCutWithoutNotice'])
        self.assertGreater(summary['maxReconnectSeconds'], 1.0)

    def test_a_service_that_never_stops_and_tells_the_stream_to_reconnect_is_within_the_gate(self):
        with tempfile.TemporaryDirectory() as work:
            samples = work + '/samples.jsonl'
            service = Service()
            process = start_probe(service.port, samples)
            time.sleep(1.5)
            service.reconnect_notice = True
            service.closing.set()
            time.sleep(0.3)
            service.closing.clear()
            time.sleep(1.5)
            stop_probe(process)
            service.stop()
            summary = probe.summarize(probe.read_samples(samples), app_grace())
        self.assertEqual([], summary['over'], summary)
        self.assertGreaterEqual(summary['streamDropsAfterReconnectNotice'], 1)
        self.assertEqual(0, summary['streamCutWithoutNotice'])

    def test_a_release_without_the_health_stream_leaves_the_stream_unmeasured(self):
        with tempfile.TemporaryDirectory() as work:
            samples = work + '/samples.jsonl'
            service = Service(stream=False)
            process = start_probe(service.port, samples)
            time.sleep(1.0)
            stop_probe(process)
            service.stop()
            summary = probe.summarize(probe.read_samples(samples), app_grace())
        self.assertTrue(summary['streamUnsupported'])
        self.assertEqual(['stream-unmeasured'], summary['over'])

    def test_nothing_listening_at_all_fails_every_request(self):
        with tempfile.TemporaryDirectory() as work:
            samples = work + '/samples.jsonl'
            process = start_probe(free_port(), samples)
            time.sleep(1.0)
            stop_probe(process)
            summary = probe.summarize(probe.read_samples(samples), app_grace())
        self.assertEqual(summary['requests'], summary['failedRequests'])
        self.assertIn('failed-requests', summary['over'])


def stamp(line):
    return datetime.strptime(line.split(' ', 1)[0][:26] + 'Z', '%Y-%m-%dT%H:%M:%S.%fZ').timestamp()


def samples_the_probe_would_have_written(log, interval):
    lines = log.splitlines()
    began = stamp(next(line for line in lines if ' CI_DEPLOY_START ' in line))
    ready = stamp(next(line for line in lines if ' CI_DEPLOY_READY ' in line))
    down = stamp(next(line for line in lines if ' DEPLOY_STEP_START S2_STOP ' in line))
    up = stamp(next(line for line in lines if ' DEPLOY_STEP_PASSED S7_SWITCH_START' in line))
    samples, at = [{'kind': 'stream', 'event': 'open', 'at': began}], began
    while at < ready:
        listening = not down <= at < up
        samples.append({'kind': 'request', 'start': at, 'end': at + 0.01, 'ok': listening})
        at += interval
    samples += [{'kind': 'stream', 'event': 'drop', 'at': down, 'planned': False}, {'kind': 'stream', 'event': 'open', 'at': up}, {'kind': 'probe', 'event': 'stop', 'at': ready}]
    return samples, up - down


class SlowestWaitTest(unittest.TestCase):
    def test_the_report_says_when_the_slowest_request_started_and_how_many_waited_past_the_grace(self):
        grace = app_grace()
        samples = [{'kind': 'stream', 'event': 'open', 'at': 0.0}, {'kind': 'request', 'start': 1.0, 'end': 1.1, 'ok': True}, {'kind': 'request', 'start': 5.0, 'end': 5.0 + grace + 0.5, 'ok': True}, {'kind': 'request', 'start': 6.0, 'end': 6.0 + grace, 'ok': True}, {'kind': 'probe', 'event': 'stop', 'at': 20.0}]
        summary = probe.summarize(samples, grace)
        self.assertEqual((summary['slowestWaitStartedAt'], summary['waitsOverGrace']), (5.0, 2))
        self.assertEqual((summary['over'], summary['recordedOnly']), ([], ['request-wait']))

    def test_run_50551794656_a_handover_that_held_one_request_for_3_58_seconds_does_not_block_the_deploy(self):
        grace = app_grace()
        samples = [{'kind': 'stream', 'event': 'open', 'at': 0.0}, {'kind': 'request', 'start': 1.0, 'end': 4.58, 'ok': True}, {'kind': 'request', 'start': 5.0, 'end': 5.01, 'ok': True}, {'kind': 'probe', 'event': 'stop', 'at': 10.0}]
        summary = probe.summarize(samples, grace)
        self.assertEqual(summary['over'], [])
        self.assertEqual(summary['maxWaitSeconds'], 3.58)


class FailureDetailTest(unittest.TestCase):
    def test_run_52436586841_the_report_says_when_each_request_failed_how_long_it_waited_and_what_answered(self):
        samples = [
            {'kind': 'stream', 'event': 'open', 'at': 0.0},
            {'kind': 'request', 'start': 3.0, 'end': 3.25, 'ok': False, 'error': 'ConnectionRefusedError'},
            {'kind': 'request', 'start': 2.259, 'end': 2.781, 'ok': False, 'status': 503},
            {'kind': 'request', 'start': 0.0, 'end': 2.823, 'ok': True, 'status': 200},
            {'kind': 'probe', 'event': 'stop', 'at': 10.0},
        ]
        summary = probe.summarize(samples, app_grace())
        self.assertEqual(['failed-requests'], summary['over'])
        self.assertEqual([
            {'start': 2.259, 'waitedSeconds': 0.522, 'answer': 503},
            {'start': 3.0, 'waitedSeconds': 0.25, 'answer': 'ConnectionRefusedError'},
        ], summary['failures'])

    def test_a_deploy_that_drops_everything_shows_only_the_first_failures(self):
        samples = [{'kind': 'request', 'start': float(at), 'end': at + 0.1, 'ok': False, 'status': 502} for at in range(100)]
        summary = probe.summarize(samples, app_grace())
        self.assertEqual((100, probe.FAILURES_SHOWN), (summary['failedRequests'], len(summary['failures'])))


class RealDeployTest(unittest.TestCase):
    def test_run_50043717881_the_deploy_andy_saw_as_reconnecting_at_21_00_is_over_the_gate(self):
        samples, down_for = samples_the_probe_would_have_written(RUN_50043717881.read_text(), settings()['intervalSeconds'])
        summary = probe.summarize(samples, app_grace())
        self.assertAlmostEqual(59.0, down_for, delta=1.0)
        self.assertIn('failed-requests', summary['over'])
        self.assertIn('stream-reconnect', summary['over'])
        self.assertGreater(summary['failedRequests'], 200)
        self.assertAlmostEqual(59.0, summary['maxReconnectSeconds'], delta=1.0)

    def test_the_report_blocks_a_deploy_the_app_would_notice_and_passes_one_it_would_not(self):
        samples, _ = samples_the_probe_would_have_written(RUN_50043717881.read_text(), settings()['intervalSeconds'])
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / 'samples.jsonl'
            path.write_text(''.join(json.dumps(sample) + '\n' for sample in samples))
            swift = str(REPO / settings()['appGraceSource'])
            noticed = subprocess.run([sys.executable, '-I', str(PROBE), 'report', '--samples', str(path), '--swift', swift], capture_output=True, text=True)
            quiet = Path(work) / 'quiet.jsonl'
            quiet.write_text(''.join(json.dumps(sample) + '\n' for sample in [
                {'kind': 'stream', 'event': 'open', 'at': 0.0},
                {'kind': 'request', 'start': 0.0, 'end': 0.02, 'ok': True},
                {'kind': 'request', 'start': 1.0, 'end': 4.58, 'ok': True},
                {'kind': 'stream', 'event': 'reconnect-notice', 'at': 4.0},
                {'kind': 'stream', 'event': 'drop', 'at': 4.0, 'planned': True},
                {'kind': 'stream', 'event': 'open', 'at': 4.2},
                {'kind': 'probe', 'event': 'stop', 'at': 5.0},
            ]))
            unnoticed = subprocess.run([sys.executable, '-I', str(PROBE), 'report', '--samples', str(quiet), '--swift', swift], capture_output=True, text=True)
            missing = subprocess.run([sys.executable, '-I', str(PROBE), 'report', '--samples', str(Path(work) / 'missing.jsonl'), '--swift', swift], capture_output=True, text=True)
        self.assertEqual(1, noticed.returncode)
        self.assertIn('HANDOFF_GAP_OVER failed-requests,stream-reconnect', noticed.stderr)
        self.assertEqual(0, unnoticed.returncode, unnoticed.stderr)
        self.assertIn('HANDOFF_GAP_WITHIN', unnoticed.stdout)
        self.assertNotEqual(0, missing.returncode)


class DeployScriptTest(unittest.TestCase):
    def test_every_deploy_runs_the_probe_around_the_switch_and_reports_it_whether_it_passed_or_failed(self):
        text = (HERE / 'ci-deploy.sh').read_text()
        start = text.index('\nhandoff_start\n')
        self.assertLess(start, text.index('bash "$here/deploy.sh" "$packet"'))
        failed = text[text.index('if [[ "$deploy_code" -ne 0 ]]; then'):text.index('echo "CI_DEPLOY_READBACK"')]
        self.assertIn('handoff_finish', failed)
        ready = text[text.index('echo "CI_DEPLOY_READY $commit"'):]
        self.assertLess(ready.index('handoff_finish'), ready.index('refuse HANDOFF_GAP_OVER'))
        not_ready = text[text.rindex('  sleep 5\ndone\n'):text.rindex('echo "CI_DEPLOY_NOT_READY')]
        self.assertIn('handoff_finish', not_ready)


if __name__ == '__main__':
    unittest.main()
