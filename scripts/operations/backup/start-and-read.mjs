import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import process from "node:process";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  buildDeviceTestRequest,
  generateDeviceTestKeyPair,
} from "../../../packages/testing/src/device-test-client.ts";
import { SoftwarePasskey } from "../../../packages/testing/src/passkey-authenticator.ts";

const DEVICE_API = "/api/device/v1";
const ANSWER_WITHIN_MS = 60_000;
const READY_WITHIN_MS = 300_000;
const STOP_WITHIN_MS = 30_000;
const FILES_TO_LOOK_AT = 20;
const WORKER = "himawari-execution-worker";
const AGENT = "himawari-agent-service";

export class ReadBack {
  #origin;
  #address;
  #device;
  #key = generateDeviceTestKeyPair();
  #confirm = generateDeviceTestKeyPair();

  constructor(configuration) {
    this.#origin = configuration.publicOrigin;
    const { listenHost, listenPort, listenSocketPath } = configuration.http;
    this.#address = listenSocketPath
      ? { socketPath: listenSocketPath }
      : { host: listenHost, port: listenPort };
  }

  async #exchange({ method, url, headers, body }) {
    const { host, pathname, search } = new URL(url, this.#origin);
    return new Promise((resolve, reject) => {
      const outgoing = request(
        { ...this.#address, method, path: pathname + search, headers: { ...headers, host } },
        (incoming) => {
          const chunks = [];
          incoming.on("data", (chunk) => chunks.push(chunk));
          incoming.on("error", reject);
          incoming.on("end", () =>
            resolve({ status: incoming.statusCode, body: Buffer.concat(chunks) }),
          );
        },
      );
      outgoing.on("error", reject);
      outgoing.setTimeout(ANSWER_WITHIN_MS, () => outgoing.destroy(new Error("READ_BACK_TIMEOUT")));
      outgoing.end(body);
    });
  }

  async ready() {
    return this.#exchange({ method: "GET", url: "/health/ready", headers: {} }).then(
      ({ status }) => status === 200,
      () => false,
    );
  }

  async #signIn(step, content) {
    const answer = await this.#exchange({
      method: "POST",
      url: `${DEVICE_API}/sign-in/setup/${step}`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(content),
    });
    if (answer.status > 299) throw new Error(`READ_BACK_SIGN_IN_REFUSED ${step} ${answer.status}`);
    return JSON.parse(answer.body.toString("utf8"));
  }

  async signIn(setupCode) {
    const { flowId, publicKey } = await this.#signIn("options", {
      setupCode,
      device: {
        kind: "iphone",
        name: "Restore drill",
        releaseChannel: "direct",
        devicePublicKey: this.#key.publicKeySpkiBase64,
        confirmPublicKey: this.#confirm.publicKeySpkiBase64,
      },
    });
    const credential = new SoftwarePasskey(this.#origin).create(publicKey);
    this.#device = (await this.#signIn("finish", { flowId, credential })).device.id;
  }

  async ask(method, place, { query, body } = {}) {
    const answer = await this.#exchange(
      buildDeviceTestRequest({
        method,
        origin: this.#origin,
        path: `${DEVICE_API}/${place}`,
        ...(query && { query }),
        ...(body && { body: JSON.stringify(body) }),
        deviceId: this.#device,
        deviceKey: this.#key.privateKey,
      }),
    );
    if (answer.status > 299)
      throw new Error(`READ_BACK_REFUSED ${place.split("/")[0]} ${answer.status}`);
    return answer.body;
  }

  async read(gateway, type, payload) {
    const answer = await this.ask("POST", "gateway", {
      body: {
        gateway,
        type,
        messageId: `device-${randomBytes(16).toString("hex")}`,
        ...(gateway === "v2" && { dataClassification: "private", risk: "low" }),
        payload,
      },
    });
    return JSON.parse(answer.toString("utf8")).payload;
  }

  async newestMessage() {
    const { threadId } = (await this.read("thread-v3", "thread.main", {})).thread;
    let newest;
    let count = 0;
    for (let after = 0; after !== null; ) {
      const page = JSON.parse(
        (
          await this.ask("GET", `threads/${threadId}`, { query: `after=${after}&runs=page` })
        ).toString("utf8"),
      ).payload;
      count += page.messages.length;
      newest = page.messages.findLast(({ status }) => status === "committed") ?? newest;
      after = page.messages.length > 0 ? page.nextSequence : null;
    }
    if (!newest) return { messages: count, newestMessageCharacters: 0 };
    const text = JSON.parse(
      (await this.ask("POST", "payloads/text", { body: { refs: [newest.contentRef] } })).toString(
        "utf8",
      ),
    ).items[newest.contentRef]?.text;
    return {
      messages: count,
      newestMessageSequence: newest.sequence,
      newestMessageCharacters: text?.length ?? 0,
    };
  }

  async memories() {
    const { memories } = await this.read("v2", "memory.overview.read", {});
    return {
      memories: memories.length,
      memoryCharacters: memories.reduce((sum, { text }) => sum + text.length, 0),
    };
  }

  async newestAttachment() {
    const { files } = await this.read("v2", "files.section.read", {
      section: null,
      before: null,
      limit: FILES_TO_LOOK_AT,
      search: null,
    });
    const file = files.find(({ deleted, contentPath }) => !deleted && contentPath);
    if (!file) return { attachments: files.length };
    const bytes = await this.ask("GET", file.contentPath.slice(DEVICE_API.length + 1));
    return {
      attachments: files.length,
      attachmentBytes: bytes.length,
      attachmentSha256: createHash("sha256").update(bytes).digest("hex"),
    };
  }

  async everything() {
    return {
      ...(await this.newestMessage()),
      ...(await this.memories()),
      ...(await this.newestAttachment()),
    };
  }
}

