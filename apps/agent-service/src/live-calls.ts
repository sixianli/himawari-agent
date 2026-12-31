import type { CallPicture, CallView, ThreadRepositoryPort } from "@himawari-agent/application";
import type { RunInCallPort } from "@himawari-agent/application/runtime-port";

export interface LiveCall {
  readonly callId: string;
  readonly view: Pick<CallView, "latest" | "turnOff"> | null;
  stopLooking(): void;
  hangUp(runId: string): void;
  tryingAgain(runId: string): void;
  urges(runId: string, jobRunId: string): void;
  takeBack(runId: string): boolean;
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
    return (await this.#showing(runId))?.view.latest(count) ?? [];
  }

  async stopLooking(runId: string): Promise<boolean> {
    const showing = await this.#showing(runId);
    if (!showing) return false;
    const shown = showing.view.turnOff();
    showing.live.stopLooking();
    return shown;
  }

  async #showing(runId: string) {
    const live = this.#live;
    if (!live?.view || !(await this.#callsHeardIn(runId)).includes(live.callId)) return null;
    return { live, view: live.view };
  }

  hangUp(runId: string): void {
    this.#live?.hangUp(runId);
  }

  tryingAgain(runId: string): void {
    this.#live?.tryingAgain(runId);
  }

  urges(runId: string, jobRunId: string): void {
    this.#live?.urges(runId, jobRunId);
  }

  takeBack(runId: string): boolean {
    return this.#live?.takeBack(runId) ?? true;
  }
}
