import { readFileSync } from "node:fs";

const NEEDED = [
  "maxOutputBytes",
  "maxTextChars",
  "stepImageQuality",
  "navigationTimeoutMs",
  "actionTimeoutMs",
  "settleMs",
  "slowAfterMs",
  "reopenAfterMs",
  "giveUpAfterMs",
];

const [configPath] = process.argv.slice(2);
const browser = JSON.parse(readFileSync(configPath, "utf8")).runPolicy?.browser;
const missing = NEEDED.filter((name) => !Number.isInteger(browser?.[name]));
if (missing.length > 0) {
  console.error(`runPolicy.browser lacks ${missing.join(", ")}`);
  process.exit(1);
}
console.log(JSON.stringify(Object.fromEntries(NEEDED.map((name) => [name, browser[name]]))));
