import { randomUUID } from "node:crypto";
import {
  trialDraft,
  type UserComputerExecInput,
  type UserComputers,
  type UserComputerTrialDrafts,
} from "@himawari-agent/runtime-sandbox/computers";
import { LOCKED_FILE_SCRIPT } from "./production-locked-file-script.js";

const STATE_OUTPUT_BYTES = 8 * 1024;
const CHUNK_BYTES = 4 * 1024 * 1024;

export type LockedFileState = "locked" | "open" | "missing" | "unsupported" | "failed";
export type UnlockRefusal = "wrong_password" | Exclude<LockedFileState, "locked">;

export interface UnlockedFile {
  readonly name: string;
  readonly bytes: number;
  readonly source: AsyncIterable<Uint8Array>;
}

export type UnlockOutcome<T> =
  | { readonly state: "opened"; readonly used: number; readonly value: T }
  | { readonly state: UnlockRefusal };

export interface ProductionLockedFiles {
  inspect(input: {
    readonly ownerId: string;
    readonly runId: string;
    readonly path: string;
    readonly deadlineAt: string;
  }): Promise<LockedFileState>;
  unlock<T>(
    input: {
      readonly ownerId: string;
      readonly path: string;
      readonly passwords: readonly string[];
      readonly deadlineAt: string;
    },
    use: (file: UnlockedFile) => Promise<T>,
  ): Promise<UnlockOutcome<T>>;
}

interface ScriptAnswer {
  readonly state: LockedFileState | "wrong_password" | "opened";
  readonly name?: string;
  readonly bytes?: number;
  readonly used?: number;
}

export function createLockedFiles(options: {
  readonly computers: UserComputers & Pick<UserComputerTrialDrafts, "dropTrialDraft">;
  readonly workspace: string;
  readonly draftOf: (runId: string) => Promise<string>;
}): ProductionLockedFiles {
  const { computers, workspace } = options;
  type Place = Pick<UserComputerExecInput, "ownerId" | "draft" | "deadlineAt">;
  const exec = (
    place: Place,
    argv: readonly string[],
    maxOutputBytes: number,
    stdin?: Uint8Array,
  ) =>
    computers.exec({
      ...place,
      argv,
      ...(stdin ? { stdin } : {}),
      cwd: workspace,
      allowedDomains: [],
      maxOutputBytes,
    });
  const ask = async (
    place: Place,
    path: string,
    opened: string,
    passwords: readonly string[],
  ): Promise<ScriptAnswer> => {
    const done = await exec(
      place,
      ["/usr/bin/python3", "-I", "-c", LOCKED_FILE_SCRIPT, workspace, path, opened],
      STATE_OUTPUT_BYTES,
      new TextEncoder().encode(JSON.stringify({ passwords })),
    );
    if (done.exitCode !== 0 || done.truncated) return { state: "failed" };
    return JSON.parse(new TextDecoder().decode(done.stdout)) as ScriptAnswer;
  };
  async function* pieces(place: Place, opened: string, bytes: number): AsyncGenerator<Uint8Array> {
    for (let offset = 0; offset < bytes; offset += CHUNK_BYTES) {
      const piece = await exec(
        place,
        [
          "sh",
          "-c",
          'tail -c "+$2" -- "$1" | head -c "$3"',
          "himawari-unlocked",
          opened,
          String(offset + 1),
          String(CHUNK_BYTES),
        ],
        CHUNK_BYTES,
      );
      if (piece.exitCode !== 0 || piece.stdout.byteLength !== Math.min(CHUNK_BYTES, bytes - offset))
        throw new Error("UNLOCKED_FILE_INCOMPLETE");
      yield piece.stdout;
    }
  }
  return {
    async inspect({ ownerId, runId, path, deadlineAt }) {
      const answer = await ask(
        { ownerId, draft: await options.draftOf(runId), deadlineAt },
        path,
        "/dev/null",
        [],
      );
      if (answer.state === "opened" || answer.state === "wrong_password") return "failed";
      return answer.state;
    },
    async unlock({ ownerId, path, passwords, deadlineAt }, use) {
      const alone = randomUUID();
      const draft = trialDraft(`password-file:${alone}`);
      const place = { ownerId, draft, deadlineAt };
      const opened = `/tmp/himawari-unlocked-${alone}`;
      try {
        const { state, name, bytes, used } = await ask(place, path, opened, passwords);
        if (state === "locked") return { state: "wrong_password" };
        if (state !== "opened") return { state };
        if (name === undefined || bytes === undefined || used === undefined)
          return { state: "failed" };
        return {
          state: "opened",
          used,
          value: await use({ name, bytes, source: pieces(place, opened, bytes) }),
        };
      } finally {
        await computers.dropTrialDraft({ ownerId, draft });
      }
    },
  };
}
