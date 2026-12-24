import json
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import gates
import judge
import measure
import plan

LIMITS = plan.load("gates.json")


def utterance(begin, end, when="quiet", say="3|你好"):
    return {"say": say, "when": when, "from": begin, "to": end}


def call(utterances, sound, events=(), seconds=60.0, case="x"):
    return {
        "case": case,
        "utterances": list(utterances),
        "sound": list(sound),
        "events": list(events),
        "seconds": seconds,
    }


class ReplyTime(unittest.TestCase):
    def test_counts_from_the_end_of_the_owners_words_to_the_first_sound(self):
        measured, spoke_over = gates.reply_seconds(call([utterance(1.0, 3.0)], [(3.9, 6.0)]))
        self.assertEqual([entry["seconds"] for entry in measured], [0.9])
        self.assertEqual(spoke_over, [])

    def test_a_question_nobody_answers_is_never_not_dropped(self):
        measured, _ = gates.reply_seconds(call([utterance(1.0, 3.0)], []))
        self.assertEqual(measured[0]["seconds"], gates.NEVER)

    def test_an_answer_to_the_next_question_does_not_count_for_this_one(self):
        measured, _ = gates.reply_seconds(
            call([utterance(1.0, 3.0), utterance(12.0, 13.0)], [(13.8, 15.0)])
        )
        self.assertEqual([entry["seconds"] for entry in measured], [gates.NEVER, 0.8])

    def test_talking_over_the_owner_is_listed_and_not_counted_as_fast(self):
        measured, spoke_over = gates.reply_seconds(call([utterance(1.0, 3.0)], [(2.0, 4.0)]))
        self.assertEqual(measured, [])
        self.assertEqual(len(spoke_over), 1)


class InterruptTime(unittest.TestCase):
    def setUp(self):
        self.cut = utterance(10.0, 11.0, when="sounding")

    def test_counts_from_the_owners_first_sound_to_the_cut(self):
        measured, finished = gates.interrupt_seconds(
            call([self.cut], [(6.0, 11.2)], [{"t": 11.2, "type": "yield"}]), 1.5
        )
        self.assertEqual([entry["seconds"] for entry in measured], [1.2])
        self.assertEqual(finished, [])

    def test_talking_on_over_the_owner_is_never(self):
        measured, _ = gates.interrupt_seconds(call([self.cut], [(6.0, 19.0)]), 1.5)
        self.assertEqual(measured[0]["seconds"], gates.NEVER)

    def test_a_reply_that_was_ending_anyway_is_not_a_success(self):
        measured, finished = gates.interrupt_seconds(call([self.cut], [(6.0, 10.4)]), 1.5)
        self.assertEqual(measured, [])
        self.assertEqual(len(finished), 1)

    def test_an_earlier_cut_does_not_count(self):
        measured, _ = gates.interrupt_seconds(
            call([self.cut], [(6.0, 19.0)], [{"t": 9.0, "type": "yield"}]), 1.5
        )
        self.assertEqual(measured[0]["seconds"], gates.NEVER)


