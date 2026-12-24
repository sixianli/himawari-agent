import { randomBytes } from "node:crypto";
import { request } from "node:http";
import {
  buildDeviceTestRequest,
  generateDeviceTestKeyPair,
} from "../../../packages/testing/src/device-test-client.ts";
import { SoftwarePasskey } from "../../../packages/testing/src/passkey-authenticator.ts";
import { pause } from "./browser-at.mjs";

const DEVICE_API = "/api/device/v1";
const ANSWER_WITHIN_MS = 120_000;
const RECONNECT_MS = 250;
const SEND_TRIES = 5;

export function phoneOf({ origin, port, WebSocket }) {
  const keys = generateDeviceTestKeyPair();
  const confirmKeys = generateDeviceTestKeyPair();
  const passkey = new SoftwarePasskey(origin);
  let deviceId = null;

  function exchange({ method, url, headers, body }) {
    const { pathname, search } = new URL(url);
    return new Promise((resolve, reject) => {
      const outgoing = request(
        {
          host: "127.0.0.1",
          port,
          method,
          path: pathname + search,
          headers: { ...headers, host: new URL(origin).host },
        },
        (incoming) => {
          const chunks = [];
          incoming.on("data", (chunk) => chunks.push(chunk));
          incoming.on("error", reject);
          incoming.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            if (incoming.statusCode < 200 || incoming.statusCode > 299)
              reject(new Error(`${pathname} ${incoming.statusCode} ${text.slice(0, 300)}`));
            else resolve(JSON.parse(text));
          });
        },
      );
      outgoing.on("error", reject);
      outgoing.setTimeout(ANSWER_WITHIN_MS, () =>
        outgoing.destroy(new Error(`${pathname} silent`)),
      );
      outgoing.end(body);
    });
  }

  const signed = (method, path, { query, body } = {}) =>
    buildDeviceTestRequest({
      method,
      origin,
      path: `${DEVICE_API}/${path}`,
      ...(query ? { query } : {}),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      deviceId,
      deviceKey: keys.privateKey,
    });
  const get = (path, query) => exchange(signed("GET", path, { query }));
  const post = (path, body) => exchange(signed("POST", path, { body }));
  const unsigned = (path, body) =>
    exchange({
      method: "POST",
      url: new URL(`${DEVICE_API}/${path}`, origin).toString(),
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  async function thread(threadId) {
    const messages = [];
    for (let after = 0; ; ) {
      const { payload } = await get(`threads/${threadId}`, `after=${after}`);
      messages.push(...payload.messages);
      if (payload.nextSequence === null || payload.messages.length === 0)
        return { ...payload, messages };
      after = payload.nextSequence;
    }
  }

  return {
    async signIn(setupCode) {
      const started = await unsigned("sign-in/setup/options", {
        setupCode,
        device: {
          kind: "iphone",
          name: "Browser walk",
          releaseChannel: "direct",
          devicePublicKey: keys.publicKeySpkiBase64,
          confirmPublicKey: confirmKeys.publicKeySpkiBase64,
        },
      });
      const finished = await unsigned("sign-in/setup/finish", {
        flowId: started.flowId,
        credential: passkey.create(started.publicKey),
      });
      deviceId = finished.device.id;
    },

    async saysWhatItIs({ screen, timeZone }) {
      await post("time-zone", { screen, timeZone, usedAt: new Date().toISOString() });
    },

    async mainThread() {
      const { payload } = await post("gateway", {
        gateway: "thread-v3",
        type: "thread.main",
        messageId: `device-${randomBytes(16).toString("hex")}`,
        payload: {},
      });
      return payload.thread.threadId;
    },

    async send(threadId, text) {
      const messageId = randomBytes(16).toString("base64url");
      for (let attempt = 0; attempt < SEND_TRIES; attempt += 1) {
        const { thread: before, runs } = await thread(threadId);
        const known = new Set(runs.map(({ runId }) => runId));
        const { type } = await post("messages", {
          messageId,
          threadId,
          expectedRevision: before.revision,
          text,
        });
        if (type === "thread.command_result") return known;
        if (type !== "thread.conflict") throw new Error(`the message was answered ${type}`);
      }
      throw new Error("the message kept conflicting");
    },

    async newRun(threadId, known) {
      const { runs, messages } = await thread(threadId);
      const run = runs.find(({ runId }) => !known.has(runId));
      if (!run) return null;
      const refs = messages
        .filter(({ runId, role }) => runId === run.runId && role === "agent")
        .map(({ contentRef }) => contentRef);
      const text = async () => {
        if (refs.length === 0) return "";
        const { items } = await post("payloads/text", { refs });
        return refs.map((ref) => items[ref]?.text ?? "").join("\n");
      };
      return { ...run, text };
    },

    watch(threadId, { maxWidth, maxHeight, quality }) {
      const view = { firstFrameMs: null, frame: null, url: null, state: null, control: null };
      const started = Date.now();
      let left = false;
      let socket;
      (async () => {
        while (!left) {
          const { url, headers } = signed("GET", `threads/${threadId}/browser/live`, {
            query: `browser=public&maxHeight=${maxHeight}&maxWidth=${maxWidth}&quality=${quality}`,
          });
          const { host, pathname, search } = new URL(url);
          await new Promise((resolve) => {
            socket = new WebSocket(`ws://127.0.0.1:${port}${pathname}${search}`, {
              headers: { ...headers, host },
            });
            socket.on("error", () => undefined);
            socket.on("close", resolve);
            socket.on("message", (data) => {
              const message = JSON.parse(data.toString());
              if (message.type === "state") {
                view.state = message.state;
                if (message.state.phase === "opening") view.frame = null;
              }
              if (message.type === "control") view.control = message.mode;
              if (message.type !== "frame") return;
              view.firstFrameMs ??= Date.now() - started;
              view.frame = message.data;
              view.url = message.url ?? null;
              socket.send(JSON.stringify({ type: "ack" }));
            });
          });
          if (!left) await pause(RECONNECT_MS);
        }
      })();
      return {
        view,
        async takeOver(waitMs) {
          view.control = null;
          if (socket?.readyState !== 1) return false;
          socket.send(JSON.stringify({ type: "control", mode: "takeover" }));
          for (const until = Date.now() + waitMs; Date.now() < until; await pause(50))
            if (view.control === "takeover") {
              socket.send(JSON.stringify({ type: "control", mode: "view" }));
              return true;
            }
          return false;
        },
        leave() {
          left = true;
          socket?.close();
        },
      };
    },
  };
}
