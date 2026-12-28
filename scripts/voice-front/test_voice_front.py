import json
import os
import queue
import sys
import threading
import time
import unittest
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import budget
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


class CutIns(unittest.TestCase):
    def test_a_reply_that_starts_inside_the_owners_pause_is_a_cut_in(self):
        words = [utterance(1.0, 4.0)]
        inside = [{"t": 2.5, "type": "reply.started"}]
        after = [{"t": 4.5, "type": "reply.started"}]
        self.assertEqual(len(gates.cut_ins(call(words, [], inside))), 1)
        self.assertEqual(gates.cut_ins(call(words, [], after)), [])


class InterruptTime(unittest.TestCase):
    def setUp(self):
        self.cut = utterance(10.0, 11.0, when="reading")

    def test_counts_from_the_owners_first_sound_to_the_cut(self):
        measured, finished = gates.interrupt_seconds(
            call([self.cut], [(6.0, 11.2)], [{"t": 11.2, "type": "yield"}]), 1.5
        )
        self.assertEqual([entry["seconds"] for entry in measured], [1.2])
        self.assertEqual(finished, [])

    def test_a_stop_that_starts_again_over_the_owner_is_named(self):
        cut = [{"t": 10.6, "type": "yield"}]
        again, _ = gates.interrupt_seconds(call([self.cut], [(6.0, 10.6), (10.8, 13.0)], cut), 1.5)
        quiet, _ = gates.interrupt_seconds(call([self.cut], [(6.0, 10.6), (11.9, 13.0)], cut), 1.5)
        self.assertEqual([again[0]["startedAgain"], quiet[0]["startedAgain"]], [True, False])

    def test_talking_on_over_the_owner_is_never(self):
        measured, _ = gates.interrupt_seconds(call([self.cut], [(6.0, 19.0)]), 1.5)
        self.assertEqual(measured[0]["seconds"], gates.NEVER)

    def test_a_reply_that_was_ending_anyway_is_not_a_success(self):
        measured, finished = gates.interrupt_seconds(call([self.cut], [(6.0, 10.4)]), 1.5)
        self.assertEqual(measured, [])
        self.assertEqual(len(finished), 1)

    def test_the_answer_to_the_cut_is_not_the_old_reply_talking_on(self):
        started = {"t": 12.4, "type": "reply.started"}
        measured, finished = gates.interrupt_seconds(
            call([self.cut], [(8.6, 9.9), (13.1, 14.1)], [started]), 1.5
        )
        self.assertEqual(measured, [])
        self.assertEqual(len(finished), 1)

    def test_an_earlier_cut_does_not_count(self):
        measured, _ = gates.interrupt_seconds(
            call([self.cut], [(6.0, 19.0)], [{"t": 9.0, "type": "yield"}]), 1.5
        )
        self.assertEqual(measured[0]["seconds"], gates.NEVER)


class Gates(unittest.TestCase):
    def test_connect_needs_nine_of_ten_within_the_limit(self):
        quick, slow, failed = {"seconds": 12.0}, {"seconds": 30.0}, {"error": "x"}
        passed = gates.score_connect([*[quick] * 18, slow, failed], LIMITS["connect"])
        self.assertEqual(passed["state"], "过")
        missed = gates.score_connect([*[quick] * 17, slow, slow, failed], LIMITS["connect"])
        self.assertEqual(missed["state"], "不过")

    def test_connect_does_not_pass_on_too_few_trials_or_count_snapshot_making(self):
        made = {"seconds": 500.0, "madeSnapshot": True}
        result = gates.score_connect([made, *[{"seconds": 5.0}] * 14], LIMITS["connect"])
        self.assertEqual((result["state"], result["samples"]), ("样本不够", 14))
        self.assertEqual(result["madeSnapshot"], [500.0])

    def test_reply_adds_the_way_to_tokyo(self):
        calls = [call([utterance(1.0, 3.0)], [(4.45, 6.0)])] * 30
        self.assertEqual(gates.score_reply(calls, LIMITS["reply"], 0.0)["state"], "过")
        self.assertEqual(gates.score_reply(calls, LIMITS["reply"], 0.1)["state"], "不过")

    def test_reply_from_a_far_card_may_take_a_little_longer(self):
        slower = [call([utterance(1.0, 3.0)], [(4.61, 6.0)])] * 30
        too_slow = [call([utterance(1.0, 3.0)], [(4.75, 6.0)])] * 30
        self.assertEqual(gates.score_reply(slower, LIMITS["reply"], 0.0)["state"], "不过")
        self.assertEqual(gates.score_reply(slower, LIMITS["reply"], 0.0, far=True)["state"], "过")
        self.assertEqual(gates.score_reply(too_slow, LIMITS["reply"], 0.0, far=True)["state"], "不过")

    def test_only_a_card_known_to_be_outside_asia_counts_as_far(self):
        for region, far in (("us-east", True), ("eu-west", True), ("ap-northeast-1", False), (None, False)):
            self.assertEqual(gates.is_far({"place": {"MODAL_REGION": region}}, "ap"), far)
        self.assertFalse(gates.is_far({}, "ap"))

    def test_reply_fails_on_a_single_cut_in(self):
        calm = call([utterance(1.0, 3.0)], [(4.0, 6.0)])
        rude = call([utterance(1.0, 3.0)], [(4.0, 6.0)], [{"t": 2.0, "type": "reply.started"}])
        self.assertEqual(gates.score_reply([calm] * 30, LIMITS["reply"], 0.0)["state"], "过")
        result = gates.score_reply([*[calm] * 30, rude], LIMITS["reply"], 0.0)
        self.assertEqual((result["state"], len(result["cutIns"])), ("不过", 1))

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


