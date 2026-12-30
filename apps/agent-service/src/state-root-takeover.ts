import {
  SQLITE_PERSISTENCE_ERROR_CODES,
  type SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";

export const STARTUP_RETRY_DELAY_MS = 50;

export function writeStartupStep(output: NodeJS.WritableStream, step: string): void {
  writeServiceDiagnostic(output, {
    component: "agent-service",
    event: "startup.step",
    step,
    elapsedMs: Math.round(performance.now()),
  });
}

export async function takeOverStateRoot(input: {
  readonly repository: SqliteProductStateRepository;
  readonly output: NodeJS.WritableStream;
}): Promise<void> {
  let standing = false;
  for (;;) {
    try {
      await input.repository.promote();
      return;
    } catch (error) {
      if (stableErrorCode(error) !== SQLITE_PERSISTENCE_ERROR_CODES.STATE_ROOT_LOCKED) throw error;
    }
    if (!standing) {
      standing = true;
      writeStartupStep(input.output, "standby");
    }
    await new Promise<void>((resolve) => setTimeout(resolve, STARTUP_RETRY_DELAY_MS));
  }
}
