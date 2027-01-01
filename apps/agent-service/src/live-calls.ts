import type { CallPicture, CallView, ThreadRepositoryPort } from "@himawari-agent/application";
import type {
  RunInCallPort,
  RuntimeProjectionImage,
} from "@himawari-agent/application/runtime-port";

export interface LiveCall {
  readonly callId: string;
  readonly view: Pick<CallView, "look" | "lastLooked" | "turnOff" | "wentWith"> | null;
  stopLooking(): void;
  hangUp(runId: string): void;
  tryingAgain(runId: string): void;
  urges(runId: string, jobRunId: string): void;
  takeBack(runId: string): boolean;
}

type Threads = Pick<ThreadRepositoryPort, "readRunOwnerMessages" | "readCallSpeech">;
type Scope = Pick<Parameters<Threads["readCallSpeech"]>[0], "ownerId" | "agentId">;

export interface HeardInCall {
  readonly callId: string;
  readonly messageId: string;
}

export function pictureForModel(picture: CallPicture): RuntimeProjectionImage {
  const { mimeType, bytes, shows, words } = picture;
  return {
    mimeType,
    data: Buffer.from(bytes).toString("base64"),
    ...(shows === "screen" ? { ofPhoneScreen: true } : {}),
    ...(words === undefined ? {} : { words }),
  };
}

export async function heardInCalls(
  threads: Threads,
  scope: Scope,
  runId: string,
): Promise<readonly HeardInCall[]> {
  const heard = await threads.readRunOwnerMessages({ ...scope, runId: runId as never });
  return threads.readCallSpeech({
    ...scope,
    messageIds: heard.map(({ messageId }) => messageId),
  });
}

export class LiveCalls implements RunInCallPort {
  readonly #heardInCalls: (runId: string) => Promise<readonly HeardInCall[]>;
  #live: LiveCall | null = null;
  #leftAfter: string | null = null;
  #sentAway: { readonly runId: string; readonly verdict: Promise<boolean> } | null = null;

  constructor(heardInCalls: (runId: string) => Promise<readonly HeardInCall[]>) {
    this.#heardInCalls = heardInCalls;
  }

  open(call: LiveCall): () => void {
    this.#live = call;
    return () => {
      if (this.#live === call) this.#live = null;
    };
  }

  async spokenInCall(runId: string): Promise<boolean> {
    const live = this.#live;
    if (live !== null && (await this.#saidIn(live, runId)).length > 0) return true;
    return this.#leftAfter === runId;
  }

  judging(runId: string, verdict: Promise<boolean>): void {
    this.#sentAway = { runId, verdict };
  }

  async sentAway(runId: string): Promise<boolean> {
    return this.#sentAway?.runId === runId && (await this.#sentAway.verdict);
  }

  leftAfter(runId: string): void {
    this.#leftAfter = runId;
  }

  async pictureSaidWith(runId: string): Promise<RuntimeProjectionImage | undefined> {
    const live = this.#live;
    return live?.view ? this.pictureOf(await this.#saidIn(live, runId)) : undefined;
  }

  pictureOf(messageIds: readonly string[]): RuntimeProjectionImage | undefined {
    const picture = this.#live?.view?.wentWith(messageIds);
    return picture && pictureForModel(picture);
  }

  async pictureShownTo(runId: string): Promise<RuntimeProjectionImage | undefined> {
    const picture = (await this.#showing(runId))?.view.look();
    return picture && pictureForModel(picture);
  }

  async pictureToKeep(runId: string): Promise<CallPicture | undefined> {
    return (await this.#showing(runId))?.view.lastLooked();
  }

  async stopLooking(runId: string): Promise<boolean> {
    const showing = await this.#showing(runId);
    if (!showing) return false;
    const shown = showing.view.turnOff();
    showing.live.stopLooking();
    return shown;
  }

  async #saidIn({ callId }: LiveCall, runId: string): Promise<readonly string[]> {
    return (await this.#heardInCalls(runId)).flatMap((heard) =>
      heard.callId === callId ? [heard.messageId] : [],
    );
  }

  async #showing(runId: string) {
    const live = this.#live;
    if (!live?.view || (await this.#saidIn(live, runId)).length === 0) return null;
    return { live, view: live.view };
  }

  hangUp(runId: string): void {
    if (this.#leftAfter === runId) this.#leftAfter = null;
    else this.#live?.hangUp(runId);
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
