export const THRESHOLD_CATEGORIES = [
  "identity",
  "preference",
  "relationship",
  "goal",
  "project",
  "rule",
  "health",
  "finance",
  "event",
  "other",
] as const;
export type ThresholdCategory = (typeof THRESHOLD_CATEGORIES)[number];

export interface ThresholdGate {
  readonly key: string;
  readonly label: string;
  readonly defaultThreshold: number;
  readonly byCategory: Readonly<Partial<Record<ThresholdCategory, number>>>;
}

export const MEMORY_AUTO_COMMIT_GATE: ThresholdGate = Object.freeze({
  key: "memory_candidate.auto_commit",
  label: "记忆候选自动存入",
  defaultThreshold: 850,
  byCategory: Object.freeze({}),
});

export const MEMORY_PERCEPTION_COMMIT_GATE: ThresholdGate = Object.freeze({
  key: "memory_candidate.perception_commit",
  label: "感知直接存入",
  defaultThreshold: 850,
  byCategory: Object.freeze({}),
});

export const VOICE_SCORE_MAX = 1000 as const;
export const VOICE_GATE_NEVER = VOICE_SCORE_MAX + 1;

export const OWNER_SPOKEN_GATE: ThresholdGate = Object.freeze({
  key: "perception.owner_spoken",
  label: "认出是主人在说话",
  defaultThreshold: VOICE_GATE_NEVER,
  byCategory: Object.freeze({}),
});

export const VOICE_COMMAND_AMBIENT_GATE: ThresholdGate = Object.freeze({
  key: "voice.command.ambient",
  label: "对着一旁的设备叫名字算主人的口头指令",
  defaultThreshold: VOICE_GATE_NEVER,
  byCategory: Object.freeze({}),
});

export const VOICE_AIRPODS_NEAR_GATE: ThresholdGate = Object.freeze({
  key: "voice.airpods.near_loudness",
  label: "AirPods 收到的是戴耳机的人自己的近处大声音",
  defaultThreshold: 700,
  byCategory: Object.freeze({}),
});

export function thresholdFor(gate: ThresholdGate, category: string | null): number {
  if (category !== null && Object.hasOwn(gate.byCategory, category))
    return gate.byCategory[category as ThresholdCategory] ?? gate.defaultThreshold;
  return gate.defaultThreshold;
}
