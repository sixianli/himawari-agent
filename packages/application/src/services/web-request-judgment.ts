import { WEB_REQUEST_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";
import {
  WEB_REQUEST_VERDICTS,
  type WebRequest,
  type WebRequestAnswer,
  type WebRequestCheckPort,
} from "../ports/web-request-check.js";
import {
  assertJudgmentDataFits,
  JUDGMENT_DATA_MAXIMUM_BYTES,
  judgmentDataBytes,
} from "./judgment-data.js";

const EMPTY_TEXT_BYTES = judgmentDataBytes("");

function startThatFits(text: string, maximumBytes: number): string {
  let remaining = maximumBytes;
  let end = 0;
  for (const character of text) {
    remaining -= judgmentDataBytes(character) - EMPTY_TEXT_BYTES;
    if (remaining < 0) return text.slice(0, end);
    end += character.length;
  }
  return text;
}

export class WebRequestJudgment implements WebRequestCheckPort {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  async check(submission: WebRequest, signal?: AbortSignal): Promise<WebRequestAnswer> {
    const { method, url, contentType, bodyIsText, body, bodyTruncated } = submission;
    const head = { method, url, contentType, readable: bodyIsText };
    const alone = { ...head, onlyStart: false, body: "" };
    assertJudgmentDataFits(alone);
    const kept = startThatFits(body, JUDGMENT_DATA_MAXIMUM_BYTES - judgmentDataBytes(alone));
    const { choice, confidence } = await this.#judge.judge(
      {
        kind: "webRequest",
        instructions: WEB_REQUEST_QUESTION.text,
        choices: WEB_REQUEST_VERDICTS,
        data: { ...head, onlyStart: bodyTruncated || kept.length < body.length, body: kept },
      },
      signal,
    );
    return Object.freeze({ verdict: choice, confidence });
  }
}

export function webRequestLeavesNothing(
  answer: WebRequestAnswer,
  minimumConfidence: number,
): boolean {
  return answer.verdict === "nothing" && answer.confidence >= minimumConfidence;
}
