import { readFileSync } from "node:fs";
import { createConnection } from "node:net";

export const TEST_OWNER = "ops-probe-a";
export const { phone: PHONE } = JSON.parse(
  readFileSync(new URL("./settings.json", import.meta.url), "utf8"),
);
export const ITS_PICTURE = {
  maxWidth: PHONE.screen.width * PHONE.screen.scale,
  maxHeight: PHONE.screen.height * PHONE.screen.scale,
};

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function messageIn(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

export function refOf(answer, pattern, at = 0) {
  const named = [
    ...String(answer.text ?? "").matchAll(/\[((?:f\d+)?e\d+) ([a-z]+) "([^"]*)"/gu),
  ].filter(([, , role, name]) => new RegExp(pattern, "iu").test(`${role} ${name}`));
  if (named[at]) return named[at][1];
  throw new Error(`page ${answer.page?.url} has no ${pattern}`);
}

export function browserAt({ socketPath, ownerId, browser, session }) {
  const stepMs = browser.navigationTimeoutMs * 2 + browser.actionTimeoutMs * 4;
  const liveWaitMs = browser.navigationTimeoutMs;

  function exec(request, { stopAfterMs } = {}) {
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const socket = createConnection(socketPath);
      const chunks = [];
      const finish = (answer) => {
        clearTimeout(timer);
        socket.destroy();
        resolve({ ...answer, ms: Date.now() - started });
      };
      const timer = setTimeout(
        () => finish(stopAfterMs ? { stopped: true } : { failure: "NO_ANSWER" }),
        stopAfterMs ?? stepMs + 30_000,
      );
      socket.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      socket.on("data", (chunk) => {
        chunks.push(chunk);
        if (!chunk.includes(10)) return;
        const reply = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!reply.ok) return finish({ failure: reply.error.code, detail: reply.error.detail });
        const text = Buffer.from(reply.result.stdout, "base64").toString("utf8");
        try {
          const answer = JSON.parse(text);
          finish(
            answer.ok
              ? answer
              : { failure: answer.error.code, detail: answer.error.detail ?? null },
          );
        } catch {
          finish({ failure: "UNREADABLE" });
        }
      });
      socket.once("connect", () =>
        socket.write(
          `${JSON.stringify({
            method: "exec",
            params: {
              ownerId,
              argv: ["himawari-browser"],
              stdin: Buffer.from(
                JSON.stringify({
                  session,
                  place: PHONE,
                  timeoutMs: stepMs,
                  navigationTimeoutMs: browser.navigationTimeoutMs,
                  actionTimeoutMs: browser.actionTimeoutMs,
                  settleMs: browser.settleMs,
                  slowAfterMs: browser.slowAfterMs,
                  reopenAfterMs: browser.reopenAfterMs,
                  giveUpAfterMs: browser.giveUpAfterMs,
                  maxTextChars: browser.maxTextChars,
                  maxDownloadBytes: browser.maxOutputBytes,
                  stepImageQuality: browser.stepImageQuality,
                  ...request,
                }),
              ).toString("base64"),
              allowedDomains: ["*"],
              computer: "browser",
              deadlineAt: new Date(Date.now() + stepMs).toISOString(),
              maxOutputBytes: browser.maxOutputBytes,
            },
          })}\n`,
        ),
      );
    });
  }

  async function step(request) {
    const answer = await exec(request);
    if (answer.failure)
      throw new Error(`${request.action} ${answer.failure} ${String(answer.detail ?? "")}`.trim());
    if (answer.unfinished) throw new Error(`${request.action} unfinished ${answer.unfinished}`);
    return answer;
  }

  function watch() {
    const socket = createConnection(socketPath);
    const view = {
      ready: false,
      frames: 0,
      framesAt: [],
      url: null,
      ended: null,
      control: null,
      spot: null,
      state: null,
      openings: 0,
      frame: null,
    };
    const changed = new Set();
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("error", () => undefined);
    socket.on("close", () => {
      view.ended ??= "closed";
      for (const look of changed) look();
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const message = messageIn(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (message === null) {
          view.ended ??= "unreadable";
          socket.destroy();
          break;
        }
        if (message.type === "ready") view.ready = true;
        if (message.type === "end") view.ended = message.reason;
        if (message.type === "control") view.control = message.mode;
        if (message.type === "spot") view.spot = message.box;
        if (message.type === "state") {
          view.state = message.state;
          if (message.state.phase === "opening") {
            view.openings += 1;
            view.frame = null;
          }
        }
        if (message.type === "frame") {
          view.frames += 1;
          view.framesAt.push(Date.now());
          view.url = message.url ?? null;
          view.frame = message.data;
          socket.write(`${JSON.stringify({ type: "ack" })}\n`);
        }
        for (const look of changed) look();
      }
    });
    socket.once("connect", () =>
      socket.write(
        `${JSON.stringify({ method: "live", params: { ownerId, session, ...ITS_PICTURE, quality: browser.stepImageQuality, controlLimitMs: 600_000, controlWarnMs: 60_000, maxFileBytes: 1 } })}\n`,
      ),
    );
    return {
      view,
      send: (message) => socket.write(`${JSON.stringify(message)}\n`),
      drop: () => socket.destroy(),
      until(what, check, waitMs = liveWaitMs) {
        return new Promise((resolve, reject) => {
          const done = (settle, value) => {
            clearTimeout(timer);
            changed.delete(look);
            settle(value);
          };
          const look = () => {
            if (check(view)) done(resolve);
            else if (view.ended !== null)
              done(reject, new Error(`live view ended ${view.ended} before ${what}`));
          };
          const timer = setTimeout(
            () =>
              done(
                reject,
                new Error(
                  `live view never showed ${what}: ${JSON.stringify({ ...view, frame: undefined, framesAt: undefined })}`,
                ),
              ),
            waitMs,
          );
          changed.add(look);
          look();
        });
      },
    };
  }

  async function watchOnceOpen() {
    const deadline = Date.now() + liveWaitMs;
    for (;;) {
      const live = watch();
      try {
        await live.until("a picture", (view) => view.ready && view.frames > 0);
        return live;
      } catch (error) {
        live.drop();
        if (Date.now() > deadline) throw error;
        await pause(500);
      }
    }
  }

  return { exec, step, watch, watchOnceOpen };
}
