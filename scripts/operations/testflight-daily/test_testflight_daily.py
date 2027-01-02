import datetime
import importlib.util
import io
import json
import os
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("daily", HERE / "himawari-testflight-daily.py")
daily = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(daily)

TOKEN = "github_pat_" + "a" * 40
NOW = datetime.datetime(2026, 12, 12, 22, 50, tzinfo=datetime.timezone.utc)


def iso(minutes_ago):
    return (NOW - datetime.timedelta(minutes=minutes_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


class GitHub:
    def __init__(self, dispatch_statuses, runs):
        outer = self
        self.dispatches = []
        self.seen_authorization = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                outer.dispatches.append((self.path, json.loads(self.rfile.read(length))))
                outer.seen_authorization.append(self.headers.get("Authorization"))
                status = dispatch_statuses[min(len(outer.dispatches) - 1, len(dispatch_statuses) - 1)]
                self.send_response(status)
                self.end_headers()

            def do_GET(self):
                outer.seen_authorization.append(self.headers.get("Authorization"))
                body = json.dumps({"workflow_runs": runs}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *arguments):
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class DailyTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.token_file = os.path.join(self.directory.name, "token")
        Path(self.token_file).write_text(TOKEN + "\n")
        self.servers = []

    def tearDown(self):
        for server in self.servers:
            server.close()
        self.directory.cleanup()

    def run_main(self, mode, dispatch_statuses=(204,), runs=()):
        server = GitHub(list(dispatch_statuses), list(runs))
        self.servers.append(server)
        out, errors = io.StringIO(), io.StringIO()
        code = daily.main(
            [mode, "--token-file", self.token_file, "--state-dir", self.directory.name, "--api", server.url, "--retry-seconds", "0"],
            clock=lambda: NOW,
            out=out,
            errors=errors,
        )
        return code, out.getvalue().strip(), errors.getvalue().strip(), server

    def alert(self):
        path = Path(self.directory.name, "alert.json")
        return json.loads(path.read_text()) if path.exists() else None

    def test_trigger_dispatches_the_daily_run_on_main_with_the_token(self):
        code, out, _, server = self.run_main("trigger")
        self.assertEqual((code, out), (0, "TESTFLIGHT_DAILY_TRIGGERED"))
        self.assertEqual(
            server.dispatches,
            [("/repos/sixianli/himawari-agent/actions/workflows/testflight.yml/dispatches", {"ref": "main", "inputs": {"daily": "true"}})],
        )
        self.assertEqual(server.seen_authorization, ["Bearer " + TOKEN])

    def test_trigger_retries_a_server_error_then_succeeds(self):
        code, out, _, server = self.run_main("trigger", dispatch_statuses=(502, 502, 204))
        self.assertEqual((code, out, len(server.dispatches)), (0, "TESTFLIGHT_DAILY_TRIGGERED", 3))

    def test_trigger_gives_up_at_once_on_a_refused_token(self):
        code, _, errors, server = self.run_main("trigger", dispatch_statuses=(401,))
        self.assertEqual((code, errors, len(server.dispatches)), (1, "TESTFLIGHT_DAILY_DISPATCH_REFUSED_401", 1))
        self.assertEqual(self.alert()["code"], "TESTFLIGHT_DAILY_DISPATCH_REFUSED_401")

    def test_nightly_starts_the_whole_iphone_suite_and_the_mac_build_but_not_the_audit(self):
        code, out, errors, server = self.run_main("nightly")
        self.assertEqual((code, errors), (0, ""))
        self.assertEqual(out, "TESTFLIGHT_DAILY_STARTED nightly main-iphone.yml\nTESTFLIGHT_DAILY_STARTED nightly mac-release.yml")
        self.assertEqual(
            server.dispatches,
            [
                ("/repos/sixianli/himawari-agent/actions/workflows/main-iphone.yml/dispatches", {"ref": "main", "inputs": {"nightly": "true"}}),
                ("/repos/sixianli/himawari-agent/actions/workflows/mac-release.yml/dispatches", {"ref": "main", "inputs": {"mode": "nightly"}}),
            ],
        )

    def test_one_refused_start_at_night_does_not_hold_back_the_other(self):
        code, out, errors, server = self.run_main("nightly", dispatch_statuses=(422, 204))
        self.assertEqual((code, len(server.dispatches)), (1, 2))
        self.assertEqual(errors, "TESTFLIGHT_DAILY_DISPATCH_REFUSED_422 main-iphone.yml")
        self.assertEqual(out, "TESTFLIGHT_DAILY_STARTED nightly mac-release.yml")

    def test_audit_starts_the_accessibility_audit_and_the_scroll_test(self):
        code, out, errors, server = self.run_main("audit")
        self.assertEqual((code, errors), (0, ""))
        self.assertEqual(out, "TESTFLIGHT_DAILY_STARTED audit main-iphone.yml")
        self.assertEqual(
            server.dispatches,
            [("/repos/sixianli/himawari-agent/actions/workflows/main-iphone.yml/dispatches", {"ref": "main", "inputs": {"audit": "true"}})],
        )

    def test_a_refused_start_at_night_fails_the_unit_and_never_alerts_the_phone(self):
        for mode, workflows in (("nightly", ("main-iphone.yml", "mac-release.yml")), ("audit", ("main-iphone.yml",))):
            with self.subTest(mode=mode):
                code, out, errors, server = self.run_main(mode, dispatch_statuses=(404,))
                self.assertEqual((code, out), (1, ""))
                self.assertEqual(errors.splitlines(), [f"TESTFLIGHT_DAILY_DISPATCH_REFUSED_404 {workflow}" for workflow in workflows])
                self.assertEqual((len(server.dispatches), self.alert()), (len(workflows), None))

    def test_a_bad_token_at_night_does_not_alert_the_phone_either(self):
        Path(self.token_file).write_text("not-a-token\n")
        for mode in ("nightly", "audit"):
            with self.subTest(mode=mode):
                code, _, errors, server = self.run_main(mode)
                self.assertEqual((code, errors, server.dispatches, self.alert()), (1, "TESTFLIGHT_DAILY_TOKEN_INVALID", [], None))

    def test_verify_passes_when_today_run_succeeded(self):
        runs = [{"created_at": iso(140), "status": "completed", "conclusion": "success"}]
        code, out, _, server = self.run_main("verify", runs=runs)
        self.assertEqual((code, out, server.dispatches, self.alert()), (0, "TESTFLIGHT_DAILY_OK", [], None))

    def test_verify_with_no_run_today_dispatches_again_and_raises_the_alert(self):
        runs = [{"created_at": iso(60 * 20), "status": "completed", "conclusion": "success"}]
        code, _, errors, server = self.run_main("verify", runs=runs)
        self.assertEqual((code, errors, len(server.dispatches)), (1, "TESTFLIGHT_DAILY_NOT_TRIGGERED_RETRIED", 1))
        event = self.alert()
        self.assertEqual((event["state"], event["code"], event["at"]), ("failed", "TESTFLIGHT_DAILY_NOT_TRIGGERED_RETRIED", "2026-12-12T22:50:00.000Z"))

    def test_verify_reports_a_failed_run_without_dispatching_again(self):
        runs = [{"created_at": iso(140), "status": "completed", "conclusion": "failure"}]
        code, _, errors, server = self.run_main("verify", runs=runs)
        self.assertEqual((code, errors, server.dispatches), (1, "TESTFLIGHT_DAILY_RUN_FAILED", []))

    def test_verify_reports_a_run_that_is_still_going_or_queued(self):
        for status in ("in_progress", "queued"):
            runs = [{"created_at": iso(140), "status": status, "conclusion": None}]
            code, _, errors, _ = self.run_main("verify", runs=runs)
            self.assertEqual((code, errors), (1, "TESTFLIGHT_DAILY_STILL_RUNNING"))

    def test_verify_counts_a_later_successful_run_after_an_earlier_failed_one(self):
        runs = [
            {"created_at": iso(30), "status": "completed", "conclusion": "success"},
            {"created_at": iso(140), "status": "completed", "conclusion": "failure"},
        ]
        self.assertEqual(self.run_main("verify", runs=runs)[:2], (0, "TESTFLIGHT_DAILY_OK"))

    def test_follow_up_says_ready_once_after_a_notice_that_it_was_not(self):
        running = [{"created_at": iso(140), "status": "in_progress", "conclusion": None}]
        done = [{"created_at": iso(140), "status": "completed", "conclusion": "success"}]
        self.run_main("verify", runs=running)
        self.assertEqual(self.alert()["state"], "failed")
        self.run_main("follow-up", runs=running)
        self.assertEqual(self.alert()["state"], "failed")
        code, out, _, _ = self.run_main("follow-up", runs=done)
        self.assertEqual((code, out, self.alert()["state"]), (0, "TESTFLIGHT_DAILY_READY_AFTER_ALL", "ready"))
        self.assertNotIn("code", self.alert())
        code, out, _, _ = self.run_main("follow-up", runs=done)
        self.assertEqual((code, out), (0, ""))

    def test_follow_up_says_nothing_when_the_morning_was_fine_or_github_refuses(self):
        done = [{"created_at": iso(140), "status": "completed", "conclusion": "success"}]
        code, out, _, _ = self.run_main("follow-up", runs=done)
        self.assertEqual((code, out, self.alert()), (0, "", None))

    def test_a_token_that_is_not_a_github_token_is_refused_before_any_request(self):
        Path(self.token_file).write_text("not-a-token\n")
        code, _, errors, server = self.run_main("trigger")
        self.assertEqual((code, errors, server.dispatches), (1, "TESTFLIGHT_DAILY_TOKEN_INVALID", []))

    def test_check_token_never_prints_the_token(self):
        code, out, errors, _ = self.run_main("check-token")
        self.assertEqual((code, out, errors), (0, "TESTFLIGHT_DAILY_TOKEN_OK", ""))
        self.assertNotIn(TOKEN, out)


if __name__ == "__main__":
    unittest.main()
