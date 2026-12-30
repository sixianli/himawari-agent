export declare const EVAL_RESULT_SCHEMA: "himawari-eval-result.v1";
export declare function longTaskResultQuestion(
  question: { readonly id: string },
  trials: readonly { readonly ok: boolean; readonly reasons: readonly string[] }[],
): {
  id: string;
  sha256: string;
  ok: boolean;
  trials: number;
  passes: number;
  title: string;
  reason?: string;
};
