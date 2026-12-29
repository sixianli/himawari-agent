import argparse
import http.client
import json
import re
import signal
import sys
import threading
import time
from pathlib import Path

GRACE_PATTERN = re.compile(r'static\s+let\s+graceSeconds\s*:\s*TimeInterval\s*=\s*([0-9]+(?:\.[0-9]+)?)')
REQUEST_PATH = '/health/ready'
STREAM_PATH = '/health/stream'
RECONNECT_EVENT = 'device.reconnect'
FAILURES_SHOWN = 5


def grace_seconds(swift_source):
    match = GRACE_PATTERN.search(swift_source)
    if match is None:
        raise ValueError('HANDOFF_GRACE_UNREADABLE: no "static let graceSeconds: TimeInterval = <seconds>" in OfflineNotice.swift')
    return float(match.group(1))


class Recorder:
    def __init__(self, path):
        self.lock = threading.Lock()
        self.handle = open(path, 'a', encoding='utf-8')

    def write(self, sample):
        line = json.dumps(sample, sort_keys=True) + '\n'
        with self.lock:
            self.handle.write(line)
            self.handle.flush()

    def close(self):
        with self.lock:
            self.handle.close()


def one_request(host, port, authority, timeout, recorder):
    started = time.time()
    sample = {'kind': 'request', 'start': started}
    connection = http.client.HTTPConnection(host, port, timeout=timeout)
    try:
        connection.request('GET', REQUEST_PATH, headers={'Host': authority})
        response = connection.getresponse()
        response.read()
        sample['status'] = response.status
        sample['ok'] = 200 <= response.status < 300
    except (OSError, http.client.HTTPException) as error:
        sample['ok'] = False
        sample['error'] = type(error).__name__
    finally:
        connection.close()
    sample['end'] = time.time()
    recorder.write(sample)


def request_loop(host, port, authority, timeout, interval, stop, recorder):
    workers = []
    while not stop.is_set():
        worker = threading.Thread(target=one_request, args=(host, port, authority, timeout, recorder), daemon=True)
        worker.start()
        workers.append(worker)
        workers = [each for each in workers if each.is_alive()]
        stop.wait(interval)
    deadline = time.time() + timeout
    for worker in workers:
        worker.join(max(0.0, deadline - time.time()))


def stream_loop(host, port, authority, timeout, interval, stop, recorder):
    while not stop.is_set():
        connection = http.client.HTTPConnection(host, port, timeout=timeout)
        planned = False
        try:
            connection.request('GET', STREAM_PATH, headers={'Host': authority, 'Accept': 'text/event-stream'})
            response = connection.getresponse()
            if response.status == 404:
                recorder.write({'kind': 'stream', 'event': 'unsupported', 'at': time.time(), 'status': 404})
                response.read()
                stop.wait(interval)
                continue
            if response.status != 200:
                response.read()
                raise http.client.HTTPException('status ' + str(response.status))
            recorder.write({'kind': 'stream', 'event': 'open', 'at': time.time()})
            while not stop.is_set():
                line = response.fp.readline()
                if not line:
                    break
                if line.decode('utf-8', 'replace').strip() == 'event: ' + RECONNECT_EVENT:
                    planned = True
                    recorder.write({'kind': 'stream', 'event': 'reconnect-notice', 'at': time.time()})
            if not stop.is_set():
                recorder.write({'kind': 'stream', 'event': 'drop', 'at': time.time(), 'planned': planned})
        except (OSError, http.client.HTTPException) as error:
            if not stop.is_set():
                recorder.write({'kind': 'stream', 'event': 'refused', 'at': time.time(), 'error': type(error).__name__})
                stop.wait(interval)
        finally:
            connection.close()


def run(arguments):
    recorder = Recorder(arguments.samples)
    stop = threading.Event()
    for name in ('SIGTERM', 'SIGINT'):
        signal.signal(getattr(signal, name), lambda *_: stop.set())
    recorder.write({'kind': 'probe', 'event': 'start', 'at': time.time(), 'interval': arguments.interval, 'timeout': arguments.request_timeout})
    shared = (arguments.connect_host, arguments.port, arguments.authority, arguments.request_timeout, arguments.interval, stop, recorder)
    threads = [threading.Thread(target=request_loop, args=shared), threading.Thread(target=stream_loop, args=shared, daemon=True)]
    for thread in threads:
        thread.start()
    while not stop.is_set():
        stop.wait(1)
    threads[0].join()
    recorder.write({'kind': 'probe', 'event': 'stop', 'at': time.time()})
    recorder.close()
    return 0


