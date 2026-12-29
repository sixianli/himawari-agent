import { pageOf } from "./browser-place.mjs";

const REPEATABLE = new Set(["GET", "HEAD", "OPTIONS"]);
const SENT_ON = new Set([307, 308]);
const WITHDRAWN = "net::ERR_ABORTED";
const OTHERS_MS = 3_000;
const GIVE_UP_MS = 2_000;
const SENT_ON_MS = 1_000;

const hostOf = (request) => new URL(request.url()).host;

const placeOf = (request) => {
  const { origin, pathname } = new URL(request.url());
  return `${request.method()} ${origin}${pathname}`;
};

const thingOf = (request) => `${placeOf(request)} ${request.postData() ?? ""}`;

function signal() {
  let give;
  const given = new Promise((resolve) => {
    give = resolve;
  });
  return { give, given };
}

async function within(work, ms) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([work, late]);
  clearTimeout(timer);
}

export class OneSend {
  #page;
  #context;
  #oneLine;
  #opened = new Set();
  #sent = new Set();
  #looks = new Set();
  #sending = new Map();
  #unanswered = new Set();
  #withdrawn = new Set();

  #ended = (request) => {
    this.#sent.delete(request);
    for (const look of this.#looks) look();
  };

  #popup = (page) => this.#opened.add(page);

  #route = async (route) => {
    const request = route.request();
    const from = pageOf(request);
    if (from && !this.#opened.has(from)) {
      await route.fallback().catch(() => undefined);
      return;
    }
    if (REPEATABLE.has(request.method())) await this.#letSendingGoFirst(request);
    else if (this.#wentUnanswered(request) || !(await this.#onItsOwn(request))) {
      await route.abort().catch(() => undefined);
      return;
    }
    this.#sent.add(request);
    await route.continue().catch(() => this.#ended(request));
  };

  constructor(page, oneLine) {
    this.#page = page;
    this.#context = page.context();
    this.#opened.add(page);
    this.#oneLine = oneLine;
  }

  async start() {
    this.#context.on("requestfinished", this.#ended);
    this.#context.on("requestfailed", this.#ended);
    this.#page.on("popup", this.#popup);
    await this.#context.route("**/*", this.#route);
  }

  async stop() {
    await this.#giveUp([...this.#sending.values()]);
    this.#context.off("requestfinished", this.#ended);
    this.#context.off("requestfailed", this.#ended);
    this.#page.off("popup", this.#popup);
    await this.#context.unroute("**/*", this.#route).catch(() => undefined);
  }

  async #giveUp(sendings) {
    await within(
      Promise.all(
        sendings.map(async ({ line, over }) => {
          (await line).cut();
          await over.given;
        }),
      ),
      GIVE_UP_MS,
    );
  }

  async #letSendingGoFirst(request) {
    const sending = this.#sending.get(hostOf(request));
    if (!sending) return;
    if (this.#leavesThePage(request)) await this.#giveUp([sending]);
    else await Promise.race([sending.line.then(({ taken }) => taken), sending.over.given]);
  }

  #leavesThePage(request) {
    if (!request.isNavigationRequest() || pageOf(request) !== this.#page) return false;
    return request.frame() === this.#page.mainFrame();
  }

  #remember(request) {
    if (request.failure()?.errorText === WITHDRAWN) this.#withdrawn.add(thingOf(request));
    else this.#unanswered.add(placeOf(request));
  }

  #wentUnanswered(request) {
    return this.#unanswered.has(placeOf(request)) || this.#withdrawn.has(thingOf(request));
  }

  #others(host) {
    return [...this.#sent].filter((request) => hostOf(request) === host);
  }

  async #quiet(host) {
    const { give, given } = signal();
    const look = () => {
      if (this.#others(host).length === 0) give();
    };
    this.#looks.add(look);
    look();
    await within(given, OTHERS_MS);
    this.#looks.delete(look);
  }

  async #onItsOwn(request) {
    const host = hostOf(request);
    const ahead = this.#sending.get(host);
    if (ahead) {
      await within(ahead.over.given, OTHERS_MS);
      if (this.#wentUnanswered(request)) return false;
    }
    const sending = this.#sending.get(host) ?? this.#open(host);
    sending.count += 1;
    await sending.line;
    void this.#answered(request).then((answered) => {
      if (!answered) this.#remember(request);
      sending.count -= 1;
      if (sending.count > 0) return;
      this.#sending.delete(host);
      sending.over.give();
      void sending.line.then((line) => line.release());
    });
    return true;
  }

  #open(host) {
    const sending = {
      count: 0,
      over: signal(),
      line: this.#quiet(host).then(() => this.#oneLine(host)),
    };
    this.#sending.set(host, sending);
    return sending;
  }

  async #answered(request) {
    const next = signal();
    const follow = (other) => {
      if (other.redirectedFrom() === request) next.give();
    };
    this.#context.on("request", follow);
    try {
      const response = await request.response();
      if (!response) return false;
      if (!SENT_ON.has(response.status()) || !response.headers().location) return true;
      await within(next.given, SENT_ON_MS);
      const sentOn = request.redirectedTo();
      return sentOn ? this.#answered(sentOn) : true;
    } catch {
      return false;
    } finally {
      this.#context.off("request", follow);
    }
  }
}
