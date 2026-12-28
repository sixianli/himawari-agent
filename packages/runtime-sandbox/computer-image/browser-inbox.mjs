const LOOK_AGAIN_MS = 50;

const NEVER_WAITS = new Set(["scroll", "control", "again", "frame", "shape"]);

export const PAGE_SILENT_MS = 100;

export const cannotWait = ({ message, far }) =>
  NEVER_WAITS.has(message.type) || (message.type === "press" && far === true);

const slides = ({ message }) => message.type === "press" && message.phase === "move";

const slidesOn = (before, next) =>
  before !== undefined && slides(before) && slides(next) && before.finger === next.finger;

export function within(work, limitMs) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), limitMs);
  });
  const answered = work.then(
    () => true,
    () => true,
  );
  return Promise.race([answered, late]).finally(() => clearTimeout(timer));
}

export class Turn {
  #hurried = Promise.withResolvers();
  #overtaken = Promise.withResolvers();

  hurry() {
    this.#hurried.resolve({ outcome: "hurried" });
  }

  overtake() {
    this.#overtaken.resolve({ outcome: "overtaken" });
  }

  until(work, { hurries = true } = {}) {
    const done = work.then((value) => ({ outcome: "done", value }));
    done.catch(() => undefined);
    return Promise.race([
      done,
      this.#overtaken.promise,
      ...(hurries ? [this.#hurried.promise] : []),
    ]);
  }
}

export class Inbox {
  #run;
  #answers;
  #waiting = [];
  #now = null;
  #watching = null;

  constructor({ run, answers }) {
    this.#run = run;
    this.#answers = answers;
  }

  put(item) {
    if (slidesOn(this.#waiting.at(-1), item)) this.#waiting.pop();
    this.#waiting.push(item);
    if (this.#now) void this.#watch();
    else void this.#work();
  }

  async #work() {
    for (;;) {
      const item = this.#waiting.shift();
      if (!item) return;
      const now = { item, turn: new Turn() };
      this.#now = now;
      void this.#watch();
      await this.#run(item, now.turn).catch(() => undefined);
      this.#now = null;
    }
  }

  async #watch() {
    const now = this.#now;
    if (!now || this.#watching === now || !this.#waiting.some(cannotWait)) return;
    this.#watching = now;
    while (this.#now === now) {
      const answered = await this.#answers();
      if (this.#now !== now) return;
      if (!answered) {
        const pressing = this.#waiting.filter(cannotWait);
        const own = ({ finger }) => finger !== undefined && finger === now.item.finger;
        if (pressing.some(own)) now.turn.hurry();
        if (!pressing.every(own)) return now.turn.overtake();
      }
      await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
    }
  }
}
