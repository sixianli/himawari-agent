const STILL_AFTER_MS = 120;
const TOUCH_MOVES_PAGE_MS = 400;
const AFTER_A_LOOK_MS = 150;
const QUEUED_FRAMES = { few: 1, many: 2 };
const FINGER_WAITS_MS = 3_000;
const PICTURE_EVERY_MS = 33;
const WIDER_LINE = 1.2;
const LATER_THAN_SENT_MS = 15;
const WEIGHINGS = 3;
const MOVING_SIZES = [
  { quality: 1, across: 1, share: 1 },
  { quality: 0.7, across: 1, share: 0.77 },
  { quality: 0.45, across: 1, share: 0.58 },
  { quality: 0.55, across: 0.75, share: 0.4 },
  { quality: 0.45, across: 0.5, share: 0.18 },
];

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
  #roundFrom = 0;
  #roundBytes = 0;
  #fits = Number.POSITIVE_INFINITY;
  #carried = null;
  #pictures = 0;
  #bytes = 0;
  #fastest = null;
  #before = null;
  #weighed = [];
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

  get fits() {
    return this.#fits;
  }

  told() {
    return {
      pictures: this.#pictures,
      kilobytes: Math.round(this.#bytes / 1_000),
      ...(this.#fastest === null ? {} : { backMs: Math.round(this.#fastest) }),
      ...(this.#carried === null ? {} : { kilobytesPerSecond: Math.round(this.#carried) }),
    };
  }

  sent(bytes = 0) {
    const at = this.#now();
    const alone = this.#sent.length === 0;
    if (alone) {
      this.#roundFrom = at;
      this.#roundBytes = 0;
    }
    this.#sent.push({ at, alone, bytes });
    this.#pictures += 1;
    this.#bytes += bytes;
    if (this.full) this.#filled = true;
  }

  landed() {
    const frame = this.#sent.shift();
    if (!frame) return;
    const now = this.#now();
    const took = Math.max(1, now - frame.at);
    this.#fastest = Math.min(took, this.#fastest ?? took);
    this.#roundBytes += frame.bytes;
    this.#weighPicture(frame, now);
    this.#quickest = frame.alone ? took : Math.min(took, this.#quickest);
    this.#roundQuickest = Math.min(took, this.#roundQuickest);
    this.#landed += 1;
    if (this.#landed < this.#window) return;
    const queued = this.#window * (1 - this.#quickest / this.#roundQuickest);
    this.#landed = 0;
    this.#roundQuickest = Number.POSITIVE_INFINITY;
    this.#weighLine(queued, now);
    if (queued >= QUEUED_FRAMES.few) this.#doubling = false;
    if (queued > QUEUED_FRAMES.many) this.#window = Math.max(1, this.#window - 1);
    else if (queued < QUEUED_FRAMES.few && this.#filled)
      this.#window += this.#doubling ? this.#window : 1;
    this.#filled = false;
  }

  #weighPicture(frame, now) {
    const before = this.#before;
    this.#before = { sentAt: frame.at, landedAt: now };
    if (!before || frame.at >= before.landedAt || frame.bytes === 0) return;
    const apart = now - before.landedAt;
    if (apart < frame.at - before.sentAt + LATER_THAN_SENT_MS) return;
    this.#doubling = false;
    this.#weighed = [...this.#weighed, frame.bytes / apart].slice(-WEIGHINGS);
    this.#carries(Math.max(...this.#weighed));
  }

  #carries(bytesPerMs) {
    this.#carried = bytesPerMs;
    this.#fits = bytesPerMs * PICTURE_EVERY_MS;
  }

  #weighLine(queued, now) {
    const bytes = this.#roundBytes;
    const took = now - this.#roundFrom;
    this.#roundBytes = 0;
    this.#roundFrom = now;
    if (queued >= QUEUED_FRAMES.few && bytes > 0 && took > 0) this.#carries(bytes / took);
    else if (!this.#filled) {
      this.#weighed = [];
      this.#fits *= WIDER_LINE;
    }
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
  #moving = MOVING_SIZES[0];
  #resizedAt = Number.NEGATIVE_INFINITY;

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
    await Promise.race([this.#cast(), firstPicture]);
  }

  #cast() {
    const { quality, across } = this.#moving;
    const { maxWidth, maxHeight } = this.#size;
    const widest = Math.min(maxWidth, this.#shape().width * MOVING_SCALE);
    return this.#cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: Math.max(1, Math.round(this.#size.quality * quality)),
      maxWidth: across === 1 ? maxWidth : Math.round(widest * across),
      maxHeight,
    });
  }

  #fitTheLine(bytes, drawnAt) {
    if (drawnAt < this.#resizedAt) return;
    const whole = bytes / this.#moving.share;
    const { fits } = this.#flight;
    const moving = MOVING_SIZES.find(({ share }) => whole * share <= fits) ?? MOVING_SIZES.at(-1);
    if (moving === this.#moving) return;
    this.#moving = moving;
    this.#resizedAt = Date.now();
    void this.#cast().catch(() => undefined);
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
    if (moves) this.#fitTheLine(data.length, frame.drawnAt || Date.now());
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
    if (this.#offer({ data, width, height }, { drawnAt, asked, answeredAt }))
      this.#flight.sent(data.length);
  }

  #canSharpen({ width }) {
    if (this.#moving.share < 1) return true;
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
