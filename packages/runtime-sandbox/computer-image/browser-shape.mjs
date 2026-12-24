import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { MOVING_SCALE, takePicture, takeWhatIsShown } from "./browser-picture.mjs";

const run = promisify(execFile);
const PHONE_SYSTEM = "Linux; Android 10; K";

const TALLEST = 4096;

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
    const { mobile } = shape;
    const own = await this.#session(page);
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
    return true;
  }

  #session(page) {
    const session = this.#sessions.get(page) ?? this.#context.newCDPSession(page);
    this.#sessions.set(page, session);
    session.catch(() => this.#sessions.delete(page));
    return session;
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
    return this.#alone(page, async (shape) => {
      const startedAt = performance.now();
      const data = shape.mobile
        ? await takeWhatIsShown(await this.#measured(page, shape), wanted)
        : await takePicture(cdp, wanted);
      return { data, tookMs: performance.now() - startedAt };
    });
  }

  async #measured(page, shape) {
    const own = await this.#session(page);
    if (!this.#worn.has(page)) {
      this.#worn.set(page, shape);
      await this.#measure(own, shape);
    }
    return own;
  }

  finger(page) {
    return this.#turns.hold(page);
  }

  #alone(page, take) {
    return this.#turns.take(page, async () => {
      const shape = this.of(page);
      try {
        return await take(shape);
      } finally {
        if (!sameShape(this.of(page), shape))
          await this.#measure(await this.#session(page), this.of(page)).catch(() => undefined);
      }
    });
  }

  async followOpener(page) {
    const opener = await page.opener().catch(() => null);
    if (opener && (await this.wear(page, this.of(opener))))
      await page.reload({ waitUntil: "commit" }).catch(() => undefined);
  }

  async picture(page, { format, quality, timeout }) {
    const cdp = await this.#context.newCDPSession(page);
    let timer;
    try {
      return await Promise.race([
        this.#alone(page, ({ width, scale, mobile }) =>
          mobile
            ? takeWhatIsShown(cdp, { format, quality })
            : takePicture(cdp, { format, quality, width: width * Math.min(scale, MOVING_SCALE) }),
        ),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("BROWSER_PICTURE_TIMEOUT")), timeout);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      cdp.detach().catch(() => undefined);
    }
  }
}
