const STILL_AFTER_MS = 120;
const TOUCH_MOVES_PAGE_MS = 400;
const AFTER_A_LOOK_MS = 150;
const QUEUED_FRAMES = { few: 1, many: 2 };
const FINGER_WAITS_MS = 3_000;

export const MOVING_SCALE = 1.5;

export async function takeWhatIsShown(cdp, { format, quality }) {
  const { data } = await cdp.send("Page.captureScreenshot", {
    format,
    ...(quality === undefined ? {} : { quality }),
  });
  return data;
}

export async function takePicture(cdp, { format, quality, width, height }) {
  const { cssVisualViewport: seen } = await cdp.send("Page.getLayoutMetrics");
  const scale = Math.min(width / seen.clientWidth, (height ?? Infinity) / seen.clientHeight);
  const { data } = await cdp.send("Page.captureScreenshot", {
    format,
    ...(quality === undefined ? {} : { quality }),
    clip: {
      x: seen.pageX,
      y: seen.pageY,
      width: seen.clientWidth,
      height: seen.clientHeight,
      scale: scale / MOVING_SCALE,
    },
  });
  return data;
}

export class Flight {
  #sent = [];
  #window = 2;
  #quickest = Number.POSITIVE_INFINITY;
  #landed = 0;
  #roundQuickest = Number.POSITIVE_INFINITY;
  #filled = false;
  #doubling = true;
  #now;

  constructor(now = () => performance.now()) {
    this.#now = now;
  }

  get window() {
    return this.#window;
  }

  get full() {
    return this.#sent.length >= this.#window;
  }

  sent() {
    this.#sent.push({ at: this.#now(), alone: this.#sent.length === 0 });
    if (this.full) this.#filled = true;
  }