class Gates(unittest.TestCase):
    def test_connect_needs_nine_of_ten_within_the_limit(self):
        nine = [{"seconds": 12.0}] * 9
        self.assertEqual(
            gates.score_connect([*nine, {"seconds": 30.0}], LIMITS["connect"])["state"], "过"
        )
        self.assertEqual(
            gates.score_connect([*nine[:8], {"seconds": 30.0}, {"error": "x"}], LIMITS["connect"])[
                "state"
            ],
            "不过",
        )

    def test_connect_does_not_pass_on_too_few_trials_or_count_snapshot_making(self):
        made = {"seconds": 500.0, "madeSnapshot": True}
        result = gates.score_connect([made, *[{"seconds": 5.0}] * 9], LIMITS["connect"])
        self.assertEqual((result["state"], result["samples"]), ("样本不够", 9))
        self.assertEqual(result["madeSnapshot"], [500.0])

    def test_reply_adds_the_way_to_tokyo(self):
        calls = [call([utterance(1.0, 3.0)], [(4.15, 6.0)])] * 30
        self.assertEqual(gates.score_reply(calls, LIMITS["reply"], 0.0)["state"], "过")
        self.assertEqual(gates.score_reply(calls, LIMITS["reply"], 0.1)["state"], "不过")

    def test_meaning_allows_one_wrong_of_thirty_but_not_two(self):
        right = {"kind": "task", "sameMeaning": True, "case": "r"}
        wrong = {"kind": "task", "sameMeaning": False, "case": "w"}
        self.assertEqual(
            gates.score_meaning([*[right] * 29, wrong], LIMITS["meaning"], {})["state"], "过"
        )
        self.assertEqual(
            gates.score_meaning([*[right] * 28, wrong, wrong], LIMITS["meaning"], {})["state"],
            "不过",
        )

    def test_meaning_waits_until_every_unsure_case_has_been_read(self):
        right = {"kind": "task", "sameMeaning": True, "case": "r"}
        unsure = {"kind": "task", "sameMeaning": None, "case": "u"}
        judged = [*[right] * 29, unsure]
        waiting = gates.score_meaning(judged, LIMITS["meaning"], {})
        self.assertEqual((waiting["state"], waiting["needsReading"]), ("样本不够", ["u"]))
        read = {"u": {"sameMeaning": True, "why": "町只错成同音字"}}
        self.assertEqual(gates.score_meaning(judged, LIMITS["meaning"], read)["state"], "过")

    def test_handoff_fails_on_a_single_miss_and_a_caught_drop_is_not_a_miss(self):
        done = {"kind": "task", "delegated": True, "caught": True, "case": "d"}
        caught = {"kind": "task", "delegated": False, "caught": True, "case": "c"}
        missed = {"kind": "task", "delegated": False, "caught": False, "case": "m"}
        passed = gates.score_handoff([*[done] * 29, caught], LIMITS["handoff"])
        self.assertEqual((passed["state"], passed["droppedByFront"]), ("过", ["c"]))
        failed = gates.score_handoff([*[done] * 29, missed], LIMITS["handoff"])
        self.assertEqual((failed["state"], failed["missedAfterCheck"]), ("不过", ["m"]))

    def test_nothing_measured_never_passes(self):
        report = measure.report(Path("/nonexistent"))
        self.assertEqual({gate["state"] for gate in report["gates"]}, {"样本不够"})


class Plan(unittest.TestCase):
    def setUp(self):
        self.calls = plan.build_calls(plan.load("cases.json"))

    def test_there_are_enough_calls_for_every_gate(self):
        steps = [step for item in self.calls for step in item["steps"]]
        self.assertGreaterEqual(
            sum(step["when"] == "quiet" for step in steps), LIMITS["reply"]["minimumSamples"]
        )
        self.assertGreaterEqual(
            sum(step["when"] == "sounding" for step in steps),
            LIMITS["interrupt"]["minimumSamples"],
        )
        self.assertGreaterEqual(
            sum(item["kind"] == "task" for item in self.calls), LIMITS["meaning"]["minimumSamples"]
        )

    def test_case_names_are_unique(self):
        names = [item["id"] for item in self.calls]
        self.assertEqual(len(names), len(set(names)))


class Judge(unittest.TestCase):
    def setUp(self):
        self.asked = []
        self.answer = {"choice": "hand_over", "confidence": 90}
        test = self

        class Model(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["content-length"])))
                test.asked.append((self.path, self.headers["x-api-key"], body))
                content = [{"type": "text", "text": json.dumps(test.answer)}]
                reply = json.dumps({"content": content}).encode()
                self.send_response(200)
                self.send_header("content-length", str(len(reply)))
                self.end_headers()
                self.wfile.write(reply)

            def log_message(self, *_):
                pass

        server = HTTPServer(("127.0.0.1", 0), Model)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        environment = {
            "EVAL_BASE_URL": f"http://127.0.0.1:{server.server_port}/v1",
            "EVAL_API_KEY": "loopback-key",
            "EVAL_MODEL": "some-model",
        }
        patched = mock.patch.dict(os.environ, environment)
        patched.start()
        self.addCleanup(patched.stop)
        self.questions = plan.load("judge-questions.json")

    def test_asks_one_question_and_reads_the_choice_and_how_sure(self):
        self.assertEqual(judge.ask(self.questions, "handOff", {"heard": "明天九点叫我"}), (True, 0.9))
        [(path, key, body)] = self.asked
        self.assertEqual((path, key, body["model"]), ("/v1/messages", "loopback-key", "some-model"))
        self.assertEqual(json.loads(body["messages"][0]["content"]), {"heard": "明天九点叫我"})
        choices = body["output_config"]["format"]["schema"]["properties"]["choice"]["enum"]
        self.assertEqual(choices, ["hand_over", "only_chat"])

    def test_an_answer_outside_the_choices_or_the_scale_is_not_taken(self):
        for answer in ({"choice": "maybe", "confidence": 90}, {"choice": "hand_over", "confidence": 900}):
            self.answer = answer
            with self.subTest(answer=answer), self.assertRaises(RuntimeError):
                judge.ask(self.questions, "handOff", {"heard": "喂"})


if __name__ == "__main__":
    unittest.main()
