import json
from pathlib import Path
import re
import sys
import tempfile
import unittest
import unittest.mock

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(HERE))
import config_targets

INSTANCE = json.loads((REPO / 'scripts/delivery-mode/instances/andy-production.json').read_text())


class ConfigTargetsTest(unittest.TestCase):
    SPEECH_TARGET = {'adapter': 'dashscope-qwen-tts', 'magpieModelRef': 'deepseek-primary', 'provider': 'dashscope-intl', 'model': 'qwen3-tts-flash', 'voice': 'Serena', 'languageType': 'Chinese', 'firstAudioTimeoutMs': 1500, 'nextAudioTimeoutMs': 3000, 'maximumCharacters': 600, 'monthly': {'mostUsdCents': 100, 'keptForOneCallUsdCents': 10, 'usdCentsPerTenThousandCharacters': 10}}

    COMPUTERS_TARGET = {'browser': {'maxOutputBytes': 8388608, 'maxTextChars': 20000, 'responseReserveMs': 5000, 'stepImageQuality': 50, 'navigationTimeoutMs': 60000, 'actionTimeoutMs': 5000, 'settleMs': 500, 'slowAfterMs': 8000, 'reopenAfterMs': 20000, 'giveUpAfterMs': 30000, 'publicKeepDays': 30, 'refusalKeepHours': 6, 'handOver': {'controlSeconds': 600, 'warnSeconds': 60}}}

    def test_a_computers_target_turns_on_user_computers_and_the_browser_only(self):
        additions = json.loads(config_targets.run_policy_target(self.COMPUTERS_TARGET))
        paths = json.loads((REPO / 'scripts/operations/computers/settings.json').read_text())['paths']
        self.assertEqual(additions, {'userComputers': {'socketPath': paths['socket'], 'projectModelSocketPath': paths['projectRelaySocket']}, 'browser': self.COMPUTERS_TARGET['browser']})

    def test_a_computers_target_outside_the_supported_shape_is_refused(self):
        self.assertEqual(config_targets.run_policy_target(None), '{}')
        browser = self.COMPUTERS_TARGET['browser']
        for candidate in (
            'computers', {}, {'browser': browser, 'socketPath': '/tmp/x'}, {'browser': {**browser, 'extra': 1}},
            {'browser': {key: value for key, value in browser.items() if key != 'maxTextChars'}},
            {'browser': {**browser, 'maxOutputBytes': -1}}, {'browser': {**browser, 'maxTextChars': 1.5}}, {'browser': {**browser, 'responseReserveMs': True}},
            {'browser': {key: value for key, value in browser.items() if key != 'stepImageQuality'}},
            {'browser': {key: value for key, value in browser.items() if key != 'handOver'}},
            {'browser': {**browser, 'handOver': {**browser['handOver'], 'warnSeconds': 600}}},
            {'browser': {**browser, 'publicKeepDays': 0}}, {'browser': {**browser, 'refusalKeepHours': 0}}, {'browser': {**browser, 'handOver': {**browser['handOver'], 'waitSeconds': 600}}},
            {'browser': {**browser, 'handOver': {**browser['handOver'], 'extra': 1}}},
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_COMPUTERS_TARGET_INVALID'):
                config_targets.run_policy_target(candidate)

    APP_CONNECTIONS_TARGET = [{'name': 'github', 'title': 'GitHub', 'serverUrl': 'https://api.githubcopilot.com/mcp/', 'clientId': 'Iv23fixture', 'clientSecret': {'ref': 'github-app-client', 'version': 'v1'}, 'trustsReadOnlyLabels': True}]
    APP_CONNECTION_SECRET = {'ref': 'github-app-client', 'version': 'v1', 'purpose': 'app-connection-client', 'scope': 'agent'}

    def test_an_app_connections_target_adds_the_connection_and_its_secret_reference_only(self):
        additions = json.loads(config_targets.run_policy_target(self.COMPUTERS_TARGET, self.APP_CONNECTIONS_TARGET))
        self.assertEqual(additions['appConnections'], [{'name': 'github', 'title': 'GitHub', 'serverUrl': 'https://api.githubcopilot.com/mcp/', 'clientId': 'Iv23fixture', 'clientSecretRef': 'github-app-client', 'trustsReadOnlyLabels': True}])
        self.assertEqual(set(additions), {'userComputers', 'browser', 'appConnections'})
        self.assertEqual(json.loads(config_targets.run_policy_target(None, self.APP_CONNECTIONS_TARGET)), {'appConnections': additions['appConnections']})
        self.assertEqual(json.loads(config_targets.secret_references_target(self.APP_CONNECTIONS_TARGET)), [self.APP_CONNECTION_SECRET])
        self.assertEqual(config_targets.secret_references_target(None), '[]')

    def test_an_app_connections_target_outside_the_supported_shape_is_refused(self):
        valid = self.APP_CONNECTIONS_TARGET[0]
        for candidate in (
            [], {}, 'github', [valid, valid], [{**valid, 'name': 'GitHub'}], [{**valid, 'serverUrl': 'http://api.githubcopilot.com/mcp/'}],
            [{**valid, 'clientId': 'has space'}], [{**valid, 'clientSecret': 'plain-secret-value'}], [{**valid, 'clientSecret': {'ref': '../x', 'version': 'v1'}}],
            [{**valid, 'trustsReadOnlyLabels': 'yes'}], [{**valid, 'extra': 1}], [{key: value for key, value in valid.items() if key != 'title'}],
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_APP_CONNECTIONS_TARGET_INVALID'):
                config_targets.run_policy_target(None, candidate)

    APPLE_PUSH_TARGET = {'teamId': 'TEAM123456', 'keyId': 'KEY1234567', 'topics': ['win.example.app'], 'environments': ['development', 'production'], 'secret': {'ref': 'apple-push', 'version': 'v1'}}
    APPLE_PUSH_SECRET = {'ref': 'apple-push', 'version': 'v1', 'purpose': 'apple-push', 'scope': 'agent'}

    def test_an_apple_push_target_adds_only_apple_push_and_its_secret_reference(self):
        additions = json.loads(config_targets.run_policy_target(None, None, self.APPLE_PUSH_TARGET))
        self.assertEqual(additions, {'applePush': {'secretRef': 'apple-push', 'teamId': 'TEAM123456', 'keyId': 'KEY1234567', 'topics': ['win.example.app'], 'environments': ['development', 'production']}})
        self.assertNotIn('webPush', json.loads(config_targets.run_policy_target(self.COMPUTERS_TARGET, self.APP_CONNECTIONS_TARGET, self.APPLE_PUSH_TARGET)))
        self.assertEqual(json.loads(config_targets.secret_references_target(self.APP_CONNECTIONS_TARGET, self.APPLE_PUSH_TARGET)), [self.APP_CONNECTION_SECRET, self.APPLE_PUSH_SECRET])

    PROJECTS_GITHUB_TARGET = {'appId': '4242', 'secret': {'ref': 'projects-github', 'version': 'v1'}}
    PROJECTS_GITHUB_SECRET = {'ref': 'projects-github', 'version': 'v1', 'purpose': 'projects-github', 'scope': 'agent'}

    def test_a_projects_github_target_adds_only_the_app_id_and_its_secret_reference(self):
        additions = json.loads(config_targets.run_policy_target(self.COMPUTERS_TARGET, projects_github=self.PROJECTS_GITHUB_TARGET))
        self.assertEqual(additions['projectsGithub'], {'secretRef': 'projects-github', 'appId': '4242'})
        self.assertEqual(json.loads(config_targets.run_policy_target(None, projects_github=self.PROJECTS_GITHUB_TARGET)), {'projectsGithub': additions['projectsGithub']})
        self.assertNotIn('projectsGithub', json.loads(config_targets.run_policy_target(self.COMPUTERS_TARGET)))
        self.assertEqual(json.loads(config_targets.secret_references_target(None, self.APPLE_PUSH_TARGET, self.PROJECTS_GITHUB_TARGET)), [self.APPLE_PUSH_SECRET, self.PROJECTS_GITHUB_SECRET])

    def test_a_projects_github_target_outside_the_supported_shape_is_refused(self):
        valid = self.PROJECTS_GITHUB_TARGET
        for candidate in (
            {}, 'github', {**valid, 'appId': 4242}, {**valid, 'appId': '0'}, {**valid, 'appId': 'Iv23ct'}, {**valid, 'secret': 'inline-key'},
            {**valid, 'secret': {'ref': '../x', 'version': 'v1'}}, {**valid, 'privateKey': 'x'}, {'appId': '4242'},
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_PROJECTS_GITHUB_TARGET_INVALID'):
                config_targets.run_policy_target(None, projects_github=candidate)

    def test_an_apple_push_target_outside_the_supported_shape_is_refused(self):
        valid = self.APPLE_PUSH_TARGET
        for candidate in (
            {}, 'apple', {**valid, 'teamId': 'team'}, {**valid, 'keyId': 'KEY12345678'}, {**valid, 'topics': []}, {**valid, 'topics': ['a.b', 'a.b']},
            {**valid, 'topics': ['bad topic']}, {**valid, 'environments': ['staging']}, {**valid, 'secret': 'inline-key'}, {**valid, 'secret': {'ref': '../x', 'version': 'v1'}},
            {**valid, 'signingKey': 'x'}, {key: value for key, value in valid.items() if key != 'keyId'},
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_APPLE_PUSH_TARGET_INVALID'):
                config_targets.run_policy_target(None, None, candidate)
        with self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_SECRET_REFERENCE_DUPLICATE'):
            config_targets.secret_references_target(self.APP_CONNECTIONS_TARGET, {**valid, 'secret': {'ref': 'github-app-client', 'version': 'v1'}})

    def test_an_operator_target_adds_only_the_operator_flag(self):
        self.assertEqual(json.loads(config_targets.run_policy_target(None, None, None, True)), {'operator': True})
        self.assertEqual(json.loads(config_targets.run_policy_target(self.COMPUTERS_TARGET, None, None, True))['operator'], True)
        self.assertNotIn('operator', json.loads(config_targets.run_policy_target(self.COMPUTERS_TARGET)))
        self.assertEqual(config_targets.run_policy_target(None), '{}')
        for candidate in (False, 'yes', 1, {}, []):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_OPERATOR_TARGET_INVALID'):
                config_targets.run_policy_target(None, None, None, candidate)

    MAILBOX_TARGET = {'name': 'himawari', 'domain': 'mail.example', 'incomingTokenSha256': 'a' * 64}

    def test_a_mailbox_target_adds_only_the_mailbox(self):
        self.assertEqual(json.loads(config_targets.run_policy_target(None, mailbox=self.MAILBOX_TARGET)), {'mailbox': self.MAILBOX_TARGET})
        self.assertEqual(json.loads(config_targets.run_policy_target(self.COMPUTERS_TARGET, mailbox=self.MAILBOX_TARGET))['mailbox'], self.MAILBOX_TARGET)
        self.assertNotIn('mailbox', json.loads(config_targets.run_policy_target(self.COMPUTERS_TARGET)))
        sending = {**self.MAILBOX_TARGET, 'sendingService': 'oracle'}
        self.assertEqual(json.loads(config_targets.run_policy_target(None, mailbox=sending)), {'mailbox': sending})

    def test_a_mailbox_target_outside_the_supported_shape_is_refused(self):
        valid = self.MAILBOX_TARGET
        for candidate in (
            {}, 'himawari@mail.example', {**valid, 'name': 'Hima Wari'}, {**valid, 'domain': 'mail'}, {**valid, 'domain': 'mail.example/x'},
            {**valid, 'incomingTokenSha256': 'secret'}, {**valid, 'token': 'secret'}, {key: value for key, value in valid.items() if key != 'domain'},
            {**valid, 'sendingService': True}, {**valid, 'sendingService': 'smtp'}, {'sendingService': 'oracle'},
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_MAILBOX_TARGET_INVALID'):
                config_targets.run_policy_target(None, mailbox=candidate)

    JUDGMENT_SETTINGS = {'modelRef': 'magpie:jev/judge', 'minConfidence': 800, 'timeoutMs': 8000}

    def test_a_judgments_target_replaces_the_retired_owner_intent_check(self):
        judgments = {'ownerIntent': self.JUDGMENT_SETTINGS, 'outsideEffect': {**self.JUDGMENT_SETTINGS, 'minConfidence': 900}}
        self.assertEqual(json.loads(config_targets.run_policy_target(None, judgments=judgments)), {'judgments': judgments})
        endings = {'runEnding': self.JUDGMENT_SETTINGS, 'runProof': self.JUDGMENT_SETTINGS}
        self.assertEqual(json.loads(config_targets.run_policy_target(None, judgments=endings)), {'judgments': endings})
        self.assertNotIn('judgments', json.loads(config_targets.run_policy_target(self.COMPUTERS_TARGET)))

    def test_every_judgment_the_production_instance_turns_on_is_accepted(self):
        judgments = INSTANCE['configTargets']['judgments']
        self.assertIn('purchase', judgments)
        self.assertEqual(json.loads(config_targets.run_policy_target(None, judgments=judgments)), {'judgments': judgments})

    def test_picking_old_conversations_must_say_when_it_stops_for_the_plan(self):
        planned = {'recallPick': {**self.JUDGMENT_SETTINGS, 'plan': {'provider': 'opencode-go', 'stopAtPercent': 85}}}
        self.assertEqual(config_targets.judgments_target(planned), planned)

    def test_a_judgments_target_outside_the_supported_shape_is_refused(self):
        valid = self.JUDGMENT_SETTINGS
        plan = {'provider': 'opencode-go', 'stopAtPercent': 85}
        for candidate in (
            {'recallPick': valid}, {'importDuplicate': {**valid, 'plan': plan}},
            *({'recallPick': {**valid, 'plan': wrong}} for wrong in (None, {}, {**plan, 'stopAtPercent': 101}, {**plan, 'stopAtPercent': '85'}, {**plan, 'x': 1})),
            {}, [], {'ownerIntent': valid}, {'outsideEffect': valid}, {'runEnding': valid}, {'runProof': valid}, {'other': valid}, {'importDuplicate': None},
            *({'importDuplicate': {**valid, **change}} for change in ({'modelRef': ''}, {'reasonFirst': True}, {'minConfidence': 1001}, {'minConfidence': True}, {'timeoutMs': 499}, {'secretRef': 'x'})),
            {'importDuplicate': {key: value for key, value in valid.items() if key != 'timeoutMs'}},
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_JUDGMENTS_TARGET_INVALID'):
                config_targets.run_policy_target(None, judgments=candidate)

    def test_a_judgment_kind_added_to_the_service_is_accepted_without_touching_the_deploy_program(self):
        declared = config_targets.JUDGMENT_KINDS_SOURCE.read_text()
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory, 'judgment.ts')
            with unittest.mock.patch.object(config_targets, 'JUDGMENT_KINDS_SOURCE', source):
                source.write_text(declared.replace('  "importDuplicate",\n', '  "importDuplicate",\n  "newKind",\n'))
                target = {'newKind': self.JUDGMENT_SETTINGS}
                self.assertEqual(config_targets.judgments_target(target), target)
                source.write_text(declared)
                with self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_JUDGMENTS_TARGET_INVALID'):
                    config_targets.judgments_target(target)
                source.write_text(declared.replace('["runEnding", "runProof"],', '["runEnding", "runProof"],\n    ["newKind", "importDuplicate"],').replace('  "importDuplicate",\n', '  "importDuplicate",\n  "newKind",\n'))
                with self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_JUDGMENTS_TARGET_INVALID'):
                    config_targets.judgments_target(target)
                source.write_text(re.sub(r'export const JUDGMENTS_USED_TOGETHER', 'export const OTHER_PAIRS', declared))
                with self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_JUDGMENT_PAIRS_UNREADABLE'):
                    config_targets.judgments_target({'importDuplicate': self.JUDGMENT_SETTINGS})
                source.write_text('export const OTHER = [];')
                with self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_JUDGMENT_KINDS_UNREADABLE'):
                    config_targets.judgments_target(target)

    def test_a_run_endings_target_adds_only_whether_to_go_on(self):
        for go_on in (True, False):
            self.assertEqual(json.loads(config_targets.run_policy_target(None, run_endings={'goOn': go_on})), {'runEndings': {'goOn': go_on}})
        self.assertNotIn('runEndings', json.loads(config_targets.run_policy_target(self.COMPUTERS_TARGET)))
        for candidate in ({}, True, {'goOn': 1}, {'goOn': 'yes'}, {'goOn': True, 'times': 2}):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_RUN_ENDINGS_TARGET_INVALID'):
                config_targets.run_policy_target(None, run_endings=candidate)

    def test_a_project_pace_target_adds_only_the_two_waits(self):
        pace = {'quietMinutes': 15, 'commandMinutes': 60}
        self.assertEqual(json.loads(config_targets.run_policy_target(None, project_pace=pace)), {'projectPace': pace})
        self.assertNotIn('projectPace', json.loads(config_targets.run_policy_target(self.COMPUTERS_TARGET)))
        for candidate in ({}, 15, {'quietMinutes': 15}, {**pace, 'quietMinutes': 0}, {**pace, 'commandMinutes': 10}, {**pace, 'quietMinutes': True}, {**pace, 'times': 2}):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_PROJECT_PACE_TARGET_INVALID'):
                config_targets.run_policy_target(None, project_pace=candidate)

    def test_a_speech_target_outside_the_supported_shape_is_refused(self):
        self.assertEqual(config_targets.speech_target(None), 'null')
        self.assertEqual(json.loads(config_targets.speech_target(self.SPEECH_TARGET)), self.SPEECH_TARGET)
        valid = self.SPEECH_TARGET
        own_address = {**{key: value for key, value in valid.items() if key != 'magpieModelRef'}, 'baseUrl': 'https://dashscope-intl.aliyuncs.com', 'secretRef': 'dashscope-key'}
        self.assertEqual(json.loads(config_targets.speech_target(own_address)), own_address)
        missing_voice = {key: value for key, value in valid.items() if key != 'voice'}
        for candidate in (
            {**valid, 'adapter': 'openai-tts'}, {**valid, 'provider': 'dashscope/../x'}, {**valid, 'provider': 'Upper'},
            {**valid, 'voice': 'has space'}, {**valid, 'languageType': 'zh-CN'}, {**valid, 'firstAudioTimeoutMs': 100},
            {**valid, 'firstAudioTimeoutMs': 1500.0}, {**valid, 'maximumCharacters': 601}, {**valid, 'maximumCharacters': True},
            {**valid, 'endpoint': 'https://example.com'}, missing_voice, 'speech', {**valid, 'nextAudioTimeoutMs': 100}, {**valid, 'monthly': None},
            {**valid, 'monthly': {**valid['monthly'], 'mostUsdCents': 5}}, {**valid, 'monthly': {**valid['monthly'], 'usdCentsPerTenThousandCharacters': 0}},
            {**own_address, 'baseUrl': 'http://voice.example'}, {**own_address, 'baseUrl': 'https://key@voice.example'}, {**own_address, 'magpieModelRef': 'primary'},
            {key: value for key, value in own_address.items() if key != 'secretRef'},
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_SPEECH_TARGET_INVALID'):
                config_targets.speech_target(candidate)

    VOICE_CALL_PLAN = {'provider': 'opencode-go', 'stopAtPercent': 90, 'windows': ['7 days', 'Month']}
    VOICE_CALL_TARGET = {'quietSeconds': 180}
    VOICE_CALL_FAST_TARGET = {**VOICE_CALL_TARGET, 'fastWhilePlanLasts': VOICE_CALL_PLAN}
    VOICE_CALL_SEEING_TARGET = {**VOICE_CALL_TARGET, 'view': {'keepSeconds': 5, 'keepPictures': 4}}

    def test_a_voice_call_target_replaces_the_whole_voice_section_and_needs_no_key(self):
        self.assertEqual(json.loads(config_targets.voice_call_target(self.VOICE_CALL_FAST_TARGET)), self.VOICE_CALL_FAST_TARGET)
        voice_call = config_targets.voice_call_target(self.VOICE_CALL_TARGET)
        self.assertEqual(json.loads(voice_call), self.VOICE_CALL_TARGET)

    def test_a_voice_call_target_can_let_himawari_see_during_a_call(self):
        voice_call = config_targets.voice_call_target(self.VOICE_CALL_SEEING_TARGET)
        self.assertEqual(json.loads(voice_call), self.VOICE_CALL_SEEING_TARGET)

    PICTURE_MAKER_TARGET = {'company': 'Meta', 'baseUrl': 'https://api.meta.ai/v1', 'secret': {'ref': 'picture-maker', 'version': 'v1'}, 'model': 'muse-image-2.0', 'size': '1024x1024', 'timeoutMs': 120000, 'usdMicrosPerPicture': 10000, 'mostUsdCentsAMonth': 200}
    LOOKED_AT = {'lookAllowed': {'modelRef': 'magpie:jev/jev-1.16', 'minConfidence': 800, 'timeoutMs': 15000}}

    def test_a_picture_maker_target_adds_the_company_and_only_the_name_of_its_key(self):
        picture_maker, secrets = config_targets.picture_maker_target(self.PICTURE_MAKER_TARGET, self.LOOKED_AT)
        expected = {**{key: value for key, value in self.PICTURE_MAKER_TARGET.items() if key != 'secret'}, 'secretRef': 'picture-maker'}
        self.assertEqual(picture_maker, expected)
        self.assertEqual(secrets, [{'ref': 'picture-maker', 'version': 'v1', 'purpose': 'picture-maker', 'scope': 'agent'}])
        self.assertEqual(json.loads(config_targets.secret_references_target(None, picture_maker=self.PICTURE_MAKER_TARGET, judgments=self.LOOKED_AT)), secrets)

    def test_a_picture_maker_target_that_is_wrong_or_not_looked_at_is_refused(self):
        self.assertEqual(config_targets.picture_maker_target(None), (None, []))
        for change in ({'company': ''}, {'baseUrl': 'http://api.meta.ai/v1'}, {'size': '1024x768'}, {'timeoutMs': 999}, {'usdMicrosPerPicture': -1}, {'mostUsdCentsAMonth': True}, {'secret': {'ref': 'picture-maker'}}, {'key': 'sk'}):
            with self.subTest(change=change), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_PICTURE_MAKER_TARGET_INVALID'):
                config_targets.picture_maker_target({**self.PICTURE_MAKER_TARGET, **change}, self.LOOKED_AT)
        with self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_PICTURE_MAKER_NOT_LOOKED_AT'):
            config_targets.picture_maker_target(self.PICTURE_MAKER_TARGET, {})

    def test_a_voice_call_target_outside_the_supported_shape_is_refused(self):
        self.assertEqual(config_targets.voice_call_target(None), 'null')
        valid = self.VOICE_CALL_FAST_TARGET
        plan = self.VOICE_CALL_PLAN
        broken_plans = [None, {}, {**plan, 'provider': ''}, {**plan, 'stopAtPercent': 0}, {**plan, 'stopAtPercent': 101}, {**plan, 'windows': []}, {**plan, 'windows': ['Month', 'Month']}, {**plan, 'windows': [' ']}, {**plan, 'extra': 1}]
        view = self.VOICE_CALL_SEEING_TARGET['view']
        broken_views = [None, {}, {'keepSeconds': 5}, {**view, 'keepSeconds': 0}, {**view, 'keepSeconds': 31}, {**view, 'keepPictures': 17}, {**view, 'keepPictures': True}, {**view, 'extra': 1}]
        for candidate in (*({**valid, 'view': broken} for broken in broken_views), {}, {'fastWhilePlanLasts': plan}, *({**valid, 'fastWhilePlanLasts': broken} for broken in broken_plans), {**valid, 'frontWaitSeconds': 60}, {**valid, 'quietSeconds': 5}, {**valid, 'quietSeconds': True}, {**valid, 'talkModelRef': 'magpie:opencode-go/fast'}, 'voice', []):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_VOICE_CALL_TARGET_INVALID'):
                config_targets.voice_call_target(candidate)

    PHONE_TARGET = {'number': '+815012345678', 'country': 'JP', 'timeZone': 'Asia/Tokyo', 'rates': {'FIXED_LINE': {'yenHundredths': 1056, 'everySeconds': 180}}, 'mostYenAMonth': 1500, 'mostMinutesACall': 10, 'lateByMostMinutes': 60, 'talkModelRef': 'magpie:some/talker', 'translateModelRef': 'magpie:some/talker'}

    def test_a_phone_target_adds_the_line_the_machine_and_both_keys(self):
        phone, secrets = config_targets.phone_target(self.PHONE_TARGET)
        scripts = REPO / 'scripts'
        front = json.loads((scripts / 'phone-front/phone-front.json').read_text())
        line = json.loads((scripts / 'phone-line/phone-line.json').read_text())
        self.assertEqual({key: phone[key] for key in self.PHONE_TARGET}, self.PHONE_TARGET)
        self.assertEqual(phone['line'], {'url': 'http://127.0.0.1:' + str(line['port']), 'user': line['user'], 'secretRef': 'phone-line', 'endpoint': 'PJSIP/{number}@line', 'ringSeconds': line['ringSeconds'], 'incomingApp': line['incoming']['app']})
        self.assertEqual({key: phone['front'][key] for key in ('app', 'className', 'method', 'secretRef', 'monthlyCreditMicros', 'waitSeconds')}, {'app': front['app'], 'className': 'PhoneFront', 'method': 'serve', 'secretRef': 'voice-front-host', 'monthlyCreditMicros': front['monthlyCapUsd'] * 1_000_000, 'waitSeconds': front['waitForGpuSeconds']})
        self.assertEqual([machine['gpu'] for machine in phone['front']['machines']], ['L4', 'A10G'])
        self.assertEqual(secrets, [{'ref': purpose, 'version': 'v1', 'purpose': purpose, 'scope': 'agent'} for purpose in ('phone-line', 'voice-front-host')])

    def test_a_practice_phone_target_rings_the_practice_extension_and_may_cost_nothing(self):
        line = json.loads((REPO / 'scripts/phone-line/phone-line.json').read_text())
        free = {'FIXED_LINE': {'yenHundredths': 0, 'everySeconds': 60}}
        phone, _ = config_targets.phone_target({**self.PHONE_TARGET, 'rates': free, 'practice': True})
        self.assertEqual(phone['line']['endpoint'], line['practiceEndpoint'])
        self.assertNotIn('practice', phone)
        self.assertEqual(config_targets.phone_target({**self.PHONE_TARGET, 'practice': False})[0]['line']['endpoint'], line['endpoint'])

    def test_a_phone_target_outside_the_supported_shape_is_refused(self):
        self.assertEqual(config_targets.phone_target(None), (None, []))
        valid = self.PHONE_TARGET
        missing_rates = {key: value for key, value in valid.items() if key != 'rates'}
        for candidate in ({**valid, 'number': '05012345678'}, {**valid, 'rates': {}}, {**valid, 'rates': {'FIXED_LINE': {'yenHundredths': 0, 'everySeconds': 180}}}, {**valid, 'mostYenAMonth': True}, {**valid, 'practice': 'yes'}, {**valid, 'password': 'x'}, missing_rates, 'phone', []):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_PHONE_TARGET_INVALID'):
                config_targets.phone_target(candidate)
        with self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_PHONE_CALL_LONGER_THAN_THE_MACHINE_STAYS'):
            config_targets.phone_target({**valid, 'mostMinutesACall': 15})

    def test_p3_1_an_embedding_target_outside_the_local_policy_is_refused(self):
        valid = {'ref': 'local-embedding', 'role': 'embedding', 'provider': 'local-onnx', 'model': 'jina-embeddings-v5-text-small-retrieval-int8', 'version': 'v', 'disclosure': 'local_only', 'secretRef': None, 'capabilities': ['embedding'], 'cost': {'input': 0, 'output': 0, 'cacheRead': 0, 'cacheWrite': 0}, 'dimensions': 1024, 'artifactSha256': 'a' * 64}
        self.assertEqual(config_targets.embedding_target(None), 'null')
        self.assertEqual(json.loads(config_targets.embedding_target(valid)), valid)
        missing_cost = {key: value for key, value in valid.items() if key != 'cost'}
        for candidate in (
            {**valid, 'secretRef': 'some-key'}, {**valid, 'provider': 'some-gateway'}, {key: value for key, value in valid.items() if key != 'artifactSha256'}, {**valid, 'disclosure': 'external_remote'}, {**valid, 'artifactSha256': 'short'},
            {**valid, 'artifactSha256': '0' * 64}, {**valid, 'role': 'primary'}, {**valid, 'dimensions': 0}, {**valid, 'dimensions': 768},
            {**valid, 'unknown': 1}, {**valid, 'model': "it's"}, {**valid, 'model': 'unknown-model'}, missing_cost,
            {**valid, 'cost': {**valid['cost'], 'input': 1}}, {**valid, 'capabilities': ['text']},
            {**valid, 'artifactSha256': int('1' * 64)}, {**valid, 'version': 'has space'},
            {**valid, 'capabilities': ['embedding', 3]}, {**valid, 'cost': {**valid['cost'], 'input': -1}}, {**valid, 'cost': {**valid['cost'], 'input': True}},
            {**valid, 'disclosure': 'public'}, {**valid, 'secretRef': 'bad ref'},
            {**valid, 'allowedDataClassifications': ['private', 'private']}, {**valid, 'capabilities': ['embedding', 'embedding']},
            {**valid, 'capabilities': ['embedding', 'image input']}, {**valid, 'cost': {**valid['cost'], 'input': float('inf')}},
            {**valid, 'cost': {**valid['cost'], 'input': 10 ** 400}}, {**valid, 'allowedDataClassifications': ['private', ['nested']]},
        ):
            with self.subTest(candidate=candidate), self.assertRaisesRegex(config_targets.ConfigurationRefused, 'PACKET_EMBEDDING_TARGET_INVALID'):
                config_targets.embedding_target(candidate)

    def test_p3_1_deploy_embedding_profiles_match_the_runtime_profiles(self):
        source = (REPO / 'packages/application/src/embedding-profiles.ts').read_text()
        found = {}
        for block in re.findall(r'Object\.freeze\(\{(.*?)\}\)', source, re.S):
            model = re.search(r'model: "([^"]+)"', block)
            provider = re.search(r'provider: (\w+)', block)
            dims = re.search(r'dimensions: Object\.freeze\(\[([\d, ]+)\]\)', block)
            if model and provider and dims:
                name = {'LOCAL_ONNX_EMBEDDING_PROVIDER': 'local-onnx'}[provider.group(1)]
                found[(name, model.group(1))] = tuple(int(value) for value in dims.group(1).split(','))
        self.assertEqual(found, config_targets.EMBEDDING_PROFILES)


if __name__ == '__main__':
    unittest.main(verbosity=2)
