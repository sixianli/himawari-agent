export const MAXIMUM_FRAMES = 512;

export interface StackFrame {
  readonly binary: string;
  readonly uuid: string | null;
  readonly offset: number | null;
  readonly top: boolean;
}

export interface ResolvedFrame {
  readonly name: string;
  readonly location: string | null;
}

export type FrameResolver = (frame: StackFrame) => ResolvedFrame | null;

export const NO_SYMBOLS: FrameResolver = () => null;

type Json = Record<string, unknown>;

function record(value: unknown): Json | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : null;
}

function records(value: unknown): Json[] {
  return Array.isArray(value)
    ? value.map(record).filter((item): item is Json => item !== null)
    : [];
}

function heaviest(frames: Json[]): Json | null {
  return frames.reduce<Json | null>((best, frame) => {
    const count = typeof frame["sampleCount"] === "number" ? frame["sampleCount"] : 0;
    const bestCount = best && typeof best["sampleCount"] === "number" ? best["sampleCount"] : 0;
    return best === null || count > bestCount ? frame : best;
  }, null);
}

export function mainThreadFrames(callStack: string | null): StackFrame[] {
  if (callStack === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(callStack);
  } catch {
    return [];
  }
  const outer = record(parsed);
  const tree = record(outer?.["callStackTree"]) ?? outer;
  const threads = records(tree?.["callStacks"]);
  const thread = threads.find((item) => item["threadAttributed"] === true) ?? threads[0];
  const frames: StackFrame[] = [];
  let frame = heaviest(records(thread?.["callStackRootFrames"]));
  while (frame && frames.length < MAXIMUM_FRAMES) {
    const binary = frame["binaryName"];
    const uuid = frame["binaryUUID"];
    const offset = frame["offsetIntoBinaryTextSegment"];
    frames.push({
      binary: typeof binary === "string" && binary.length > 0 ? binary : "?",
      uuid: typeof uuid === "string" && uuid.length > 0 ? uuid : null,
      offset: typeof offset === "number" && Number.isSafeInteger(offset) ? offset : null,
      top: frames.length === 0,
    });
    frame = heaviest(records(frame["subFrames"]));
  }
  return frames;
}
