import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { ReadBack } from "../../operations/backup/start-and-read.mjs";

const [release, configurationPath] = process.argv.slice(2);
const himself = new ReadBack(JSON.parse(readFileSync(configurationPath, "utf8")));
const { setupCode } = JSON.parse(
  execFileSync(
    path.join(release, "bin/himawari"),
    ["sign-in", "setup-code", "--config", configurationPath],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .at(-1),
);
await himself.signIn(setupCode);
const send = async (place, body) => JSON.parse(await himself.ask("POST", place, { body }));
const { thread } = await himself.read("thread-v3", "thread.main", {});
const file = randomBytes(1500);
const { uploadId } = await send("files/begin", {
  requestId: randomBytes(16).toString("base64url"),
  threadId: thread.threadId,
  name: "rehearsal.bin",
  bytes: file.length,
  sha256: createHash("sha256").update(file).digest("hex"),
});
await send("files/chunk", { uploadId, offset: 0, data: file.toString("base64") });
const { ref, original } = await send("files/complete", { uploadId });
await send("messages", {
  messageId: `device-message-${randomBytes(8).toString("hex")}`,
  threadId: thread.threadId,
  expectedRevision: thread.revision,
  text: `演练里说的一句话\n\n<file name="rehearsal.bin" ref="${ref}" bytes="${file.length}" kind="file" original="${original}"/>`,
});
process.stdout.write(
  `REHEARSAL_SAID ${JSON.stringify({ attachmentSha256: createHash("sha256").update(file).digest("hex") })}\n`,
);
