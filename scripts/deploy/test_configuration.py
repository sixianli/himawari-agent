import copy
import json
from pathlib import Path
import sys
import unittest

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import config_targets
import configuration

INSTANCE = json.loads((HERE.parent / 'delivery-mode/instances/andy-production.json').read_text())
TARGETS = INSTANCE['configTargets']


def serving():
    return {
        'deploymentId': 'production',
        'runtimeDirectory': '/var/lib/himawari/state/runtime/old',
        'http': {'listenHost': '127.0.0.1', 'listenPort': 8400, 'maximumBodyBytes': 1048576},
        'modelDescriptors': [{'ref': 'deepseek-primary', 'role': 'primary', 'secretRef': 'magpie-key', 'contextWindow': 1, 'maxTokens': 1}, {'ref': 'earlier', 'role': 'embedding', 'dimensions': 4096}],
        'memory': {'storagePath': '/var/lib/himawari/state/data/memory', 'dimensions': 4096, 'minimumSimilarity': 0.6},
        'runPolicy': {'version': 'owner', 'publicFetch': {'maximumBytes': 32768}},
        'secretReferences': [{'ref': 'magpie-key', 'version': 'v1', 'purpose': 'model-provider'}, {'ref': 'gone-key', 'version': 'v1', 'purpose': 'model-provider'}, {'ref': 'apple-push', 'version': 'v0', 'purpose': 'old'}, {'ref': 'search', 'version': 'v1', 'purpose': 'thread-search'}],
    }


class ConfigurationTest(unittest.TestCase):
    TAG = '[ADR 0447]'

    def build(self, original=None, **changes):
        return configuration.build(original or serving(), {**INSTANCE, 'configTargets': {**TARGETS, **changes}}, '/var/lib/himawari/state/runtime/new')

    def test_the_new_configuration_is_the_serving_one_with_what_the_instance_file_asks_for(self):
        original = serving()
        built = self.build(original)
        self.assertEqual(original, serving())
        self.assertEqual(built['http'], {'maximumBodyBytes': 1048576, 'listenSocketPath': '/run/himawari/active.sock'})
        self.assertEqual(built['runtimeDirectory'], '/var/lib/himawari/state/runtime/new')
        self.assertEqual(built['modelDescriptors'], [{'ref': 'deepseek-primary', 'role': 'primary', 'secretRef': 'magpie-key', 'contextWindow': 1000000, 'maxTokens': 32768}, TARGETS['embedding']])
        self.assertEqual(built['memory'], {'storagePath': '/var/lib/himawari/state/data/memory', 'dimensions': 1024})
        self.assertEqual((built['runPolicy']['version'], built['runPolicy']['publicFetch']), ('owner', {'maximumBytes': 102400}))
        self.assertEqual(built['speech'], TARGETS['speech'])
        self.assertEqual(built['runPolicy']['browser'], TARGETS['computers']['browser'])

    def test_secrets_are_references_the_configuration_still_uses_and_each_once(self):
        references = {entry['ref']: entry['version'] for entry in self.build()['secretReferences']}
        self.assertEqual(len(self.build()['secretReferences']), len(references))
        self.assertEqual(references, {'magpie-key': 'v1', 'search': 'v1', 'github-app-client': 'v1', 'projects-github': 'v1', 'apple-push': 'v1', 'phone-line': 'v1', 'voice-front-host': 'v1'})

    def test_a_picture_maker_is_written_with_only_the_name_of_its_key(self):
        picture_maker = {'company': 'Meta', 'baseUrl': 'https://api.meta.ai/v1', 'secret': {'ref': 'picture-maker', 'version': 'v1'}, 'model': 'muse-image-2.0', 'size': '1024x1024', 'timeoutMs': 120000, 'usdMicrosPerPicture': 10000, 'mostUsdCentsAMonth': 200}
        looked_at = {**TARGETS['judgments'], 'lookAllowed': {'modelRef': 'magpie:jev/jev-1.16', 'minConfidence': 800, 'timeoutMs': 15000}}
        built = self.build(pictureMaker=picture_maker, judgments=looked_at)
        self.assertEqual(built['pictureMaker'], {**{key: value for key, value in picture_maker.items() if key != 'secret'}, 'secretRef': 'picture-maker'})
        self.assertIn({'ref': 'picture-maker', 'version': 'v1', 'purpose': 'picture-maker', 'scope': 'agent'}, built['secretReferences'])
        self.assertNotIn('pictureMaker', self.build(pictureMaker=None))

    def test_a_section_the_instance_file_sets_is_replaced_whole_and_one_it_leaves_out_stays(self):
        original = {**serving(), 'voiceCall': {'host': {'app': 'rented'}, 'quietSeconds': 60}}
        original['runPolicy']['mailbox'] = {'name': 'kept'}
        built = self.build(original, mailbox=None, embedding=None)
        self.assertEqual(built['voiceCall'], TARGETS['voiceCall'])
        self.assertEqual(built['runPolicy']['mailbox'], {'name': 'kept'})
        self.assertEqual((built['modelDescriptors'][1], built['memory']['dimensions']), (original['modelDescriptors'][1], 4096))

    def test_keys_a_release_no_longer_knows_are_dropped(self):
        original = serving()
        for section, names in config_targets.RETIRED_CONFIGURATION.items():
            holder = original
            for step in section.split('.'):
                holder = holder.setdefault(step, {})
            holder.update({name: 'retired' for name in names})
        self.assertNotIn('retired', list(configuration.texts(self.build(original))))

    def test_building_it_again_changes_nothing(self):
        once = self.build()
        self.assertEqual(self.build(copy.deepcopy(once)), once)

    def test_an_instance_file_that_names_no_such_model_or_an_unknown_setting_is_refused(self):
        for changes in ({'modelRef': 'somebody-else'}, {'notWrittenAnywhere': 1}, {'embedding': {**TARGETS['embedding'], 'surprise': 1}}, {'phone': {'practice': True}}):
            with self.subTest(changes=list(changes)):
                with self.assertRaises(config_targets.ConfigurationRefused):
                    self.build(**changes)


if __name__ == '__main__':
    unittest.main(verbosity=2)
