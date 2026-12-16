from datetime import datetime, timezone
import json
import re
import sys
import time

BACKUP_START = re.compile(r' Starting himawari-backup(-drill)?\.service')


def marked_window(text, now):
    marks = [float(word) for word in text.split()]
    if not marks:
        return None
    return marks[0], marks[1] if len(marks) > 1 else now


def remote_results(text):
    results = []
    for line in text.splitlines():
        if line.startswith('ROLLBACK_REMOTE_RESULT '):
            try:
                results.append(json.loads(line.split(' ', 1)[1]))
            except ValueError:
                continue
    return results


def held_window(output, marked, now):
    results = remote_results(output)
    paused = next((result for result in results if result.get('mode') == 'pause-backups'), None)
    if paused is None or paused.get('pausedAt') is None or not paused.get('pausedBackupTimers'):
        return marked
    resumed = next((result for result in results if result.get('mode') == 'resume-backups' and result.get('resumedAt') is not None), None)
    if resumed is not None:
        return float(paused['pausedAt']), float(resumed['resumedAt'])
    return float(paused['pausedAt']), marked[1] if marked else now


def backup_starts(journal, start, end):
    inside, after = [], None
    for line in journal.splitlines():
        if not BACKUP_START.search(line):
            continue
        try:
            at = float(line.split(' ', 1)[0])
        except ValueError:
            continue
        if start <= at < end:
            inside.append(line)
        elif at >= end and after is None:
            after = at
    return inside, after


def clock(at):
    return datetime.fromtimestamp(round(at, 3), timezone.utc).strftime('%H:%M:%S.%f')[:-3]


def report(what, window, journal):
    if window is None:
        return 'REHEARSAL_BACKUP_WINDOW_NONE ' + what + ': the database was not touched', 0
    start, end = window
    inside, after = backup_starts(journal, start, end)
    span = 'window=' + clock(start) + '-' + clock(end)
    if inside:
        head = 'REHEARSAL_BACKUP_DURING_' + what + ' count=' + str(len(inside)) + ' ' + span + ': a timer-started backup opened the database while it was being changed (I-261213-2367)'
        return '\n'.join([head, *inside[:5]]), 1
    return 'REHEARSAL_NO_BACKUP_DURING_' + what + ' ' + span + ('' if after is None else ' next_backup=' + clock(after)), 0


def read(path):
    with open(path, encoding='utf-8', errors='replace') as handle:
        return handle.read()


def main():
    what, journal, window, output = sys.argv[1:5]
    now = time.time()
    marked = marked_window(read(window), now)
    held = marked if output == '-' else held_window(read(output), marked, now)
    text, code = report(what, held, read(journal))
    print(text)
    return code


if __name__ == '__main__':
    sys.exit(main())
