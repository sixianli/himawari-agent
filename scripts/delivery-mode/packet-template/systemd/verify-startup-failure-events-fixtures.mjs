import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./S7-startup-readback.mjs", import.meta.url), "utf8");
const failureStart = source.indexOf("function startupFailureEvents(");
const failureEnd = source.indexOf("\n}\n", failureStart);
assert(failureStart > 0 && failureEnd > failureStart, "STARTUP_FAILURE_EVENTS_FUNCTION_NOT_FOUND");
const startupFailureEvents = new Function(`${source.slice(failureStart, failureEnd + 2)}\nreturn startupFailureEvents;`)();
const from = (pid, ...messages) => messages.map((message) => ({ ...message, _PID: String(pid) }));
const connected = { component: "agent-service", event: "startup.step", step: "worker-connected" };
assert.deepEqual(startupFailureEvents(from(201,
  { component: "agent-service", event: "memory.embedding_catch_up_failed", code: "EMBEDDING_LOCAL_UNAVAILABLE", retryInMs: "30000" },
  { component: "agent-service", event: "memory.embedding_catch_up_failed", code: "EMBEDDING_LOCAL_UNAVAILABLE" },
  { component: "agent-service", event: "magpie-models.discovery_failed", code: "unknown" },
  { component: "agent-service", event: "service.ready" },
)), [], "RETRYABLE_STARTUP_DIAGNOSTICS_MUST_NOT_FAIL_THE_SWITCH");
assert.deepEqual(startupFailureEvents(from(201,
  { component: "pair-supervisor", event: "pair.child_exit", name: "agent", code: 1 },
  { component: "agent-service", event: "sandbox_runtime.content_audit_retryable" },
  { component: "agent-service", event: "service.failed" },
  { component: "agent-service", event: "sandbox.srt_prewarm.failed" },
  { component: "agent-service", event: "authority.lost" },
  { component: "agent-service", event: "future.sync_failed", retryInMs: "1000" },
)), ["pair.child_exit", "sandbox_runtime.content_audit_retryable", "service.failed", "sandbox.srt_prewarm.failed", "authority.lost", "future.sync_failed"], "FATAL_STARTUP_EVENTS_MUST_STILL_FAIL_THE_SWITCH");
assert.deepEqual(startupFailureEvents([
  ...from(201, connected, { component: "agent-service", event: "thread-title.failed", code: "PORT_CONFLICT" }, { component: "agent-service", event: "own_mailbox.failed" }, { component: "agent-service", event: "service.ready" }),
]), [], "BACKGROUND_WORK_AFTER_THE_RELEASE_IS_RUNNING_MUST_NOT_FAIL_THE_SWITCH");
assert.deepEqual(startupFailureEvents([
  ...from(201, { component: "agent-service", event: "future.sync_failed" }, connected, { component: "agent-service", event: "runtime.failed" }, { component: "agent-service", event: "authority.lost" }, { event: "sandbox_runtime.content_audit_failed" }, { component: "agent-service", event: "service.failed" }),
  ...from(202, { component: "execution-worker", event: "sandbox.srt_prewarm.failed" }),
]), ["future.sync_failed", "runtime.failed", "authority.lost", "sandbox_runtime.content_audit_failed", "service.failed", "sandbox.srt_prewarm.failed"], "A_RELEASE_THAT_STOPS_ITSELF_MUST_STILL_FAIL_THE_SWITCH");
process.stdout.write("STARTUP_FAILURE_EVENT_FIXTURES_PASSED 4\n");
