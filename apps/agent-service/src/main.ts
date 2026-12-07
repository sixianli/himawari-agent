import process from "node:process";
import { exitAfterStop } from "./process-exit.js";
import { logUnhandledRejections } from "./process-failure-logging.js";
import { runAgentService } from "./service-main.js";

logUnhandledRejections(process, process.stderr);
exitAfterStop(process, process.stdout, await runAgentService(process.argv.slice(2)));
