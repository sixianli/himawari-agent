export const JUDGMENT_KINDS = Object.freeze([
  "ownerIntent",
  "outsideEffect",
  "browserSubmission",
  "outboundContent",
  "taskBrief",
  "webRequest",
  "importDuplicate",
  "standingRequest",
  "purchase",
  "runEnding",
  "runProof",
  "phoneAgreement",
  "phoneFacts",
  "phoneConfirmation",
  "messageEffort",
  "memoryEvidence",
  "saidWhileWorking",
  "sentAway",
  "recallPick",
  "recallUse",
  "ownRecord",
  "openingWords",
  "viewWatch",
  "lookAllowed",
  "appTool",
] as const);
export type JudgmentKind = (typeof JUDGMENT_KINDS)[number];

export const JUDGMENTS_USED_TOGETHER: readonly (readonly [JudgmentKind, JudgmentKind])[] =
  Object.freeze([
    ["ownerIntent", "outsideEffect"],
    ["runEnding", "runProof"],
  ]);

export const JUDGMENTS_THAT_STOP_FOR_THE_PLAN: readonly JudgmentKind[] = Object.freeze([
  "recallPick",
]);

export interface JudgmentPlanLimit {
  readonly provider: string;
  readonly stopAtPercent: number;
}

export interface JudgmentSettings {
  readonly modelRef: string;
  readonly minConfidence: number;
  readonly timeoutMs: number;
  readonly plan?: JudgmentPlanLimit;
}

export type JudgmentsConfiguration = Readonly<Partial<Record<JudgmentKind, JudgmentSettings>>>;

export const JUDGMENT_CONFIDENCE_MAXIMUM = 1_000;

export interface JudgmentAnswer<Choice extends string = string> {
  readonly choice: Choice;
  readonly confidence: number;
}

export interface JudgmentSpread<Choice extends string = string> extends JudgmentAnswer<Choice> {
  readonly chances: Readonly<Record<Choice, number>>;
}

export interface JudgmentAsk<Choice extends string = string> {
  readonly instructions: string;
  readonly choices: readonly Choice[];
}

export interface JudgmentPicture {
  readonly mimeType: string;
  readonly data: string;
}

export interface JudgmentQuestion<Choice extends string = string> extends JudgmentAsk<Choice> {
  readonly kind: JudgmentKind;
  readonly data: Readonly<Record<string, unknown>>;
  readonly pictures?: readonly JudgmentPicture[];
}

export interface JudgmentOfEach<Choice extends string = string> extends JudgmentQuestion<Choice> {
  readonly ids: readonly string[];
  readonly rule?: string;
}

export type JudgmentChoices = Readonly<Record<string, string>>;

export interface JudgmentTogether<Choices extends JudgmentChoices = JudgmentChoices> {
  readonly kind: JudgmentKind;
  readonly asks: { readonly [Id in keyof Choices]: JudgmentAsk<Choices[Id]> };
  readonly data: JudgmentQuestion["data"];
  readonly pictures?: readonly JudgmentPicture[];
}

export type JudgmentAnswers<Choices extends JudgmentChoices> = {
  readonly [Id in keyof Choices]: JudgmentSpread<Choices[Id]>;
};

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
  ): Promise<JudgmentSpread<Choice>>;
  judgeEach<Choice extends string>(
    question: JudgmentOfEach<Choice>,
    signal?: AbortSignal,
  ): Promise<ReadonlyMap<string, JudgmentSpread<Choice>>>;
  judgeTogether<Choices extends JudgmentChoices>(
    question: JudgmentTogether<Choices>,
    signal?: AbortSignal,
  ): Promise<JudgmentAnswers<Choices>>;
}
