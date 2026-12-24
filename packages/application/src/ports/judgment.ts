export const JUDGMENT_KINDS = Object.freeze([
  "ownerIntent",
  "outsideEffect",
  "browserSubmission",
  "outboundContent",
  "webRequest",
  "importDuplicate",
  "runEnding",
  "runProof",
  "voiceSight",
  "phoneAgreement",
  "phoneFacts",
  "phoneConfirmation",
] as const);
export type JudgmentKind = (typeof JUDGMENT_KINDS)[number];

export const JUDGMENTS_USED_TOGETHER: readonly (readonly [JudgmentKind, JudgmentKind])[] =
  Object.freeze([
    ["ownerIntent", "outsideEffect"],
    ["runEnding", "runProof"],
  ]);

export interface JudgmentSettings {
  readonly modelRef: string;
  readonly reasonFirst: boolean;
  readonly minConfidence: number;
  readonly timeoutMs: number;
}

export type JudgmentsConfiguration = Readonly<Partial<Record<JudgmentKind, JudgmentSettings>>>;

export const JUDGMENT_CONFIDENCE_MAXIMUM = 1_000;

export interface JudgmentAnswer<Choice extends string = string> {
  readonly choice: Choice;
  readonly confidence: number;
}

export interface JudgmentQuestion<Choice extends string = string> {
  readonly kind: JudgmentKind;
  readonly instructions: string;
  readonly choices: readonly Choice[];
  readonly data: Readonly<Record<string, unknown>>;
}

export interface JudgmentOfEach<Choice extends string = string> extends JudgmentQuestion<Choice> {
  readonly ids: readonly string[];
}

export const JUDGMENT_FAILURES = Object.freeze([
  "NOT_CONFIGURED",
  "MODEL_MISSING",
  "CANCELLED",
  "TIMED_OUT",
  "DATA_TOO_LARGE",
  "NOT_SENT",
  "REFUSED",
  "UNREACHABLE",
  "ANSWER_INVALID",
  "DECLINED",
] as const);
export type JudgmentFailureCode = (typeof JUDGMENT_FAILURES)[number];

export class JudgmentFailure extends Error {
  readonly code: JudgmentFailureCode;
  readonly httpStatus: number | null;
  constructor(code: JudgmentFailureCode, httpStatus: number | null = null) {
    super(httpStatus === null ? `JUDGMENT_${code}` : `JUDGMENT_${code}_${httpStatus}`);
    this.name = "JudgmentFailure";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface JudgmentPort {
  settings(kind: JudgmentKind): JudgmentSettings | undefined;
  judge<Choice extends string>(
    question: JudgmentQuestion<Choice>,
    signal?: AbortSignal,
  ): Promise<JudgmentAnswer<Choice>>;
  judgeEach<Choice extends string>(
    question: JudgmentOfEach<Choice>,
    signal?: AbortSignal,
  ): Promise<ReadonlyMap<string, JudgmentAnswer<Choice>>>;
}