def read_samples(path):
    samples = []
    for line in Path(path).read_text(encoding='utf-8', errors='replace').splitlines():
        try:
            samples.append(json.loads(line))
        except ValueError:
            continue
    return samples


def failure_of(sample):
    return {
        'start': sample['start'],
        'waitedSeconds': round(sample['end'] - sample['start'], 3),
        'answer': sample.get('status', sample.get('error', 'unknown')),
    }


def summarize(samples, grace):
    requests = [sample for sample in samples if sample.get('kind') == 'request']
    failed = [sample for sample in requests if not sample.get('ok')]
    waits = [sample['end'] - sample['start'] for sample in requests]
    stopped = next((sample['at'] for sample in samples if sample.get('kind') == 'probe' and sample.get('event') == 'stop'), None)
    stream = sorted((sample for sample in samples if sample.get('kind') == 'stream'), key=lambda sample: sample['at'])
    opens = [sample for sample in stream if sample['event'] == 'open']
    drops = [sample for sample in stream if sample['event'] == 'drop']
    gaps, down_since, cut_without_notice = [], None, 0
    for sample in stream:
        if sample['event'] == 'open':
            if down_since is not None:
                gaps.append(sample['at'] - down_since)
            down_since = None
        elif sample['event'] in ('drop', 'refused') and down_since is None and opens and sample['at'] >= opens[0]['at']:
            down_since = sample['at']
            if sample['event'] == 'drop' and not sample.get('planned'):
                cut_without_notice += 1
    if down_since is not None and stopped is not None:
        gaps.append(stopped - down_since)
    summary = {
        'requests': len(requests),
        'failedRequests': len(failed),
        'maxWaitSeconds': round(max(waits), 3) if waits else None,
        'slowestWaitStartedAt': max(requests, key=lambda sample: sample['end'] - sample['start'])['start'] if requests else None,
        'waitsOverGrace': sum(1 for wait in waits if wait >= grace),
        'firstFailure': min((sample['start'] for sample in failed), default=None),
        'lastFailure': max((sample['end'] for sample in failed), default=None),
        'failures': [failure_of(sample) for sample in sorted(failed, key=lambda sample: sample['start'])[:FAILURES_SHOWN]],
        'streamMeasured': bool(opens),
        'streamUnsupported': any(sample['event'] == 'unsupported' for sample in stream),
        'streamDrops': len(drops),
        'streamDropsAfterReconnectNotice': sum(1 for sample in drops if sample.get('planned')),
        'streamCutWithoutNotice': cut_without_notice,
        'maxReconnectSeconds': round(max(gaps), 3) if gaps else 0.0,
        'graceSeconds': grace,
    }
    over = []
    if not requests:
        over.append('no-requests')
    if failed:
        over.append('failed-requests')
    if not opens:
        over.append('stream-unmeasured')
    elif gaps and max(gaps) >= grace:
        over.append('stream-reconnect')
    summary['over'] = over
    summary['recordedOnly'] = ['request-wait'] if waits and max(waits) >= grace else []
    return summary


def report(arguments):
    grace = grace_seconds(Path(arguments.swift).read_text(encoding='utf-8'))
    summary = summarize(read_samples(arguments.samples), grace)
    print('HANDOFF_GAP ' + json.dumps(summary, sort_keys=True))
    if not summary['over']:
        print('HANDOFF_GAP_WITHIN: nothing the app would notice; no failed request and every stream reconnect under ' + str(grace) + 's' + (' (a request waited ' + str(summary['maxWaitSeconds']) + 's at the door; recorded only, the connection stayed up)' if summary['recordedOnly'] else ''))
        return 0
    reasons = ','.join(summary['over'])
    print('HANDOFF_GAP_OVER ' + reasons + ': the app would notice this deploy (ADR 0351 decision 5)', file=sys.stderr)
    return 1


def main(argv=None):
    parser = argparse.ArgumentParser(prog='handoff_probe.py')
    modes = parser.add_subparsers(dest='mode', required=True)
    probe = modes.add_parser('run')
    probe.add_argument('--connect-host', default='127.0.0.1')
    probe.add_argument('--port', type=int, required=True)
    probe.add_argument('--authority', required=True)
    probe.add_argument('--request-timeout', type=float, required=True)
    probe.add_argument('--interval', type=float, required=True)
    probe.add_argument('--samples', required=True)
    judge = modes.add_parser('report')
    judge.add_argument('--samples', required=True)
    judge.add_argument('--swift', required=True)
    arguments = parser.parse_args(argv)
    if arguments.mode == 'run':
        return run(arguments)
    return report(arguments)


if __name__ == '__main__':
    sys.exit(main())
