import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]

COMMAND = """#!/usr/bin/env python3
import json, sqlite3, sys
behaviour = json.loads(%r)
command, config = ' '.join(sys.argv[1:3]), json.load(open(sys.argv[4]))
with open(behaviour['seen'], 'a') as seen:
    seen.write(json.dumps({'release': behaviour['release'], 'command': command, 'config': config}) + chr(10))
database = sqlite3.connect(config['stateRoot'] + '/data/product.sqlite')
sequence = int(database.execute("SELECT value FROM schema_metadata WHERE key='current_sequence'").fetchone()[0])
when = 'after' if sequence > 1 else 'before'
if (command + ' ' + when) in behaviour['refuses']:
    print(json.dumps({'error': {'code': behaviour['refuses'][command + ' ' + when]}}), file=sys.stderr)
    sys.exit(1)
if command == 'db migrate':
    database.executescript(behaviour['migration'])
    database.commit()
    sequence = int(database.execute("SELECT value FROM schema_metadata WHERE key='current_sequence'").fetchone()[0])
    print('{"event": "mutation.plan"}')
    print(json.dumps({'currentSequence': sequence, 'applied': behaviour['applied'], 'schemaFingerprint': 'f' * 64}))
else:
    print(json.dumps({'quickCheck': behaviour['quickCheck'], 'schemaSequence': sequence}))
"""
STEP = "INSERT INTO schema_migration_ledger VALUES(2,'second','expand','d2','now'); UPDATE schema_metadata SET value='2' WHERE key='current_sequence';"
TABLES = ('runs', 'threads', 'thread_gateway_events', 'run_coordination_checkpoints', 'model_budget_accounts', 'model_budget_allocations', 'model_invocation_identities', 'run_payload_artifacts')


