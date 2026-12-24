import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const appBundle = "win.siyi.himawari.app";
const testRunnerBundle = `${appBundle}.uitests`;
const crashType = "309";
const framesShown = 12;
const thrownFramesShown = 40;
const unitTestHost = "xctest";
const unitTestImage = /^Himawari\w*Tests$/u;

const within = (bundle, parent) => bundle === parent || bundle.startsWith(`${parent}.`);

export function readCrash(text, { unitTests = false } = {}) {
  const firstLine = text.indexOf("\n");
  if (firstLine < 0) return null;
  const header = JSON.parse(text.slice(0, firstLine));
  const bundle = header.bundleID ?? "";
  if (header.bug_type !== crashType) return null;
  if (unitTests && header.app_name !== unitTestHost) return null;
  if (!unitTests && (!within(bundle, appBundle) || within(bundle, testRunnerBundle))) return null;
  const body = JSON.parse(text.slice(firstLine + 1));
  if (unitTests && !(body.usedImages ?? []).some(({ name }) => unitTestImage.test(name ?? "")))
    return null;
  const frames = (thread) =>
    (thread.frames ?? []).map((frame) => ({
      image: body.usedImages?.[frame.imageIndex]?.name ?? "?",
      symbol: frame.symbol ?? "?",
      source: frame.sourceFile ? `${frame.sourceFile}:${frame.sourceLine ?? "?"}` : null,
    }));
  const ours = (thread) => frames(thread).some((frame) => frame.image.startsWith("Himawari"));
  const threads = (body.threads ?? []).map((thread, index) => ({
    index,
    name: thread.queue ?? thread.name ?? "",
    crashed: index === body.faultingThread,
    ours: ours(thread),
    frames: frames(thread),
  }));
  return {
    app: header.app_name ?? bundle,
    at: body.captureTime ?? header.timestamp ?? "",
    exception: [
      body.exception?.type,
      body.exception?.signal,
      body.exception?.subtype,
      ...Object.values(body.asi ?? {}).flat(),
    ]
      .filter(Boolean)
      .join(" "),
    thrownAt: frames({ frames: body.lastExceptionBacktrace }),
    threads: threads.filter((thread) => thread.crashed || thread.ours),
  };
}

const frameLine = ({ image, symbol, source }) =>
  `    ${image}  ${symbol}${source ? `  ${source}` : ""}`;

export function describeCrash(file, crash) {
  const lines = [
    `APP_CRASHED App 闪退：${crash.app} ${crash.at} ${crash.exception}（报告 ${file}）`,
  ];
  if (crash.thrownAt.length > 0) {
    lines.push("  系统异常是从这里抛出来的");
    lines.push(...crash.thrownAt.slice(0, thrownFramesShown).map(frameLine));
  }
  for (const thread of crash.threads) {
    lines.push(
      `  ${thread.crashed ? "崩溃的线程" : "同一刻也在跑 App 代码的线程"} ${thread.index} ${thread.name}`,
    );
    lines.push(
      ...thread.frames
        .filter((frame, at) => at < framesShown || frame.image.startsWith("Himawari"))
        .map(frameLine),
    );
  }
  return lines;
}

export function findCrashes(directory, since = 0, options = {}) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith(".ips"))
    .sort()
    .flatMap((name) => {
      const file = path.join(directory, name);
      const crash = readCrash(readFileSync(file, "utf8"), options);
      return crash && Date.parse(crash.at) >= since ? [{ file, crash }] : [];
    });
}

async function main() {
  const { values } = parseArgs({
    options: {
      reports: {
        type: "string",
        default: path.join(homedir(), "Library/Logs/DiagnosticReports"),
      },
      out: { type: "string" },
      since: { type: "string" },
      wait: { type: "string", default: "0" },
      "unit-tests": { type: "boolean", default: false },
    },
  });
  if (!values.out) {
    console.error(
      "APP_CRASHES_USAGE app-crashes.mjs --out <产物目录> [--since <测试开始时间>] [--wait <最多等几秒报告写完>] [--unit-tests]",
    );
    return 2;
  }
  const since = values.since === undefined ? 0 : Date.parse(values.since);
  if (Number.isNaN(since)) {
    console.error(`APP_CRASHES_USAGE --since 不是能读懂的时间：${values.since}`);
    return 2;
  }
  const deadline = Date.now() + Number(values.wait) * 1000;
  const options = { unitTests: values["unit-tests"] };
  let crashes = findCrashes(values.reports, since, options);
  while (crashes.length === 0 && Date.now() < deadline) {
    await pause(1000);
    crashes = findCrashes(values.reports, since, options);
  }
  if (crashes.length === 0) {
    console.log(`APP_CRASHES 0 测试期间 App 没有闪退（看过 ${values.reports}）`);
    return 0;
  }
  mkdirSync(values.out, { recursive: true });
  for (const { file, crash } of crashes) {
    const name = path.basename(file);
    copyFileSync(file, path.join(values.out, name));
    const lines = describeCrash(name, crash);
    console.log(lines.join("\n"));
    console.log(`::error title=App 闪退::${lines[0].replace("APP_CRASHED App 闪退：", "")}`);
  }
  console.log(`APP_CRASHES ${crashes.length} 报告已复制到 ${values.out}`);
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main();
