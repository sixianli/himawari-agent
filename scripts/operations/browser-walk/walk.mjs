import { pause } from "./browser-at.mjs";
import { oneColour } from "./picture.mjs";

const NOT_YET = new Set(["idle", "opening"]);
const NO_PAGE = new Set(["failed", "unanswered"]);
const FIELD = /\[((?:f\d+)?e\d+) (?:textbox|searchbox) "[^"]*"(?: \(([^\]]*)\))?\]/gu;
const TAKES_NO_WORDS = /(?:^|, )(?:number|write as|read-only|disabled)\b/u;
const LINK = /\[((?:f\d+)?e\d+) link /gu;
const TRIES_OF_EACH_KIND = 2;
const RECONNECT_MS = 250;
const TYPED = "sunflower";

function refs(text, pattern) {
  return [...String(text ?? "").matchAll(pattern)]
    .filter(([, , state = ""]) => !TAKES_NO_WORDS.test(state.replace(/"[^"]*"/gu, "")))
    .slice(0, TRIES_OF_EACH_KIND)
    .map(([, ref]) => ref);
}

const inThePicture = (spot) => {
  const [x, y] = [spot.x + spot.width / 2, spot.y + spot.height / 2];
  return x >= 0 && x <= 1 && y >= 0 && y <= 1;
};

export function walker({ browser, limits, control }) {
  let live = null;

  const connected = () => live !== null && live.view.ended === null;

  async function phone(until) {
    while (!connected()) {
      live = browser.watch();
      try {
        await live.until(
          "what the browser is doing",
          ({ state }) => state,
          Math.max(until - Date.now(), limits.actionTimeoutMs),
        );
      } catch (error) {
        live.drop();
        live = null;
        if (Date.now() + RECONNECT_MS >= until) throw error;
        await pause(RECONNECT_MS);
      }
    }
    return live;
  }

  async function drive(ref, act) {
    live.view.control = null;
    live.view.spot = null;
    live.send({ type: "control", mode: "takeover", spot: ref });
    try {
      await live.until(
        "the takeover and what to touch",
        ({ control: mode, spot }) => mode === "takeover" && spot,
        limits.actionTimeoutMs,
      );
      if (!inThePicture(live.view.spot)) return false;
      const { x, y, width, height } = live.view.spot;
      const { url: from, openings } = live.view;
      live.send({ type: "tap", x: x + width / 2, y: y + height / 2 });
      await act({ from, openings });
      return true;
    } catch {
      return false;
    } finally {
      live.send({ type: "control", mode: "view" });
    }
  }

  const gotThroughInTime = ({ failure, ms }) => !failure && ms <= limits.actionTimeoutMs;

  async function touch(answer) {
    let page = answer;
    for (const ref of refs(answer.text, FIELD)) {
      const tapped = await drive(ref, async () => {
        live.send({ type: "text", text: TYPED });
        await pause(limits.settleMs);
      });
      if (!tapped) continue;
      const after = await browser.exec({ action: "read" });
      if (String(after.text ?? "").includes(TYPED)) return { touch: "typed" };
      page = after;
      const himawari = await browser.exec({ action: "click", ref });
      if (gotThroughInTime(himawari))
        return { touch: "none", why: "typing did nothing, though Himawari could click there" };
    }
    for (const ref of refs(page.text, LINK)) {
      const moved = await drive(ref, ({ from, openings }) =>
        live.until(
          "another page",
          (view) => view.url !== from || view.openings > openings || view.state?.loading,
          limits.actionTimeoutMs,
        ),
      );
      if (moved) return { touch: "moved" };
      const before = live.view.url;
      const himawari = await browser.exec({ action: "click", ref });
      if (gotThroughInTime(himawari) && himawari.page?.url !== before)
        return { touch: "none", why: "a tap on a link did nothing, though Himawari got through" };
    }
    return { touch: "untried" };
  }

  async function visit(url) {
    if (!connected()) await phone(Date.now()).catch(() => undefined);
    const started = Date.now();
    const since = () => Date.now() - started;
    const connectedBefore = connected();
    const openings = connectedBefore ? live.view.openings : 0;
    const opening = browser.exec({ action: "open", url });
    opening.catch(() => undefined);
    const facts = { url };
    try {
      await phone(started + limits.slowAfterMs);
      await live.until(
        "that it is opening the page",
        ({ state, openings: now }) =>
          state && (connectedBefore ? now > openings : state.phase !== "idle"),
        started + limits.slowAfterMs - Date.now(),
      );
      facts.heardMs = since();
      await live.until(
        "how the opening ended",
        ({ state }) => !NOT_YET.has(state.phase),
        started + limits.giveUpAfterMs + limits.slowAfterMs - Date.now(),
      );
      facts.phase = live.view.state.phase;
      facts.settledMs = since();
      if (NO_PAGE.has(facts.phase)) {
        const [reachable] = await Promise.all([control(url), opening.catch(() => undefined)]);
        return {
          ...facts,
          ok: !reachable,
          why: `${facts.phase} ${live.view.state.why ?? ""}`.trim(),
          siteDown: !reachable,
        };
      }
      await live.until(
        "a picture that is not blank",
        ({ frame }) => frame && !oneColour(frame),
        limits.slowAfterMs,
      );
      facts.pictureMs = since();
      facts.picture = live.view.frame;
      const answer = await opening;
      if (facts.phase !== "shown" || answer.failure) return { ...facts, ok: true };
      const touched = await touch(answer);
      return { ...facts, ...touched, ok: touched.touch !== "none" };
    } catch (error) {
      const answer = await opening.catch(({ message }) => ({ failure: message }));
      return {
        ...facts,
        ok: false,
        why: String(error?.message ?? error).slice(0, 400),
        empty: facts.phase === "shown" && !facts.pictureMs && !String(answer.text ?? "").trim(),
        ...(answer.failure ? { himawari: answer.failure } : {}),
      };
    }
  }

  return {
    visit,
    leave() {
      live?.drop();
      live = null;
    },
  };
}

function tally(visits) {
  return {
    seen: visits.filter(({ pictureMs }) => pictureMs !== undefined),
    touched: visits.filter(({ touch }) => touch === "typed" || touch === "moved"),
    missed: visits.filter(({ touch }) => touch === "none"),
  };
}

export function touchIsUnproven(visits, missesToBeSure) {
  const { seen, touched, missed } = tally(visits);
  return seen.length > 0 && touched.length === 0 && missed.length < missesToBeSure;
}

export function verdict(visits) {
  const failed = visits.filter(({ ok }) => !ok);
  const reached = visits.filter(({ siteDown }) => !siteDown);
  const { seen, touched, missed } = tally(visits);
  const regressed = failed.filter(({ passedBefore }) => passedBefore);
  const broken =
    visits.length === 0 ||
    (reached.length > 0 && seen.length === 0) ||
    (missed.length > 1 && touched.length === 0);
  return {
    sites: visits.length,
    failed: failed.length,
    regressed: regressed.length,
    broken,
    goBack: broken || regressed.length > 0,
    touched: touched.length,
    missed: missed.length,
  };
}
