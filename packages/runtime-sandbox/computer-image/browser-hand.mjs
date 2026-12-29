import { upwards } from "./browser-page-scripts.mjs";

const CHROMIUM_FINGER_STOPPED_MS = 60;
const LEAST_MOVE = 0.5;
const REAL_FINGER_EVERY_MS = 17;

export const MOUSE_TAKES_OVER_AFTER = 24;

const FINGER_LISTENERS = new Set(["touchstart", "touchmove", "pointerdown", "pointermove"]);

export async function dragsOnlyByMouse(cdp, { x, y }) {
  const { backendNodeId } = await cdp.send("DOM.getNodeForLocation", { x, y });
  const { object } = await cdp.send("DOM.resolveNode", { backendNodeId });
  const { result: path } = await cdp.send("Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration: String(upwards),
  });
  const { result: nodes } = await cdp.send("Runtime.getProperties", {
    objectId: path.objectId,
    ownProperties: true,
  });
  for (const { value } of nodes.filter(({ name }) => /^\d+$/u.test(name))) {
    const { listeners } = await cdp.send("DOMDebugger.getEventListeners", {
      objectId: value.objectId,
    });
    if (listeners.some(({ type }) => FINGER_LISTENERS.has(type))) return false;
    if (listeners.some(({ type }) => type === "mousedown")) return true;
  }
  return false;
}

class Mouse {
  #cdp;
  #down = false;

  constructor(cdp) {
    this.#cdp = cdp;
  }

  get gliding() {
    return false;
  }

  async down(x, y) {
    this.#down = true;
    await this.#send("mousePressed", x, y, { button: "left", buttons: 1, clickCount: 1 });
  }

  async move(x, y) {
    if (this.#down) await this.#send("mouseMoved", x, y, { button: "left", buttons: 1 });
  }

  async up(x, y) {
    if (!this.#down) return;
    this.#down = false;
    await this.#send("mouseReleased", x, y, { button: "left", buttons: 0, clickCount: 1 });
  }

  async stopMoving() {}

  async hover(x, y) {
    await this.#send("mouseMoved", x, y);
  }

  async letGo(x, y) {
    await this.up(x, y);
  }

  leave() {}

  #send(type, x, y, rest) {
    return this.#cdp.send("Input.dispatchMouseEvent", { type, x, y, ...rest });
  }
}

class Finger {
  #open;
  #session;
  #gliding = false;
  #slidAt = 0;
  #slides = [];
  #sliding = Promise.resolve();

  constructor(open) {
    this.#open = open;
    this.#session = open();
  }

  get gliding() {
    return this.#gliding;
  }

  async down(x, y) {
    await this.#touch("touchStart", [{ x, y }]);
  }

  async move(x, y, at) {
    if (this.#gliding) this.#slide("mouseMoved", x, y, at);
    else await this.#touch("touchMove", [{ x, y }]);
  }

  async up(x, y, at) {
    if (this.#gliding) this.#slide("mouseReleased", x, y, at);
    else await this.#touch("touchEnd", []);
  }

  async stopMoving(x, y) {
    await new Promise((resolve) => setTimeout(resolve, CHROMIUM_FINGER_STOPPED_MS));
    await this.move(x + LEAST_MOVE, y, Date.now());
  }

  async hover() {}

  async letGo() {
    if (this.#gliding) await this.leave();
    else await this.#touch("touchCancel", []);
  }

  glide(x, y, at) {
    void this.leave();
    this.#gliding = true;
    this.#slidAt = 0;
    this.#session = this.#open();
    this.#send("Emulation.setEmitTouchEventsForMouse", {
      enabled: true,
      configuration: "mobile",
    }).catch(() => undefined);
    this.#slide("mousePressed", x, y, at);
  }

  async leave() {
    const session = this.#session;
    if (this.#gliding) {
      await this.#sliding;
      this.#send("Emulation.setEmitTouchEventsForMouse", { enabled: false }).catch(() => undefined);
    }
    session.then((left) => left.detach()).catch(() => undefined);
  }

  #slide(type, x, y, at) {
    const waiting = this.#slides.at(-1);
    if (type === "mouseMoved" && waiting?.type === type) {
      Object.assign(waiting, { x, y, at });
      return;
    }
    const slide = { type, x, y, at };
    this.#slides.push(slide);
    this.#sliding = this.#sliding.then(async () => {
      this.#slides.shift();
      this.#sendSlide(slide);
      await new Promise((resolve) => setTimeout(resolve, REAL_FINGER_EVERY_MS));
    });
  }

  #sendSlide({ type, x, y, at }) {
    this.#slidAt = Math.max(at, this.#slidAt + REAL_FINGER_EVERY_MS);
    this.#send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
      timestamp: this.#slidAt / 1_000,
    }).catch(() => undefined);
  }

  #touch(type, touchPoints) {
    return this.#send("Input.dispatchTouchEvent", { type, touchPoints });
  }

  async #send(method, params) {
    const session = await this.#session;
    return session.send(method, params);
  }
}

const EDGE = 16;
const SURE_AFTER = 10;
const BACK_AFTER = 80;

export class EdgeSwipe {
  #from = null;
  #back = false;

  take(message, { width, height }) {
    const { phase, x, y } = message;
    if (phase === "down") {
      this.#back = false;
      this.#from = x * width <= EDGE ? message : null;
      return this.#from ? { holds: true } : {};
    }
    const from = this.#from;
    if (!from) return {};
    const right = (x - from.x) * width;
    const down = Math.abs(y - from.y) * height;
    if (!this.#back && Math.hypot(right, down) >= SURE_AFTER) {
      if (right <= down) return this.#leaveToThePage(from);
      this.#back = true;
    }
    if (phase !== "up") return { holds: true };
    if (!this.#back) return this.#leaveToThePage(from);
    this.#from = null;
    return { holds: true, goesBack: right >= BACK_AFTER };
  }

  #leaveToThePage(from) {
    this.#from = null;
    return { first: from };
  }
}

export const mouseOn = (cdp) => new Mouse(cdp);
export const fingerOn = (open) => new Finger(open);
