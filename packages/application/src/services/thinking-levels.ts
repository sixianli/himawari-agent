import { RUN_THINKING_LEVELS, type RunThinkingLevel } from "../ports/run-execution-source.js";

const depthOf = (level: string): number =>
  RUN_THINKING_LEVELS.findIndex((known) => known === level);

function offeredThinkingLevels(levels: readonly string[]): readonly RunThinkingLevel[] {
  return RUN_THINKING_LEVELS.filter((level) => levels.includes(level));
}

export function defaultThinkingLevel(levels: readonly string[]): RunThinkingLevel | undefined {
  const offered = offeredThinkingLevels(levels);
  return (
    (["medium", "low"] as const).find((level) => offered.includes(level)) ??
    offered.find((level) => level !== "off") ??
    offered[0]
  );
}

export function closestThinkingLevel(
  levels: readonly string[],
  wanted: string,
): RunThinkingLevel | undefined {
  const offered = offeredThinkingLevels(levels);
  return offered.findLast((level) => depthOf(level) <= depthOf(wanted)) ?? offered[0];
}

export function usualThinkingLevel(
  levels: readonly string[],
  picked: {
    readonly byOwner?: RunThinkingLevel | null | undefined;
    readonly byExam?: RunThinkingLevel | undefined;
  },
): RunThinkingLevel | undefined {
  if (picked.byOwner) return closestThinkingLevel(levels, picked.byOwner) ?? picked.byOwner;
  return picked.byExam ?? defaultThinkingLevel(levels);
}
