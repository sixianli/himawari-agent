import { exportPiOutputFile } from "./pi-output-export.js";

export type PiResultOutputFitter = (json: string, maxBytes: number) => string | null;

const FULL_OUTPUT_ENVELOPE_RESERVE = 512;
const FULL_OUTPUT_KEPT = "本次受保护结果的 fullOutput 字段";
const FULL_OUTPUT_DROPPED = "完整输出超过上限，未保留";
const FULL_OUTPUT_SECRET_DROPPED = "完整输出不是文字且含疑似密钥，未保留";

export async function formatForegroundPiResult(input: {
  readonly tool: string;
  readonly result: {
    readonly content: readonly { readonly type: string; readonly text?: string }[];
    readonly details?: unknown;
    readonly isError: boolean;
  };
  readonly commandExitCode: number | null;
  readonly verifiedWrite: unknown;
  readonly privateDirectory: string;
  readonly maxOutputBytes: number;
  readonly fitOutput: PiResultOutputFitter;
  readonly source: Readonly<Record<string, unknown>>;
}): Promise<{ readonly output: string; readonly exitCode: number }> {
  const details =
    input.result.details && typeof input.result.details === "object"
      ? ({ ...input.result.details } as Record<string, unknown>)
      : {};
  const fullPath = details["fullOutputPath"];
  delete details["fullOutputPath"];
  const truncation = details["truncation"];
  if (truncation && typeof truncation === "object" && !Array.isArray(truncation)) {
    const metadata = { ...(truncation as Record<string, unknown>) };
    delete metadata["content"];
    details["truncation"] = metadata;
  }
  const hasFullOutput = typeof fullPath === "string";

  const content = (placeholder: string) =>
    input.result.content.map((part) =>
      hasFullOutput && part.type === "text" && typeof part.text === "string"
        ? { ...part, text: part.text.replaceAll(fullPath, placeholder) }
        : part,
    );

  const serialize = (parts: readonly unknown[], fullOutput: unknown): string =>
    JSON.stringify({
      schemaVersion: "pi-result.v1",
      tool: input.tool,
      content: parts,
      details,
      fullOutput,
      isError: input.result.isError,
      commandExitCode: input.commandExitCode,
      verifiedWrite: input.verifiedWrite,
      source: input.source,
    });

  const fitBody = (json: string): string => {
    const fitted = input.fitOutput(json, input.maxOutputBytes);
    if (fitted === null) throw new Error("PI_RESULT_OUTPUT_LIMIT");
    return fitted;
  };

  const exitCode = !input.result.isError
    ? 0
    : input.commandExitCode && input.commandExitCode > 0 && input.commandExitCode < 256
      ? input.commandExitCode
      : 1;

  const bodyOnly = fitBody(serialize(content(FULL_OUTPUT_DROPPED), null));
  if (hasFullOutput) {
    const remaining =
      input.maxOutputBytes - Buffer.byteLength(bodyOnly) - FULL_OUTPUT_ENVELOPE_RESERVE;
    if (remaining > 0) {
      const fileBudget = Math.max(1, Math.floor((remaining * 3) / 4));
      let exported: unknown;
      try {
        exported = await exportPiOutputFile(fullPath as string, input.privateDirectory, fileBudget);
      } catch (error) {
        if (error instanceof Error && error.message === "PI_OUTPUT_SECRET_DROPPED")
          return {
            output: fitBody(serialize(content(FULL_OUTPUT_SECRET_DROPPED), null)),
            exitCode,
          };
        if (error instanceof Error && error.message === "PI_OUTPUT_FILE_REJECTED") exported = null;
        else throw error;
      }
      if (exported) {
        const kept = input.fitOutput(
          serialize(content(FULL_OUTPUT_KEPT), exported),
          input.maxOutputBytes,
        );
        if (kept !== null) return { output: kept, exitCode };
      }
    }
  }
  return { output: bodyOnly, exitCode };
}
