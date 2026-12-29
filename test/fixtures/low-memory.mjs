import { existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";

const file = process.env["HIMAWARI_TEST_LOW_MEMORY_FILE"];
const realFree = os.freemem;

os.freemem = () => (existsSync(file) ? os.totalmem() * 0.05 : realFree());
syncBuiltinESMExports();
