import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";

function stackFrames(reason: unknown): readonly string[] {
  if (!(reason instanceof Error) || typeof reason.stack !== "string") return [];
  return reason.stack
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at "))
    .slice(0, 12);
}

export function logUnhandledRejections(
  target: Pick<NodeJS.Process, "on">,
  errorOutput: NodeJS.WritableStream,
): void {
  target.on("unhandledRejection", (reason) => {
    try {
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "process.unhandled_rejection",
        code: stableErrorCode(reason),
        frames: stackFrames(reason),
      });
    } catch {}
  });
}
