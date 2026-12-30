import { runBackupPush } from "./backup-push-command.js";
import { runMagpiePush } from "./magpie-push-command.js";
import { runOutagePush, runTestPush } from "./outage-push-command.js";
import { runTestflightPush } from "./testflight-push-command.js";

export async function runPushCommand(arguments_: readonly string[]): Promise<unknown> {
  if (arguments_[1] === "outage") return runOutagePush(arguments_);
  if (arguments_[1] === "backup") return runBackupPush(arguments_);
  if (arguments_[1] === "testflight") return runTestflightPush(arguments_);
  if (arguments_[1] === "magpie") return runMagpiePush(arguments_);
  if (arguments_[1] === "test") return runTestPush(arguments_);
  throw new Error("PUSH_ARGUMENT_INVALID");
}
