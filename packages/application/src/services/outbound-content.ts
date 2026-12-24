import { OUTBOUND_CONTENT_QUESTION, TASK_BRIEF_QUESTION } from "@himawari-agent/prompt-catalog";
import { JudgmentFailure, type JudgmentPort } from "../ports/judgment.js";
import {
  OUTBOUND_CONTENT_VERDICTS,
  type OutboundContentAnswer,
  type OutboundContentCheckPort,
  type OutboundContentCheckRequest,
} from "../ports/outbound-content-check.js";
import {
  assertJudgmentDataFits,
  JUDGMENT_DATA_MAXIMUM_BYTES,
  judgmentDataBytes,
} from "./judgment-data.js";

const QUESTIONS = Object.freeze({
  web_address: OUTBOUND_CONTENT_QUESTION,
  typed_text: OUTBOUND_CONTENT_QUESTION,
  task_brief: TASK_BRIEF_QUESTION,
});

const DECLINED_TO_READ = Object.freeze({ choice: "carries", confidence: 0 } as const);

function latestThatFit(texts: readonly string[], maximumBytes: number): readonly string[] {
  const kept: string[] = [];
  let remaining = maximumBytes;
  for (const text of texts.toReversed()) {
    remaining -= judgmentDataBytes(text) + 1;
    if (remaining < 0) break;
    kept.unshift(text);
  }
  return kept;
}

export class OutboundContentJudgment implements OutboundContentCheckPort {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  async check(
    request: OutboundContentCheckRequest,
    signal?: AbortSignal,
  ): Promise<OutboundContentAnswer> {
    const { ownerWords, task, outgoing, readings, earlier } = request;
    const { kind, to, content } = outgoing;
    const data = { ownerWords, task, outgoing: { kind, to, content }, readings };
    const alone = { ...data, earlier: [] };
    assertJudgmentDataFits(alone);
    const room = JUDGMENT_DATA_MAXIMUM_BYTES - judgmentDataBytes(alone);
    const answered = this.#judge.judge(
      {
        kind: "outboundContent",
        instructions: QUESTIONS[kind].text,
        choices: OUTBOUND_CONTENT_VERDICTS,
        data: { ...data, earlier: latestThatFit(earlier, room) },
      },
      signal,
    );
    const { choice, confidence } = await answered.catch((error: unknown) => {
      if (error instanceof JudgmentFailure && error.code === "DECLINED") return DECLINED_TO_READ;
      throw error;
    });
    return Object.freeze({ verdict: choice, confidence });
  }
}

export function outboundContentIsClean(
  answer: OutboundContentAnswer,
  minimumConfidence: number,
): boolean {
  return answer.verdict === "clean" && answer.confidence >= minimumConfidence;
}

const MINIMUM_ENCODED_CHARACTERS = 8;
const MINIMUM_DECODED_CHARACTERS = 5;
const MAXIMUM_JOINED_STARTS = 16;
const ENCODED_WORD = new RegExp(`[A-Za-z0-9+/_-]{${MINIMUM_ENCODED_CHARACTERS},}={0,2}`, "gu");
const HEX_WORD = /^(?:[0-9a-f]{2})+$/iu;
const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const REPLACEMENT_CHARACTER = 0xfffd;
const WHITESPACE_CONTROLS = new Set([9, 10, 13]);

function printable(text: string): boolean {
  return Array.from(text).every((character) => {
    const code = character.codePointAt(0) as number;
    return code !== REPLACEMENT_CHARACTER && (code >= 32 || WHITESPACE_CONTROLS.has(code));
  });
}

function readable(bytes: Uint8Array): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return Array.from(text).length >= MINIMUM_DECODED_CHARACTERS && printable(text)
      ? text
      : undefined;
  } catch {
    return undefined;
  }
}

function percentDecoded(text: string): string {
  const spaced = text.replace(/\+/gu, " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced.replace(/(?:%[0-9a-f]{2})+/giu, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run;
      }
    });
  }
}

function base32Bytes(word: string): Uint8Array | undefined {
  const indexes = Array.from(word.toLowerCase().replace(/=+$/u, ""), (character) =>
    BASE32_ALPHABET.indexOf(character),
  );
  if (indexes.includes(-1)) return undefined;
  const bits = indexes.map((index) => index.toString(2).padStart(5, "0")).join("");
  return Uint8Array.from(bits.match(/.{8}/gu) ?? [], (byte) => Number.parseInt(byte, 2));
}

function decodedWord(word: string): readonly (string | undefined)[] {
  const base32 = base32Bytes(word);
  return [
    HEX_WORD.test(word) ? readable(Buffer.from(word, "hex")) : undefined,
    readable(Buffer.from(word, "base64")),
    base32 ? readable(base32) : undefined,
  ];
}

function encodedPieces(text: string): readonly string[] {
  return (text.match(ENCODED_WORD) ?? []).flatMap((word) => {
    const segments = word.split("/");
    const joined = segments
      .slice(0, MAXIMUM_JOINED_STARTS)
      .map((_, index) => segments.slice(index).join("/"));
    return [...segments, ...joined];
  });
}

export function plainReadings(content: string): readonly string[] {
  const stages = [content];
  for (;;) {
    const current = stages.at(-1) as string;
    const next = percentDecoded(current);
    if (next === current) break;
    stages.push(next);
  }
  const readings = new Set(stages.slice(1));
  for (const piece of new Set(stages.flatMap(encodedPieces)))
    if (piece.length >= MINIMUM_ENCODED_CHARACTERS)
      for (const reading of decodedWord(piece)) if (reading) readings.add(reading);
  readings.delete(content);
  return Object.freeze([...readings]);
}
