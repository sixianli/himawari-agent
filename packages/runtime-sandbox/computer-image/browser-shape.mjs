import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { within as answeredWithin } from "./browser-inbox.mjs";
import { onceDrawnAgain } from "./browser-page-scripts.mjs";
import { MOVING_SCALE, takePicture, takeWhatIsShown } from "./browser-picture.mjs";

const run = promisify(execFile);
const PHONE_SYSTEM = "Linux; Android 10; K";

const TALLEST = 4096;

const PICTURE_WITHIN_MS = 10_000;
const PICTURE_AFTER_LEAVING_MS = 500;
const DRAWN_AGAIN_WITHIN_MS = 300;
const SET_RIGHT_WITHIN_MS = 2_000;
const SETTLED_WITHIN_MS = 2_000;
const PICTURE_LOST = "BROWSER_PICTURE_LOST";
const NOTHING_DRAWN_YET = "Unable to capture screenshot";
const DRAWN_YET_AGAIN_MS = 100;

export const DESKTOP = { width: 1280, height: 720, scale: 1, mobile: false };

const within = (value, [least, most]) =>
  typeof value === "number" && Number.isFinite(value) && value >= least && value <= most;

export const isShape = (shape) =>
  !!shape &&
  typeof shape === "object" &&
  [shape.width, shape.height].every(
    (side) => Number.isInteger(side) && within(side, [200, TALLEST]),
  ) &&
  within(shape.scale, [1, 5]) &&
  typeof shape.mobile === "boolean";

export const touched = ({ touch, mobile }) => touch ?? mobile;

export const deskFor = ({ width, height, mobile }) => ({
  ...DESKTOP,
  touch: mobile,
  height: Math.min(TALLEST, Math.round((DESKTOP.width * height) / width)),
});

export const sameShape = (one, other) =>
  touched(one) === touched(other) &&
  ["width", "height", "scale", "mobile"].every((side) => one[side] === other[side]);

const known = new Map();

export function agentsOf(executable) {
  const asked = known.get(executable) ?? askVersion(executable);
  known.set(executable, asked);
  asked.catch(() => known.delete(executable));
  return asked;
}

async function askVersion(executable) {
  const { stdout } = await run(executable, ["--version"], { timeout: 10_000 });
  const major = /(\d+)\.\d+\.\d+\.\d+/u.exec(stdout)?.[1];
  if (!major) throw new Error("BROWSER_VERSION_UNKNOWN");
  return {
    phone: `Mozilla/5.0 (${PHONE_SYSTEM}) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/${major}.0.0.0 Mobile Safari/537.36`,
  };
}

async function answered(page, taking, withinMs = PICTURE_WITHIN_MS) {
  let timer;
  let left;
  const lost = new Promise((_, reject) => {
    const waitFor = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => reject(new Error(PICTURE_LOST)), ms);
    };
    left = (frame) => {
      if (frame === page.mainFrame()) waitFor(PICTURE_AFTER_LEAVING_MS);
    };
    waitFor(withinMs);
    page.on("framenavigated", left);
  });
  try {
    return await Promise.race([taking, lost]);
  } finally {
    clearTimeout(timer);
    page.off("framenavigated", left);
  }
}

export class Turns {
  #last = new WeakMap();

  take(page, work) {
    const turn = this.#before(page).then(work);
    this.#keep(page, turn);
    return turn;
  }

  hold(page) {
    const ready = this.#before(page);
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    this.#keep(
      page,
      ready.then(() => held),
    );
    return { ready, release };
  }

  #before(page) {
    return this.#last.get(page) ?? Promise.resolve();
  }

  #keep(page, turn) {
    this.#last.set(
      page,
      turn.then(
        () => undefined,
        () => undefined,
      ),
    );
  }
}

export class Shapes {
  #context;
  #first;
  #agents;
  #worn = new WeakMap();
  #sessions = new WeakMap();
  #turns = new Turns();
  #unsettled = new WeakSet();

  static options(shape, agents) {
    const { width, height, scale, mobile } = shape;
    return {
      viewport: { width, height },
      deviceScaleFactor: scale,
      isMobile: mobile,
      hasTouch: touched(shape),
      ...(mobile ? { userAgent: agents.phone } : {}),
    };
  }

  constructor(context, first, agents) {
    this.#context = context;
    this.#first = first;
    this.#agents = agents;
  }

  of(page) {
    return this.#worn.get(page) ?? this.#first;
  }

  async wear(page, shape) {
    if (sameShape(this.of(page), shape)) return false;
    this.#worn.set(page, shape);
    await this.#dress(await this.#session(page), shape);
    return true;
  }