class FirstMachineToOpen(unittest.TestCase):
    def machine(self, seconds, made_at=0):
        return {"seconds": seconds, "snapshot": {"takenAt": made_at}}

    def trial(self, *machines):
        return measure.one_trial(100, list(machines), 12)

    def test_a_near_machine_that_opens_in_time_is_used_even_when_the_far_one_was_first(self):
        trial = self.trial(self.machine(11.0), self.machine(9.0))
        self.assertEqual((trial["seconds"], trial["talkedThrough"]), (11.0, 0))
        report = gates.score_connect([trial], LIMITS["connect"])
        self.assertEqual(report["eachMachineAlone"], [9.0, 11.0])

    def test_a_far_machine_that_is_ready_waits_for_the_near_one_only_so_long(self):
        trial = self.trial(self.machine(27.0), self.machine(9.0))
        self.assertEqual((trial["seconds"], trial["talkedThrough"]), (12, 1))
        late = self.trial(self.machine(27.0), self.machine(15.0))
        self.assertEqual((late["seconds"], late["talkedThrough"]), (15.0, 1))

    def test_one_machine_failing_does_not_fail_the_call_but_both_do(self):
        broken = {"error": "x"}
        self.assertEqual(self.trial(broken, self.machine(15.0))["seconds"], 15.0)
        self.assertEqual(self.trial(self.machine(15.0), broken)["seconds"], 15.0)
        self.assertIn("error", self.trial(broken, {}))

    def test_only_the_machine_that_carries_the_call_decides_whether_a_snapshot_was_made(self):
        restored, made = self.machine(9.0, made_at=50), self.machine(500.0, made_at=150)
        self.assertFalse(self.trial(made, restored)["madeSnapshot"])
        self.assertTrue(self.trial(made, {"error": "x"})["madeSnapshot"])

    def test_the_second_machine_is_waited_for_only_a_while_after_the_first(self):
        opened = queue.Queue()
        for after, number in ((0.1, 1), (0.2, 0), (5.0, 2)):
            later = threading.Timer(after, opened.put, [{"number": number}])
            later.start()
            self.addCleanup(later.cancel)
        machines = measure.hear_each_open(opened, [None] * 3, time.monotonic(), 60, 0.5)
        self.assertLess(machines[1]["seconds"], machines[0]["seconds"])
        self.assertEqual(machines[2], {})


class PlacesToRent(unittest.TestCase):
    places = plan.load("front.json")["machine"]["places"]

    def test_every_place_the_server_may_ask_for_is_one_modal_rents_out(self):
        import front_app
        import modal

        for place in self.places:
            self.assertIsInstance(getattr(front_app, place["className"]), modal.Cls)

    def test_only_the_first_place_is_near_and_the_other_may_go_far(self):
        near, far = self.places
        self.assertEqual((near.get("region"), "near" in near), ("ap", False))
        self.assertEqual((far.get("region"), far["near"]["target_location"]), (None, "tokyo"))

    def test_a_place_nobody_rents_out_is_refused(self):
        with self.assertRaisesRegex(SystemExit, "VoiceFrontFar"):
            measure.deployed("Elsewhere")


