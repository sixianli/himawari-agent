const CHROMIUM_FINGER_STOPPED_MS = 60;
const LEAST_MOVE = 0.5;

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