async function startAndRead(release, configurationPath) {
  const program = (name) => path.join(release, "bin", name);
  const lastLine = (text) => JSON.parse(text.trim().split("\n").at(-1));
  const himawari = async (...words) => {
    try {
      const { stdout } = await promisify(execFile)(
        program("himawari"),
        [...words, "--config", configurationPath],
        { maxBuffer: 1 << 24 },
      );
      return lastLine(stdout);
    } catch (error) {
      throw new Error(error.stderr ? lastLine(error.stderr).error.code : error.message);
    }
  };
  await himawari("db", "migrate", "--confirm", "APPLY_MIGRATIONS");
  const running = [WORKER, AGENT]
    .filter((name) => existsSync(program(name)))
    .map((name) =>
      spawn(program(name), ["--config", configurationPath, "--profile", "production"], {
        stdio: ["ignore", 2, 2],
      }),
    );
  const ended = running.map((child) => new Promise((resolve) => child.once("exit", resolve)));
  try {
    const himself = new ReadBack(JSON.parse(readFileSync(configurationPath, "utf8")));
    const began = Date.now();
    while (!(await himself.ready())) {
      if (running.some(({ exitCode, signalCode }) => exitCode !== null || signalCode !== null))
        throw new Error("READ_BACK_STOPPED_WHILE_STARTING");
      if (Date.now() - began > READY_WITHIN_MS) throw new Error("READ_BACK_NEVER_READY");
      await wait(500);
    }
    const readyMs = Date.now() - began;
    await himself.signIn((await himawari("sign-in", "setup-code")).setupCode);
    return { readyMs, ...(await himself.everything()) };
  } finally {
    for (const child of running) child.kill("SIGTERM");
    const late = setTimeout(() => {
      for (const child of running) child.kill("SIGKILL");
    }, STOP_WITHIN_MS);
    await Promise.all(ended);
    clearTimeout(late);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [release, configurationPath] = process.argv.slice(2);
  try {
    process.stdout.write(
      `READ_BACK ${JSON.stringify(await startAndRead(release, configurationPath))}\n`,
    );
  } catch (error) {
    process.stderr.write(`${error.stack}\n`);
    process.stdout.write(`READ_BACK_FAILED ${error.message.split("\n")[0]}\n`);
    process.exitCode = 1;
  }
}