class CopyCheckTest(unittest.TestCase):
    TAG = '[ADR 0447]'

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.state = self.root / 'state'
        self.database = self.state / 'data' / 'product.sqlite'
        self.database.parent.mkdir(parents=True)
        self.running = sqlite3.connect(self.database)
        self.addCleanup(self.running.close)
        self.running.executescript('PRAGMA journal_mode=WAL; CREATE TABLE schema_metadata(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE schema_migration_ledger(sequence INTEGER PRIMARY KEY, name TEXT, phase TEXT, digest TEXT, applied_at TEXT); CREATE TABLE product_state_records(key TEXT PRIMARY KEY, revision INTEGER, value_json TEXT);' + ''.join('CREATE TABLE ' + name + '(id TEXT PRIMARY KEY, note TEXT);' for name in TABLES))
        self.running.executescript("INSERT INTO schema_metadata VALUES('current_sequence','1'),('minimum_writer_sequence','1'); INSERT INTO schema_migration_ledger VALUES(1,'first','expand','d1','then'); INSERT INTO product_state_records VALUES('host-workspace:directory-grant:a',1,'{}'); INSERT INTO threads VALUES('t1','hello'),('t2',NULL);")

    def applied(self, **change):
        return {'id': '20261222000001', 'milliseconds': 12.4, 'retires': [], 'olderReleaseBreaks': [], **change}

    def release(self, name, old_source='', **behaviour):
        folder = self.root / name
        modules = folder / 'lib/himawari-agent/node_modules'
        persistence = modules / '@himawari-agent/persistence-sqlite/dist'
        persistence.mkdir(parents=True)
        (folder / 'lib/himawari-agent/package.json').write_text('{}')
        (modules / 'better-sqlite3').symlink_to((REPO / 'node_modules/better-sqlite3').resolve())
        (persistence / 'memory.js').write_text(old_source)
        (persistence.parent / 'package.json').write_text('{"type":"module"}')
        (persistence / 'index.js').write_text('export const LATEST_MIGRATION_SEQUENCE = ' + str(behaviour.pop('latest', 2)) + '; export { retiredNamesInUse } from ' + json.dumps((REPO / 'packages/persistence-sqlite/src/schema-shape.ts').as_uri()) + ';')
        command = folder / 'bin/himawari'
        command.parent.mkdir()
        command.write_text(COMMAND % json.dumps({'seen': str(self.root / 'seen'), 'release': name, 'refuses': {}, 'quickCheck': 'ok', 'migration': STEP, 'applied': [self.applied()], **behaviour}))
        command.chmod(0o755)
        configuration = folder / 'config.json'
        configuration.write_text(json.dumps({'from': name, 'stateRoot': str(self.state), 'memory': {'storagePath': str(self.state / 'data/memory')}}))
        return folder, configuration

    def check(self, new=None, old=None):
        before = list(self.running.iterdump())
        prefix, configuration = self.release('new', **(new or {}))
        old_prefix, old_configuration = self.release('old', **(old or {}))
        runuser = self.root / 'runuser'
        runuser.write_text('#!/bin/bash\n[[ "$1" == -u && "$2" == himawari-prod && "$3" == -- ]] || exit 9\nshift 3\nexec "$@"\n')
        runuser.chmod(0o755)
        settings = {'configuration': str(configuration), 'oldConfiguration': str(old_configuration), 'stateRoot': str(self.state), 'uid': os.getuid(), 'gid': os.getgid(), 'account': 'himawari-prod', 'prefix': str(prefix), 'oldPrefix': str(old_prefix), 'node': shutil.which('node'), 'runuser': str(runuser), 'takeoverBudgetMs': 90000}
        child = subprocess.run(['node', str(HERE / 'copy-check.mjs'), json.dumps(settings)], capture_output=True, text=True, check=False)
        self.assertEqual(list(self.running.iterdump()), before)
        self.assertEqual(list(self.root.glob('copy-check-*')), [])
        seen = self.root / 'seen'
        self.calls = [json.loads(line) for line in seen.read_text().splitlines()] if seen.exists() else []
        word, _, rest = (child.stdout + child.stderr).strip().splitlines()[-1].partition(' ')
        self.assertEqual(child.returncode, 0 if word == 'COPY_CHECK_PASSED' else 1)
        return json.loads(rest) if word == 'COPY_CHECK_PASSED' else rest

    def test_the_new_release_migrates_a_copy_and_the_running_one_still_opens_it(self):
        result = self.check()
        self.assertEqual({key: result[key] for key in ('currentSchema', 'targetSchema', 'rehearsal', 'migrationMs')}, {'currentSchema': 1, 'targetSchema': 2, 'rehearsal': {'migrationIds': ['20261222000001'], 'schemaFingerprint': 'f' * 64}, 'migrationMs': 12})
        self.assertEqual([(call['release'], call['command'], call['config']['from']) for call in self.calls], [('old', 'db open-check', 'old'), ('new', 'db migrate', 'new'), ('old', 'db open-check', 'old'), ('new', 'db open-check', 'new')])
        for call in self.calls:
            copied = call['config']
            self.assertNotEqual(copied['stateRoot'], str(self.state))
            self.assertEqual(copied['memory']['storagePath'], copied['stateRoot'] + '/data/memory')

    def test_a_release_with_the_same_tables_copies_nothing(self):
        self.assertEqual(self.check(new={'latest': 1}), {'currentSchema': 1, 'targetSchema': 1})
        self.assertEqual(self.calls, [])

    def test_a_running_release_that_cannot_open_the_unchanged_copy_fails_the_check_itself(self):
        result = self.check(old={'refuses': {'db open-check before': 'SQLITE_STATE_ROOT_LOCKED'}})
        self.assertRegex(result, r'^COPY_CHECK_OLDER_RELEASE_UNREADABLE .*SQLITE_STATE_ROOT_LOCKED')

    def test_a_running_release_that_cannot_open_the_migrated_copy_stops_the_deploy(self):
        result = self.check(old={'refuses': {'db open-check after': 'SQLITE_MIGRATION_UNKNOWN_APPLIED'}})
        self.assertRegex(result, r'^COPY_CHECK_OLDER_RELEASE_SHUT_OUT .*SQLITE_MIGRATION_UNKNOWN_APPLIED')

    def test_a_migration_that_fails_stops_the_deploy(self):
        self.assertRegex(self.check(new={'refuses': {'db migrate before': 'SQLITE_MIGRATION_FAILED'}}), r'^COPY_CHECK_COMMAND_FAILED .*SQLITE_MIGRATION_FAILED')

    def test_a_migration_that_takes_something_away_says_to_split_it(self):
        result = self.check(new={'applied': [self.applied(olderReleaseBreaks=['column threads.note is gone'])]})
        self.assertRegex(result, r'^COPY_CHECK_OLDER_RELEASE_SHUT_OUT .*column threads\.note is gone; ship it in two releases')

    def test_a_retired_table_the_running_release_still_reads_stops_the_deploy(self):
        result = self.check(new={'applied': [self.applied(retires=['old_notes'])]}, old={'old_source': 'database.prepare("SELECT id FROM old_notes")'})
        self.assertRegex(result, r'^COPY_CHECK_OLDER_RELEASE_STILL_USES .*old_notes in persistence-sqlite/dist/memory\.js')

    def test_a_retired_table_the_running_release_no_longer_mentions_passes(self):
        self.assertEqual(self.check(new={'applied': [self.applied(retires=['old_notes'])]}, old={'old_source': 'database.prepare("SELECT id FROM notes")'})['targetSchema'], 2)

    def test_a_migration_as_long_as_the_takeover_may_last_stops_the_deploy(self):
        self.assertRegex(self.check(new={'applied': [self.applied(milliseconds=60000), self.applied(milliseconds=30000)]}), '^COPY_CHECK_MIGRATION_TOO_SLOW ')

    def test_a_migration_that_changes_what_was_there_names_the_columns(self):
        result = self.check(new={'migration': STEP + "UPDATE threads SET note='' WHERE id='t2'; UPDATE product_state_records SET revision=2; UPDATE schema_migration_ledger SET digest='x' WHERE sequence=1;"})
        self.assertRegex(result, r'^COPY_CHECK_CONTENT_CHANGED .*ledger row 1; workspace grants; threads\.note$')

    def test_a_row_that_disappears_is_a_change(self):
        self.assertRegex(self.check(new={'migration': STEP + "DELETE FROM threads WHERE id='t2';"}), r'^COPY_CHECK_CONTENT_CHANGED .*threads\.id')

    def test_added_and_dropped_columns_are_not_a_change_of_the_ones_that_stay(self):
        self.assertEqual(self.check(new={'migration': STEP + "ALTER TABLE threads ADD COLUMN origin TEXT; UPDATE threads SET origin='app'; ALTER TABLE runs DROP COLUMN note;"})['targetSchema'], 2)

    def test_a_migration_that_stops_short_fails_before_the_handover(self):
        self.assertRegex(self.check(new={'latest': 3}), '^COPY_CHECK_SCHEMA_NOT_REACHED ')

    def test_a_damaged_copy_fails(self):
        self.assertRegex(self.check(new={'quickCheck': 'corrupt'}), '^COPY_CHECK_DATABASE_UNHEALTHY ')


if __name__ == '__main__':
    unittest.main(verbosity=2)
