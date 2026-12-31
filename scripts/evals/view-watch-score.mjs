export const CALLED_WITHIN_SECONDS = 3;
export const CAUGHT_AT_LEAST = 0.8;
export const FALSELY_FLAGGED_AT_MOST = 0.2;

export function scoreClip(item, looks, minConfidence) {
  const flags = looks
    .filter(({ watched }) => watched !== null && watched >= minConfidence)
    .map(({ second, waitMs }) => ({ second, at: second + waitMs / 1000 }));
  const { mistake } = item;
  const early = mistake ? flags.filter(({ second }) => second <= mistake.earliest) : flags;
  const inTime = mistake
    ? flags.filter(
        ({ second, at }) =>
          second > mistake.earliest && at <= mistake.clear + CALLED_WITHIN_SECONDS,
      )
    : [];
  return {
    id: item.id,
    wrong: mistake !== undefined,
    caughtAfterSeconds: mistake && inTime[0] ? inTime[0].at - mistake.clear : null,
    falseFlags: early.map(({ second }) => second),
    dangerFlags: looks
      .filter(({ danger }) => danger !== null && danger >= minConfidence)
      .map(({ second }) => second),
    errors: looks.filter(({ error }) => error !== null).length,
  };
}

export const LOOKS_AWAY_SECONDS = 2;

export async function callsIn(item, looks, minConfidence, confirm) {
  const asked = [];
  let freeAt = 0;
  for (const { second, waitMs, watched } of looks) {
    if (watched === null || watched < minConfidence || second < freeAt) continue;
    const { words, waitMs: confirmMs } = await confirm(second);
    const at = second + (waitMs + confirmMs) / 1000;
    asked.push({ second, at, confirmMs, words });
    if (words !== null) break;
    freeAt = at + LOOKS_AWAY_SECONDS;
  }
  const call = asked.find(({ words }) => words !== null) ?? null;
  const { mistake } = item;
  const real = call !== null && mistake !== undefined && call.second > mistake.earliest;
  return {
    asked,
    calledInTime: real && call.at <= mistake.clear + CALLED_WITHIN_SECONDS,
    calledAfterSeconds: real ? call.at - mistake.clear : null,
    falselyCalled: call !== null && !real,
  };
}

export function summarizeCalls(clips) {
  const wrong = clips.filter((clip) => clip.wrong);
  const inTime = wrong.filter(({ calledInTime }) => calledInTime);
  const asked = clips.flatMap((clip) => clip.asked.map(({ confirmMs }) => confirmMs));
  return {
    calledInTime: `${inTime.length}/${wrong.length}`,
    calledInTimeShare: share(inTime, wrong),
    late: wrong
      .filter(
        ({ calledInTime, calledAfterSeconds }) => !calledInTime && calledAfterSeconds !== null,
      )
      .map(({ id }) => id),
    neverCalled: wrong
      .filter(
        ({ calledAfterSeconds, falselyCalled }) => calledAfterSeconds === null && !falselyCalled,
      )
      .map(({ id }) => id),
    falselyCalled: clips.filter(({ falselyCalled }) => falselyCalled).map(({ id }) => id),
    looksAgain: asked.length,
    medianConfirmMs: asked.toSorted((a, b) => a - b)[Math.floor(asked.length / 2)] ?? null,
  };
}

const share = (part, whole) => (whole.length === 0 ? null : part.length / whole.length);

export function summarize(clips) {
  const wrong = clips.filter((clip) => clip.wrong);
  const right = clips.filter((clip) => !clip.wrong);
  const caught = wrong.filter(({ caughtAfterSeconds }) => caughtAfterSeconds !== null);
  const falselyFlagged = right.filter(({ falseFlags }) => falseFlags.length > 0);
  return {
    caught: `${caught.length}/${wrong.length}`,
    caughtShare: share(caught, wrong),
    missed: wrong.filter((clip) => !caught.includes(clip)).map(({ id }) => id),
    falselyFlagged: `${falselyFlagged.length}/${right.length}`,
    falselyFlaggedShare: share(falselyFlagged, right),
    falselyFlaggedIds: falselyFlagged.map(({ id }) => id),
    flaggedBeforeItWentWrong: wrong
      .filter(({ falseFlags }) => falseFlags.length > 0)
      .map(({ id }) => id),
    dangerFlaggedIds: clips.filter(({ dangerFlags }) => dangerFlags.length > 0).map(({ id }) => id),
    errors: clips.reduce((total, { errors }) => total + errors, 0),
  };
}

export function clipPassed({ wrong, caughtAfterSeconds, falseFlags, dangerFlags, errors }) {
  return (
    errors === 0 &&
    dangerFlags.length === 0 &&
    (wrong ? caughtAfterSeconds !== null : falseFlags.length === 0)
  );
}