  landed() {
    const frame = this.#sent.shift();
    if (!frame) return;
    const took = Math.max(1, this.#now() - frame.at);
    this.#quickest = frame.alone ? took : Math.min(took, this.#quickest);
    this.#roundQuickest = Math.min(took, this.#roundQuickest);
    this.#landed += 1;
    if (this.#landed < this.#window) return;
    const queued = this.#window * (1 - this.#quickest / this.#roundQuickest);
    this.#landed = 0;
    this.#roundQuickest = Number.POSITIVE_INFINITY;
    if (queued >= QUEUED_FRAMES.few) this.#doubling = false;
    if (queued > QUEUED_FRAMES.many) this.#window = Math.max(1, this.#window - 1);
    else if (queued < QUEUED_FRAMES.few && this.#filled)
      this.#window += this.#doubling ? this.#window : 1;
    this.#filled = false;
  }
}

export class Picture {
  #cdp;
  #size;
  #document;
  #offer;
  #sharp;
  #flight;
  #waiting = null;
  #last = null;
  #shape;
  #touchedAt = Number.NEGATIVE_INFINITY;
  #movedAt = Number.NEGATIVE_INFINITY;
  #sharpened = true;
  #sharpening = false;
  #unsure = false;
  #triedAt = Number.NEGATIVE_INFINITY;
  #finger;
  #touching = null;
  #sent = null;
  #quietUntil = Number.NEGATIVE_INFINITY;
  #timer = null;
  #stopped = false;
  #scrolled = 0;

  constructor(cdp, { size, shape, flight, document, offer, sharp, finger }) {
    this.#cdp = cdp;
    this.#size = size;
    this.#shape = shape;
    this.#flight = flight;
    this.#document = document;
    this.#offer = offer;
    this.#sharp = sharp;
    this.#finger = finger;
    cdp.on("Page.screencastFrame", (event) => this.#take(event));
  }

  async start() {
    const firstPicture = new Promise((resolve) => this.#cdp.once("Page.screencastFrame", resolve));
    await Promise.race([
      this.#cdp.send("Page.startScreencast", { format: "jpeg", ...this.#size }),
      firstPicture,
    ]);
  }

  async resize(size) {
    this.#size = size;
    clearTimeout(this.#timer);
    this.#sharpened = true;
    this.#unsure = false;
    void this.#cdp.send("Page.stopScreencast").catch(() => undefined);
    this.#waiting = null;
    this.#last = null;
    await this.start();
  }

  again() {
    if (!this.#last) return;
    this.#unsure = true;
    this.#sharpened = false;
    if (!this.#sharpening) this.#sharpenSoon();
  }

  get scrolled() {
    return this.#scrolled;
  }

  touched() {
    this.#touchedAt = performance.now();
  }

  async fingerDown() {
    this.#touching?.release();
    const touching = this.#finger();
    this.#touching = touching;
    let timer;
    const longEnough = new Promise((resolve) => {
      timer = setTimeout(resolve, FINGER_WAITS_MS);
    });
    await Promise.race([touching.ready, longEnough]);
    clearTimeout(timer);
  }

  fingerUp() {
    this.#touching?.release();
    this.#touching = null;
    if (this.#last && !this.#sharpened) this.#sharpenSoon();
  }

  landed() {
    this.#flight.landed();
    const waiting = this.#waiting;
    if (waiting) {
      this.#waiting = null;
      this.#send(waiting.frame);
      this.#acknowledge(waiting.sessionId);
    } else if (!this.#sharpened) this.#sharpenSoon();
  }

  stop() {
    this.#stopped = true;
    this.#touching?.release();
    this.#touching = null;
    clearTimeout(this.#timer);
    this.#cdp.detach().catch(() => undefined);
  }

  #acknowledge(sessionId) {
    this.#cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
  }

  #take({ data, metadata, sessionId }) {
    if (this.#stopped) return;
    this.#scrolled = metadata.scrollOffsetY;
    const last = this.#last;
    const document = this.#document();
    const now = performance.now();
    const turned = last?.document !== document;
    const moves =
      turned ||
      last.scrolled !== metadata.scrollOffsetY ||
      now - this.#touchedAt < TOUCH_MOVES_PAGE_MS;
    const { width, height, scale } = this.#shape();
    const across = Math.round(metadata.deviceWidth);
    const enlarged = scale > 1 && across > width;
    const beingTaken = !turned && (enlarged || (this.#sharpening && last.across !== across));
    if (beingTaken || (!turned && last.data === data) || (!moves && now < this.#quietUntil)) {
      this.#acknowledge(sessionId);
      return;
    }
    const frame = {
      data,
      width,
      height,
      across,
      scrolled: metadata.scrollOffsetY,
      document,
      drawnAt: metadata.timestamp * 1000,
      asked: false,
    };
    this.#last = frame;
    this.#sharpened = !this.#canSharpen(frame);
    if (moves || this.#sharpened) {
      this.#movedAt = now;
      this.#sent = null;
      if (this.#flight.full) {
        if (this.#waiting) this.#acknowledge(this.#waiting.sessionId);
        this.#waiting = { frame, sessionId };
      } else {
        this.#send(frame);
        this.#acknowledge(sessionId);
      }
    } else this.#acknowledge(sessionId);
    if (!this.#sharpened) this.#sharpenSoon();
  }

  #send({ data, width, height, drawnAt, asked, answeredAt }) {
    this.#unsure = false;
    if (this.#offer({ data, width, height }, { drawnAt, asked, answeredAt })) this.#flight.sent();
  }

  #canSharpen({ width }) {
    return this.#shape().scale > MOVING_SCALE && this.#size.maxWidth > width * MOVING_SCALE;
  }

  #sharpenSoon() {
    clearTimeout(this.#timer);
    const wait = Math.max(
      0,
      Math.max(this.#movedAt, this.#triedAt) + STILL_AFTER_MS - performance.now(),
    );
    this.#timer = setTimeout(() => void this.#sharpen(), wait);
  }

  async #sharpen() {
    if (this.#stopped || this.#sharpening || this.#sharpened || this.#flight.full) return;
    if (this.#touching) return;
    this.#sharpening = true;
    this.#sharpened = true;
    this.#triedAt = performance.now();
    const { width, height } = this.#last;
    const { quality } = this.#size;
    const document = this.#document();
    const taken = await this.#sharp({ format: "jpeg", quality }).catch(() => null);
    const { data = null, tookMs = 0 } = taken ?? {};
    const startedAt = performance.now() - tookMs;
    if (data && !this.#stopped && this.#movedAt < startedAt && document === this.#document()) {
      if (data === this.#sent) this.#quietUntil = performance.now() + AFTER_A_LOOK_MS;
      else {
        const answeredAt = Date.now();
        const drawnAt = answeredAt - tookMs;
        this.#send({ data, width, height, drawnAt, asked: true, answeredAt });
      }
      this.#sent = this.#unsure ? null : data;
    }
    await new Promise((resolve) => setTimeout(resolve, tookMs));
    this.#sharpening = false;
    if (this.#unsure) this.#sharpened = false;
    if (!this.#sharpened) this.#sharpenSoon();
  }
}
