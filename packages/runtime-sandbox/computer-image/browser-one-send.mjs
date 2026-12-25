const REPEATABLE = new Set(["GET", "HEAD", "OPTIONS"]);
const OTHERS_MS = 3_000;

const hostOf = (request) => new URL(request.url()).host;

export class OneSend {
  #page;
  #renew;
  #sent = new Set();
  #settled = new Set();
  #turn = Promise.resolve();
  #ended = (request) => {
    this.#sent.delete(request);
    for (const look of this.#settled) look();
  };
  #route = async (route) => {
    const request = route.request();
    if (!REPEATABLE.has(request.method())) {
      const alone = this.#turn.then(() => this.#onItsOwn(hostOf(request)));
      this.#turn = alone.catch(() => undefined);
      await this.#turn;
    }
    this.#sent.add(request);
    await route.continue().catch(() => this.#ended(request));
  };

  constructor(page, renew) {
    this.#page = page;
    this.#renew = renew;
  }

  get page() {
    return this.#page;
  }

  async start() {
    this.#page.on("requestfinished", this.#ended);
    this.#page.on("requestfailed", this.#ended);
    await this.#page.route("**/*", this.#route);
  }

  async stop() {
    this.#page.off("requestfinished", this.#ended);
    this.#page.off("requestfailed", this.#ended);
    await this.#page.unroute("**/*", this.#route).catch(() => undefined);
  }

  #others(host) {
    return [...this.#sent].filter((request) => hostOf(request) === host);
  }

  async #onItsOwn(host) {
    let look;
    let timer;
    const quiet = new Promise((resolve) => {
      look = () => {
        if (this.#others(host).length === 0) resolve();
      };
      timer = setTimeout(resolve, OTHERS_MS);
    });
    this.#settled.add(look);
    look();
    await quiet;
    clearTimeout(timer);
    this.#settled.delete(look);
    if (this.#others(host).every((request) => REPEATABLE.has(request.method())))
      await this.#renew(host);
  }
}
