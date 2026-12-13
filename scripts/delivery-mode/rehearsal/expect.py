import json
import sys
from pathlib import Path


def deploy_results(text):
    return [json.loads(line.split(' ', 1)[1]) for line in text.splitlines() if line.startswith('DEPLOY_RESULT ')]


def verdict(text, code, stopped_at, evidence):
    results = deploy_results(text)
    if stopped_at == 'passed':
        if code != 0:
            return 'REHEARSAL_EXPECTED_PASS exit=' + str(code) + ' result=' + json.dumps(results[-1] if results else None)
        return None
    if stopped_at == 'any':
        if code == 0:
            return 'REHEARSAL_EXPECTED_FAILURE exit=0 result=' + json.dumps(results[-1] if results else None)
        if evidence not in text:
            return 'REHEARSAL_EVIDENCE_MISSING the deploy does not show ' + json.dumps(evidence)
        return None
    if not results:
        return 'REHEARSAL_EXPECTED_STOP_BUT_NO_DEPLOY_RESULT ' + stopped_at + ' exit=' + str(code)
    last = results[-1]
    if last.get('stoppedAt') != stopped_at:
        return 'REHEARSAL_STOPPED_ELSEWHERE expected=' + stopped_at + ' got=' + json.dumps(last)
    if evidence and evidence not in text:
        return 'REHEARSAL_EVIDENCE_MISSING ' + stopped_at + ' does not show ' + json.dumps(evidence)
    return None


def main():
    if len(sys.argv) not in (4, 5):
        raise SystemExit('usage: expect.py <deploy log> <exit code> <step it must stop at, passed, or any> [text the log must show]')
    text = Path(sys.argv[1]).read_text(errors='replace')
    problem = verdict(text, int(sys.argv[2]), sys.argv[3], sys.argv[4] if len(sys.argv) == 5 else '')
    if problem:
        print(problem)
        return 1
    print('REHEARSAL_AS_EXPECTED ' + sys.argv[3])
    return 0


if __name__ == '__main__':
    sys.exit(main())
