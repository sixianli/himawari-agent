import type {
  CallPicture,
  CallSight,
  CallView,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import type {
  RunInCallPort,
  RuntimeProjectionImage,
} from "@himawari-agent/application/runtime-port";

const FIRST_PICTURE_WAIT_MS = 2_500;

export interface LiveCall {
  readonly callId: string;
  readonly threadId: string;
  readonly view: Pick<
    CallView,
    "arrived" | "look" | "lastLooked" | "state" | "turnOff" | "wentWith"
  > | null;
  stopLooking(): void;
  hangUp(runId: string): void;
  tryingAgain(runId: string): void;
  urges(runId: string, jobRunId: string): void;
  takeBack(runId: string): boolean;
}

type Threads = Pick<
  ThreadRepositoryPort,
  "readCallSpeech" | "readCommittedMessagesByIds" | "readRunOwnerMessages"
>;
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

export async function ownerWordsIn(
  threads: Threads,
  scope: Scope,
  threadId: string,
  runId: string,
): Promise<readonly string[]> {
  const words = await threads.readRunOwnerMessages({ ...scope, runId: runId as never });
  if (words.length === 0) return [];
  const here = await threads.readCommittedMessagesByIds({
    ...scope,
    threadId: threadId as never,
    messageIds: words.map(({ messageId }) => messageId),
  });
  return here.map(({ id }) => id);
}

export interface OwnerWords {
  heardInCalls(runId: string): Promise<readonly HeardInCall[]>;
  ownerWordsIn(threadId: string, runId: string): Promise<readonly string[]>;
}

export class LiveCalls implements RunInCallPort {
  readonly #words: OwnerWords;
  #live: LiveCall | null = null;
  #leftAfter: string | null = null;
  #sentAway: { readonly runId: string; readonly verdict: Promise<boolean> } | null = null;

  constructor(words: OwnerWords) {
    this.#words = words;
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

  async pictureSaidWith(
    runId: string,
    justSaid?: readonly string[],
  ): Promise<RuntimeProjectionImage | undefined> {
    const showing = await this.#showing(runId);
    if (!showing) return undefined;
    await showing.view.arrived(FIRST_PICTURE_WAIT_MS);
    const picture = showing.view.wentWith(justSaid ?? showing.words);
    return picture && pictureForModel(picture);
  }

  async pictureShownTo(
    runId: string,
  ): Promise<{ readonly sight: CallSight; readonly picture?: RuntimeProjectionImage }> {
    const showing = await this.#showing(runId);
    if (!showing) return { sight: "off" };
    await showing.view.arrived(FIRST_PICTURE_WAIT_MS);
    const picture = showing.view.look();
    return {
      sight: showing.view.state(),
      ...(picture ? { picture: pictureForModel(picture) } : {}),
    };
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
    return (await this.#words.heardInCalls(runId)).flatMap((heard) =>
      heard.callId === callId ? [heard.messageId] : [],
    );
  }

  async #showing(runId: string) {
    const live = this.#live;
    if (!live?.view) return null;
    const words = await this.#words.ownerWordsIn(live.threadId, runId);
    return words.length === 0 ? null : { live, view: live.view, words };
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