  async #dress(own, shape) {
    const { mobile } = shape;
    const userAgent = mobile
      ? this.#agents.phone
      : (await own.send("Browser.getVersion")).userAgent;
    await own.send("Emulation.setTouchEmulationEnabled", { enabled: touched(shape) });
    await this.#measure(own, shape);
    await own.send("Emulation.setUserAgentOverride", {
      userAgent,
      userAgentMetadata: {
        platform: mobile ? "Android" : "Linux",
        platformVersion: "",
        architecture: "",
        model: "",
        mobile,
      },
    });
  }

  #session(page) {
    const session = this.#sessions.get(page) ?? this.#newSession(page);
    this.#sessions.set(page, session);
    session.catch(() => {
      if (this.#sessions.get(page) === session) this.#sessions.delete(page);
    });
    return session;
  }

  async #newSession(page) {
    const own = await this.#context.newCDPSession(page);
    await this.#measure(own, this.of(page));
    return own;
  }

  #measure(session, { width, height, scale, mobile }) {
    return session.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: scale,
      mobile,
      screenWidth: width,
      screenHeight: height,
    });
  }

  sharp(page, cdp, wanted) {
    const taken = this.#alone(page, async (shape) => {
      const startedAt = performance.now();
      if (shape.mobile) this.#unsettled.add(page);
      const data = await takeWhatIsShown(shape.mobile ? await this.#session(page) : cdp, wanted);
      return { data, tookMs: performance.now() - startedAt };
    });
    void this.#settle(page, cdp);
    return taken;
  }

  redraw(page, cdp) {
    return this.#turns.take(page, () => this.#drawAnew(page, cdp));
  }

  #settle(page, cdp) {
    return this.#turns
      .take(page, () => (this.#unsettled.has(page) ? this.#drawAnew(page, cdp) : undefined))
      .catch(() => undefined);
  }

  async #drawAnew(page, cdp) {
    const drawing = async () => {
      const drawn = page.mainFrame().evaluate(onceDrawnAgain, DRAWN_AGAIN_WITHIN_MS);
      const told = await answeredWithin(drawn, DRAWN_AGAIN_WITHIN_MS);
      await takeWhatIsShown(cdp, { format: "jpeg", quality: 1 });
      return told;
    };
    if (await answered(page, drawing(), SETTLED_WITHIN_MS)) this.#unsettled.delete(page);
  }

  finger(page) {
    return this.#turns.hold(page);
  }

  #alone(page, take) {
    return this.#turns.take(page, async () => {
      const shape = this.of(page);
      try {
        return await answered(page, take(shape));
      } catch (error) {
        if (error.message === PICTURE_LOST) await this.#setRight(page, () => this.#startOver(page));
        throw error;
      } finally {
        if (!sameShape(this.of(page), shape))
          await this.#setRight(page, async () =>
            this.#measure(await this.#session(page), this.of(page)),
          );
      }
    });
  }

  async #setRight(page, work) {
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => {
        this.#sessions.delete(page);
        resolve();
      }, SET_RIGHT_WITHIN_MS);
    });
    await Promise.race([work().catch(() => undefined), late]);
    clearTimeout(timer);
  }

  async #startOver(page) {
    const stuck = this.#sessions.get(page);
    this.#sessions.delete(page);
    const fresh = await this.#session(page);
    await this.#dress(fresh, this.of(page));
    await (await stuck)?.detach().catch(() => undefined);
    await this.#dress(fresh, this.of(page));
  }

  async followOpener(page) {
    const opener = await page.opener().catch(() => null);
    if (opener && (await this.wear(page, this.of(opener))))
      await page.reload({ waitUntil: "commit" }).catch(() => undefined);
  }

  async picture(page, { format, quality, timeout }) {
    const cdp = await this.#context.newCDPSession(page);
    const leave = () => cdp.detach().catch(() => undefined);
    const settling = [];
    const take = () => {
      const taken = this.#alone(page, ({ width, scale, mobile }) => {
        if (mobile) return takeWhatIsShown(cdp, { format, quality });
        this.#unsettled.add(page);
        const wide = width * Math.min(scale, MOVING_SCALE);
        return takePicture(cdp, { format, quality, width: wide });
      });
      settling.push(this.#settle(page, cdp));
      return taken;
    };
    const takeOnceDrawn = async () => {
      const giveUpAt = performance.now() + PICTURE_WITHIN_MS;
      for (;;) {
        try {
          return await take();
        } catch (error) {
          if (!error.message.includes(NOTHING_DRAWN_YET) || performance.now() > giveUpAt)
            throw error;
          await delay(DRAWN_YET_AGAIN_MS);
        }
      }
    };
    let timer;
    try {
      const data = await Promise.race([
        takeOnceDrawn().catch((error) => {
          if (error.message === PICTURE_LOST) return takeOnceDrawn();
          throw error;
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("BROWSER_PICTURE_TIMEOUT")), timeout);
        }),
      ]);
      void Promise.all(settling).then(leave);
      return data;
    } catch (error) {
      void leave();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
