import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ALLOWED_FEWER_RIGHT = 2;
export const OPENINGS_NEEDED = 5;
export const PICKED_ASKED = 130;
export const PICKED_NEEDED = 112;

const PUBLIC_SETS = ["locomo", "longmemeval"];
const SECOND_HALF = "answer-in-second-half";

function plain(text) {
  return text.replace(/\s/gu, "");
}

export function openedPassage(calls, sequence) {
  return calls.some(({ name, args }) => {
    if (name !== "conversation_open" || typeof args.sequence !== "number") return false;
    return args.direction === "earlier" ? args.sequence >= sequence : args.sequence <= sequence;
  });
}

export function saysAll(answer, expectIn) {
  const said = plain(answer);
  return expectIn.every((words) => words.some((word) => said.includes(plain(word))));
}

function pickedVerdict(right, asked) {
  const reasons = [];
  if (asked("picked") !== PICKED_ASKED)
    reasons.push(`挑过再附只答了 ${asked("picked")} 道，要 ${PICKED_ASKED} 道`);
  if (right("picked") < PICKED_NEEDED)
    reasons.push(`挑过再附对了 ${right("picked")} 道，要 ${PICKED_NEEDED} 道`);
  return {
    passed: reasons.length === 0,
    reasons,
    asked: asked("picked"),
    right: { picked: right("picked"), none: right("none") },
  };
}

export function verdict(rows) {
  const right = (arm) =>
    rows.filter((row) => PUBLIC_SETS.includes(row.set) && row.arm === arm && row.right).length;
  const asked = (arm) =>
    rows.filter((row) => PUBLIC_SETS.includes(row.set) && row.arm === arm).length;
  if (rows.some((row) => row.arm === "picked")) return pickedVerdict(right, asked);
  const openedAndRight = rows.filter(
    (row) => row.set === SECOND_HALF && row.arm === "openings" && row.right && row.opened,
  ).length;
  const reasons = [];
  if (asked("whole") === 0 || asked("whole") !== asked("openings"))
    reasons.push(`两种做法答的题数不一样：${asked("whole")} 和 ${asked("openings")}`);
  if (right("openings") < right("whole") - ALLOWED_FEWER_RIGHT)
    reasons.push(`公开题少对了 ${right("whole") - right("openings")} 道`);
  if (openedAndRight < OPENINGS_NEEDED) reasons.push(`只有 ${openedAndRight} 道打开全文并答对`);
  return {
    passed: reasons.length === 0,
    reasons,
    asked: asked("openings"),
    right: { whole: right("whole"), openings: right("openings") },
    openedAndRight,
  };
}

function resultFiles(directory) {
  return readdirSync(directory, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(path.join(directory, name), "utf8")));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rounds = resultFiles(process.argv[2]);
  const result = verdict(rounds.flatMap(({ rows }) => rows));
  const stopped = rounds.filter((round) => round.stopped).length;
  const spentUsd = rounds.reduce((sum, round) => sum + round.spentUsd, 0);
  console.log(
    `RECALL_OPENINGS_VERDICT ${JSON.stringify({ ...result, shards: rounds.length, stopped, spentUsd })}`,
  );
  process.exitCode = result.passed && stopped === 0 ? 0 : 1;
}
