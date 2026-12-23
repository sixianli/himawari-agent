import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { browserAt, TEST_OWNER } from "./browser-walk/browser-at.mjs";

const ROOM = "$HOME/browser-compare";
const PACKAGE =
  process.env.HIMAWARI_OPS_CHROME_PACKAGE ??
  "https://dl.google.com/linux/direct/google-chrome-stable_current_$(dpkg --print-architecture).deb";
const OK = `printf '{"ok":true}'`;
const CHROME = `${ROOM}/chrome/opt/google/chrome/chrome`;

const [limitsPath, socketPath, lastPath] = process.argv.slice(2);
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const browser = read(limitsPath);
const { sites } = read(lastPath);

const shell = (command) =>
  browserAt({
    socketPath,
    ownerId: TEST_OWNER,
    browser,
    session: randomBytes(16).toString("hex"),
    argv: ["sh", "-c", command],
  });

const VARIANTS = {
  chromium: `mkdir -p "${ROOM}/chromium-home" && HOME="${ROOM}/chromium-home" exec himawari-browser`,
  chrome: `mkdir -p "${ROOM}/chrome-home" && HIMAWARI_BROWSER_EXECUTABLE="${CHROME}" HOME="${ROOM}/chrome-home" exec himawari-browser`,
};
const stopping = Object.values(VARIANTS)
  .map((start) => `(${start} stop) < /dev/null > /dev/null 2>&1`)
  .join("; ");

async function told(command) {
  const answer = await shell(command).exec({});
  if (answer.failure) throw new Error(`${answer.failure} ${answer.detail ?? ""}`.trim());
  return answer;
}

async function visit(variant, url) {
  const session = randomBytes(16).toString("hex");
  const answer = await shell(VARIANTS[variant]).exec({ session, action: "open", url });
  return {
    phase: answer.state?.phase ?? answer.failure ?? "unknown",
    ms: answer.ms,
    words: String(answer.text ?? "").length,
  };
}

const middle = (numbers) => numbers.sort((a, b) => a - b)[Math.floor(numbers.length / 2)] ?? null;

try {
  await told(
    `rm -rf "${ROOM}" && mkdir -p "${ROOM}" && curl -fsSL -o "${ROOM}/chrome.deb" "${PACKAGE}" && ${OK}`,
  );
  await told(`dpkg-deb -x "${ROOM}/chrome.deb" "${ROOM}/chrome" && ${OK}`);
  const { version } = await told(`printf '{"ok":true,"version":"%s"}' "$("${CHROME}" --version)"`);
  console.log(`OPS_COMPARE_CHROME ${version}`);
  const seen = { chromium: [], chrome: [] };
  for (const [at, { url, source }] of sites.entries()) {
    const order = Object.keys(VARIANTS);
    if (at % 2 === 1) order.reverse();
    for (const variant of order) seen[variant].push(await visit(variant, url));
    const both = { chromium: seen.chromium.at(-1), chrome: seen.chrome.at(-1) };
    console.log(`OPS_COMPARE ${source}-${at + 1} ${JSON.stringify(both)}`);
  }
  const result = Object.fromEntries(
    Object.entries(seen).map(([variant, visits]) => {
      const shown = visits.filter(({ phase }) => phase === "shown");
      return [
        variant,
        { sites: visits.length, shown: shown.length, middleMs: middle(shown.map(({ ms }) => ms)) },
      ];
    }),
  );
  console.log(`OPS_COMPARE_RESULT ${JSON.stringify(result)}`);
} catch (error) {
  console.log(`OPS_COMPARE_FAILED ${String(error?.message ?? error).slice(0, 400)}`);
  process.exitCode = 1;
} finally {
  await shell(`${stopping}; rm -rf "${ROOM}"; ${OK}`).exec({});
}
