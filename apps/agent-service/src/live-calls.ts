import type { CallPicture, CallView, ThreadRepositoryPort } from "@himawari-agent/application";
import type { RunInCallPort } from "@himawari-agent/application/runtime-port";

export interface LiveCall {
  readonly callId: string;
  readonly view: Pick<CallView, "latest"> | null;
  hangUp(runId: string): void;
  tryingAgain(runId: string): void;
}

type Threads = Pick<ThreadRepositoryPort, "readRunOwnerMessages" | "readCallSpeech">;
type Scope = Pick<Parameters<Threads["readCallSpeech"]>[0], "ownerId" | "agentId">;

export async function callsHeardIn(
  threads: Threads,
  scope: Scope,
  runId: string,
): Promise<readonly string[]> {
  const heard = await threads.readRunOwnerMessages({ ...scope, runId: runId as never });
  const spoken = await threads.readCallSpeech({
    ...scope,
    messageIds: heard.map(({ messageId }) => messageId),
  });
  return spoken.map(({ callId }) => callId);
}

export class LiveCalls implements RunInCallPort {
  readonly #callsHeardIn: (runId: string) => Promise<readonly string[]>;
  #live: LiveCall | null = null;

  constructor(callsHeardIn: (runId: string) => Promise<readonly string[]>) {
    this.#callsHeardIn = callsHeardIn;
  }

  open(call: LiveCall): () => void {
    this.#live = call;
    return () => {
      if (this.#live === call) this.#live = null;
    };
  }

  async spokenInCall(runId: string): Promise<boolean> {
    const live = this.#live;
    return live !== null && (await this.#callsHeardIn(runId)).includes(live.callId);
  }

  async picturesShownTo(runId: string, count: number): Promise<readonly CallPicture[]> {
    const live = this.#live;
    if (!live?.view || !(await this.#callsHeardIn(runId)).includes(live.callId)) return [];
    return live.view.latest(count);
  }

  hangUp(runId: string): void {
    this.#live?.hangUp(runId);
  }

  tryingAgain(runId: string): void {
    this.#live?.tryingAgain(runId);
  }
}
