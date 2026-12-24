import { upwards } from "./browser-page-scripts.mjs";

const CHROMIUM_FINGER_STOPPED_MS = 60;
const LEAST_MOVE = 0.5;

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

  constructor(cdp) {
    this.#cdp = cdp;
  }

  async down(x, y) {
    await this.#send("mousePressed", x, y, { button: "left", buttons: 1, clickCount: 1 });
  }

  async move(x, y) {
    await this.#send("mouseMoved", x, y, { button: "left", buttons: 1 });
  }

  async up(x, y) {
    await this.#send("mouseReleased", x, y, { button: "left", buttons: 0, clickCount: 1 });
  }

  async stopMoving() {}

  async hover(x, y) {
    await this.#send("mouseMoved", x, y);
  }

  async letGo(x, y) {
    await this.up(x, y);
  }

  #send(type, x, y, rest) {
    return this.#cdp.send("Input.dispatchMouseEvent", { type, x, y, ...rest });
  }
}

class Finger {
  #cdp;

  constructor(cdp) {
    this.#cdp = cdp;
  }

  async down(x, y) {
    await this.#send("touchStart", [{ x, y }]);
  }

  async move(x, y) {
    await this.#send("touchMove", [{ x, y }]);
  }

  async up() {
    await this.#send("touchEnd", []);
  }

  async stopMoving(x, y) {
    await new Promise((resolve) => setTimeout(resolve, CHROMIUM_FINGER_STOPPED_MS));
    await this.move(x + LEAST_MOVE, y);
  }

  async hover() {}

  async letGo() {
    await this.#send("touchCancel", []);
  }

  #send(type, touchPoints) {
    return this.#cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  }
}

export const handOn = (cdp, touch) => (touch ? new Finger(cdp) : new Mouse(cdp));