class WaitingForAMachine(unittest.TestCase):
    def test_every_pool_is_told_apart_and_a_machine_that_never_came_is_the_longest_wait(self):
        near, far = {"MODAL_REGION": "ap-northeast"}, {"MODAL_REGION": "us-west"}
        rounds = [
            {
                "waits": {
                    "a": {"seconds": 2.0, "place": near},
                    "b": {"seconds": 3.0, "place": near},
                }
            },
            {"waits": {"a": {"seconds": 40.0, "place": near}, "b": {"seconds": 4.0, "place": far}}},
            {"waits": {"a": {"error": "x"}, "b": {"seconds": 5.0, "place": far}}},
        ]
        told = gates.pool_waits(rounds, 10)
        self.assertEqual(
            told["a"],
            {
                "asked": 3,
                "within": 1,
                "median": 40.0,
                "slowest": "一直没有",
                "places": {"ap-northeast": 2},
            },
        )
        self.assertEqual(told["b"]["within"], 3)
        self.assertEqual(told["b"]["places"], {"ap-northeast": 1, "us-west": 2})

    def test_two_pools_together_wait_as_long_as_the_quicker_one(self):
        rounds = [
            {"waits": {"a": {"seconds": 40.0}, "b": {"seconds": 4.0}}},
            {"waits": {"a": {"seconds": 3.0}, "b": {"error": "x"}}},
            {"waits": {"a": {"seconds": 30.0}, "b": {"seconds": 30.0}}},
        ]
        self.assertEqual(gates.pool_pairs(rounds, 10), {"a + b": 2})

    def test_asking_more_often_than_the_minutes_allow_is_refused(self):
        self.assertIsNone(measure.too_many_asks(15, 4, 10))
        self.assertIn("10", measure.too_many_asks(16, 4, 10))


class Plan(unittest.TestCase):
    def setUp(self):
        self.calls = plan.build_calls(plan.load("cases.json"))

    def test_there_are_enough_calls_for_every_gate(self):
        steps = [step for item in self.calls for step in item["steps"]]
        self.assertGreaterEqual(
            sum(step["when"] == "quiet" for step in steps), LIMITS["reply"]["minimumSamples"]
        )
        self.assertGreaterEqual(
            sum(step["when"] == "reading" for step in steps),
            LIMITS["interrupt"]["minimumSamples"],
        )
        self.assertGreaterEqual(
            sum(item["kind"] == "task" for item in self.calls), LIMITS["meaning"]["minimumSamples"]
        )

    def test_every_interruption_has_something_long_to_interrupt(self):
        for item in self.calls:
            if item["kind"] == "interrupt":
                for asked, cut in zip(item["steps"][::2], item["steps"][1::2], strict=True):
                    self.assertGreater(len(asked["result"]), 100)
                    self.assertEqual(cut["when"], "reading")

    def test_settings_are_compared_on_words_the_gates_never_use(self):
        tuned = plan.speech_needed(plan.build_tuning(plan.load("cases.json")))
        self.assertFalse(set(tuned) & set(plan.speech_needed(self.calls)))

    def test_case_names_are_unique(self):
        names = [item["id"] for item in self.calls]
        self.assertEqual(len(names), len(set(names)))


class Budget(unittest.TestCase):
    rates = {
        "gpu_hour_cost_l40s": "1.99000",
        "cpu_hour_cost": "0.04730",
        "mem_gib_hour_cost": "0.00800",
    }
    machine = plan.load("front.json")["machine"]

    def test_the_whole_machine_is_priced_with_the_region(self):
        self.assertAlmostEqual(float(budget.hourly_usd(self.rates, self.machine)), 2.8, places=2)
        far = {**self.machine, "places": [{"regionMultiplier": 1}, {"regionMultiplier": 2}]}
        self.assertAlmostEqual(
            float(budget.hourly_usd(self.rates, far)),
            float(budget.hourly_usd(self.rates, self.machine)) / 1.15 * 2,
        )

    def test_the_idle_tail_is_part_of_what_a_run_can_cost(self):
        hour = budget.hourly_usd(self.rates, self.machine)
        idle = len(self.machine["places"]) * self.machine["scaledownSeconds"] / 60
        planned = budget.most_it_can_cost(self.rates, self.machine, 60 - idle)
        self.assertAlmostEqual(float(planned), float(hour))
        self.assertGreater(idle, 0)

    def test_two_machines_use_up_the_minutes_twice_as_fast(self):
        alone, both = measure.Meter(10), measure.Meter(10)
        alone.run(threading.Event().wait, 0.2)
        both.run(threading.Event().wait, 0.2, machines=2)
        self.assertAlmostEqual((600 - both.left) / (600 - alone.left), 2, places=1)

    def test_a_run_that_could_pass_the_free_credit_is_refused(self):
        self.assertIsNone(budget.refusal(Decimal(27), Decimal(3), Decimal(0), 30))
        self.assertIn("不开显卡", budget.refusal(Decimal(27), Decimal("3.01"), Decimal(0), 30))

    def test_any_out_of_pocket_charge_stops_every_run(self):
        self.assertIn("自付", budget.refusal(Decimal(1), Decimal(1), Decimal("0.01"), 30))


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
