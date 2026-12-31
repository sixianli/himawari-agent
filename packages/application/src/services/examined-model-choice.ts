const DAY_MS = 24 * 60 * 60 * 1000;
const FAILURE_WINDOW_MS = 7 * DAY_MS;
const FAILURES_BEFORE_STEPPING_BACK = 2;

export interface ExamRequirement {
  readonly questionSet: string;
  readonly questionSetDigest: string;
  readonly questions: number;
}

export interface ModelJobNeeds {
  readonly kind: string;
  readonly usesTools: boolean;
  readonly materialTokens: number;
  readonly someoneWaits: boolean;
  readonly mustPass: boolean;
  readonly exam: ExamRequirement;
}

export interface ExamResult {
  readonly questionSet: string;
  readonly questionSetDigest: string;
  readonly modelRef: string;
  readonly thinkingLevel: string | null;
  readonly questions: number;
  readonly passed: number;
  readonly medianMs: number;
  readonly usdPerQuestion: number;
  readonly finishedAt: string;
}

export interface ExaminableModel {
  readonly ref: string;
  readonly usable: boolean;
  readonly usesTools: boolean;
  readonly contextTokens: number;
  readonly thinkingLevels?: readonly string[];
}

export function fullResults(
  exam: ExamRequirement,
  results: readonly ExamResult[],
): readonly ExamResult[] {
  const latest = new Map<string, ExamResult>();
  for (const result of results) {
    if (
      result.questionSet !== exam.questionSet ||
      result.questionSetDigest !== exam.questionSetDigest ||
      result.questions !== exam.questions
    )
      continue;
    const key = JSON.stringify([result.modelRef, result.thinkingLevel]);
    const known = latest.get(key);
    if (!known || Date.parse(known.finishedAt) < Date.parse(result.finishedAt))
      latest.set(key, result);
  }
  return [...latest.values()];
}

export function sameGrade(passed: number, mostPassed: number): boolean {
  return mostPassed - passed <= 1;
}

export function passesExam({ passed, questions }: ExamResult): boolean {
  return sameGrade(passed, questions);
}

function stillOffered(result: ExamResult, models: readonly ExaminableModel[]): boolean {
  const levels = models.find(({ ref }) => ref === result.modelRef)?.thinkingLevels ?? [];
  return (
    result.thinkingLevel === null || levels.length === 0 || levels.includes(result.thinkingLevel)
  );
}

function bestOf(results: readonly ExamResult[], someoneWaits: boolean): ExamResult | null {
  const mostPassed = Math.max(...results.map(({ passed }) => passed));
  const asGood = results.filter(({ passed }) => sameGrade(passed, mostPassed));
  const [best] = asGood.sort(
    (one, other) =>
      (someoneWaits ? one.medianMs - other.medianMs : 0) ||
      one.usdPerQuestion - other.usdPerQuestion ||
      other.passed - one.passed ||
      one.modelRef.localeCompare(other.modelRef),
  );
  return best ?? null;
}

export function bestExaminedModelForJob(
  needs: ModelJobNeeds,
  models: readonly ExaminableModel[],
  results: readonly ExamResult[],
): ExamResult | null {
  const able = new Set(
    models
      .filter(
        (model) =>
          model.usable &&
          (model.usesTools || !needs.usesTools) &&
          model.contextTokens >= needs.materialTokens,
      )
      .map(({ ref }) => ref),
  );
  return bestOf(
    fullResults(needs.exam, results).filter(
      (result) =>
        able.has(result.modelRef) &&
        stillOffered(result, models) &&
        (!needs.mustPass || passesExam(result)),
    ),
    needs.someoneWaits,
  );
}

export interface MonthEndSpend {
  readonly spentUsd: number;
  readonly capUsd: number;
  readonly daysLeft: number;
  readonly otherUsdPerDay: number;
  readonly mainConversationUsdPerDay: (modelRef: string) => number | null;
}

export function projectedMonthEndUsd(spend: MonthEndSpend, modelRef: string): number | null {
  const perDay = spend.mainConversationUsdPerDay(modelRef);
  return perDay === null ? null : spend.spentUsd + (perDay + spend.otherUsdPerDay) * spend.daysLeft;
}

export function bestAffordableMainModel(
  exam: ExamRequirement,
  models: readonly ExaminableModel[],
  results: readonly ExamResult[],
  spend: MonthEndSpend,
): ExamResult | null {
  const able = new Set(
    models
      .filter(({ ref, usable, usesTools }) => {
        const monthEnd = usable && usesTools ? projectedMonthEndUsd(spend, ref) : null;
        return monthEnd !== null && monthEnd <= spend.capUsd;
      })
      .map(({ ref }) => ref),
  );
  return bestOf(
    fullResults(exam, results).filter(({ modelRef }) => able.has(modelRef)),
    true,
  );
}

export function stepsBackToMainModel(failedAt: readonly string[], examFinishedAt: string): boolean {
  const sinceExam = failedAt
    .map((at) => Date.parse(at))
    .filter((at) => at > Date.parse(examFinishedAt))
    .sort((one, other) => one - other);
  return sinceExam.some((at, index) => {
    const earlier = sinceExam[index - (FAILURES_BEFORE_STEPPING_BACK - 1)];
    return earlier !== undefined && at - earlier <= FAILURE_WINDOW_MS;
  });
}
