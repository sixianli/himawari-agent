import json
from pathlib import Path
import sys

REQUIRED_SCENARIOS = (
    'accept-search-approval',
    'accept-search-toggle',
    'accept-news-search',
    'accept-long-answer',
    'accept-run-command',
    'accept-unrelated-no-memory',
    'accept-model-switch',
    'accept-reminders-page',
    'accept-files-page',
    'accept-slow-memory-search',
    'accept-file-writing-progress',
    'accept-progress-without-state',
    'accept-memory-page',
    'accept-memory-export',
    'accept-export-requires-login',
    'accept-after-restart',
)
ANSWER_MS_LIMITS = {
    'accept-unrelated-no-memory': 4000,
    'accept-run-command': 12000,
}
RECORD_SCHEMA = 'himawari-release-acceptance.v1'
RECORD = Path('release-acceptance') / 'acceptance.json'


def problems(packet):
    record_path = packet / RECORD
    if not record_path.is_file():
        return ['RELEASE_ACCEPTANCE_MISSING ' + str(record_path)]
    record = json.loads(record_path.read_text())
    expected = json.loads((packet / 'inputs' / 'bindings.json').read_text())['candidate']['archiveSha256']
    found = []
    if record.get('schema') != RECORD_SCHEMA:
        found.append('RELEASE_ACCEPTANCE_SCHEMA ' + str(record.get('schema')))
    if record.get('artifactSha256') != expected:
        found.append('RELEASE_ACCEPTANCE_OTHER_ARTIFACT walked=' + str(record.get('artifactSha256')) + ' packet=' + expected)
    statuses = {}
    timings = {}
    for result in record.get('results', []):
        statuses.setdefault(result.get('scenario'), []).append(result.get('status'))
        timings[result.get('scenario')] = result.get('answerMs')
    for scenario in REQUIRED_SCENARIOS:
        if statuses.get(scenario) != ['passed']:
            found.append('RELEASE_ACCEPTANCE_NOT_PASSED ' + scenario + ' ' + json.dumps(statuses.get(scenario)))
    for scenario, limit in ANSWER_MS_LIMITS.items():
        answer_ms = timings.get(scenario)
        if not isinstance(answer_ms, (int, float)) or isinstance(answer_ms, bool):
            found.append('RELEASE_ACCEPTANCE_UNTIMED ' + scenario)
        elif answer_ms > limit:
            found.append('RELEASE_ACCEPTANCE_TOO_SLOW ' + scenario + ' answerMs=' + str(answer_ms) + ' limit=' + str(limit))
    return found


def main():
    found = problems(Path(sys.argv[1]).resolve())
    for problem in found:
        print(problem)
    print('RELEASE_ACCEPTANCE ' + ('failed' if found else 'passed'))
    return 1 if found else 0


if __name__ == '__main__':
    sys.exit(main())
