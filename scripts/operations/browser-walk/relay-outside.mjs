import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { planRelay } from "./plan-relay.mjs";

const settings = JSON.parse(readFileSync(new URL("./settings.json", import.meta.url), "utf8"));
const order = createInterface({ input: process.stdin });
const lines = order[Symbol.asyncIterator]();
const { value: key } = await lines.next();
const { value: token } = await lines.next();
const { value: catalog } = await lines.next();
if (!key || !token || !catalog) throw new Error("the relay needs a key, a token and a catalog");
const relay = await planRelay({
  plans: settings.plans,
  key,
  catalog: JSON.parse(catalog),
  maximumRequests: settings.modelRequestsPerDay,
  accepts: (header) => String(header ?? "").replace(/^Bearer /u, "") === token,
});
console.log(relay.url);
while (!(await lines.next()).done);
await relay.close();
