import process from "node:process";

function say(event: string, fields: Readonly<Record<string, string>> = {}): void {
  process.stdout.write(
    `${JSON.stringify({ timestamp: new Date().toISOString(), component: "execution-worker", event, ...fields })}\n`,
  );
}

const waiting = setInterval(() => undefined, 60_000);

function leave(signal: "SIGINT" | "SIGTERM"): void {
  clearInterval(waiting);
  process.off("SIGINT", leave);
  process.off("SIGTERM", leave);
  say("service.stopped", { signal });
}

process.once("SIGINT", leave);
process.once("SIGTERM", leave);
say("startup.step", { step: "qualified" });
say("service.ready");
