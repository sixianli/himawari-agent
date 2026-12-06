import process from "node:process";
import { logUnhandledRejections } from "./process-failure-logging.js";
import { runAgentService } from "./service-main.js";

logUnhandledRejections(process, process.stderr);
process.exitCode = await runAgentService(process.argv.slice(2));
