import type { RunInCallPort } from "@himawari-agent/application/runtime-port";

export interface LiveCall {
  readonly callId: string;
  hangUp(runId: string): void;
  tryingAgain(runId: string): void;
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

  hangUp(runId: string): void {
    this.#live?.hangUp(runId);
  }

  tryingAgain(runId: string): void {
    this.#live?.tryingAgain(runId);
  }
}
