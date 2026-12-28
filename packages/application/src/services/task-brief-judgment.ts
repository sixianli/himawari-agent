import { TASK_BRIEF_QUESTION } from "@himawari-agent/prompt-catalog";
import type { JudgmentPort } from "../ports/judgment.js";
import type {
  OutboundContentAnswer,
  OutboundContentCheckPort,
  OutboundContentCheckRequest,
} from "../ports/outbound-content-check.js";
import { judgeOutgoing } from "./outbound-content.js";

export class TaskBriefJudgment implements OutboundContentCheckPort {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  check(
    request: OutboundContentCheckRequest,
    signal?: AbortSignal,
  ): Promise<OutboundContentAnswer> {
    return judgeOutgoing(
      this.#judge,
      { kind: "taskBrief", instructions: TASK_BRIEF_QUESTION.text },
      request,
      signal,
    );
  }
}
