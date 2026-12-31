import process from "node:process";
import { exitAfterStop } from "./process-exit.js";
import { logUnhandledRejections } from "./process-failure-logging.js";
import { runAgentService } from "./service-main.js";
import { runTryConnections, TRY_CONNECTIONS_COMMAND } from "./try-connections.js";

logUnhandledRejections(process, process.stderr);
const [command, ...rest] = process.argv.slice(2);
if (command === TRY_CONNECTIONS_COMMAND)
  process.exitCode = await runTryConnections(rest, process.stdout);
else exitAfterStop(process, process.stdout, await runAgentService(process.argv.slice(2)));
