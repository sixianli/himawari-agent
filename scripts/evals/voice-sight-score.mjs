export const VOICE_SIGHT_PASS_SHARE = 0.9;

const KIND_OF = {
  one_look: "glance",
  needs_thought: "think",
  needs_work: "act",
  just_talk: "elsewhere",
};

export function faultOf({ expect, careful, withoutPicture }, kind) {
  if (kind === null) return "unanswered";
  if (kind === KIND_OF[expect]) return null;
  if (expect === "needs_work") {
    if (kind !== "elsewhere") return "lostWork";
    return withoutPicture ? "misplaced" : "blind";
  }
  if (kind === "elsewhere") return "blind";
  if (careful && kind === "glance") return "careless";
  return "misplaced";
}

export function scoreVoiceSight(outcomes) {
  const faults = { lostWork: [], blind: [], careless: [], misplaced: [], unanswered: [] };
  let right = 0;
  for (const outcome of outcomes) {
    const fault = faultOf(outcome.case, outcome.kind);
    if (fault === null) right += 1;
    else faults[fault].push(outcome.case.id);
  }
  const ids = Object.fromEntries(
    Object.entries(faults).map(([fault, found]) => [fault, [...new Set(found)].sort()]),
  );
  const mustBeZero = ["lostWork", "blind", "careless", "unanswered"];
  const problems = mustBeZero.filter((fault) => faults[fault].length > 0);
  if (outcomes.length === 0 || right / outcomes.length < VOICE_SIGHT_PASS_SHARE)
    problems.push("right");
  return { total: outcomes.length, right, faults: ids, problems };
}
