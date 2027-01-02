import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import type {
  ExecutionLiveFeed,
  ProductConfiguration,
  VoiceCallReport,
} from "@himawari-agent/application";
import { LocalSpeech } from "@himawari-agent/platform-node";
import { TOOL_RESULT_VIEW_NOT_SHOWN } from "@himawari-agent/prompt-catalog";
import { heardInCalls, LiveCalls, ownerWordsIn } from "../../apps/agent-service/src/live-calls.ts";
import { ProductionViewLook } from "../../apps/agent-service/src/production-view-look.ts";
import { createProductionVoice } from "../../apps/agent-service/src/production-voice.ts";
import {
  agentId,
  authority,
  type Harness,
  type harness,
  ownerId,
} from "../fixtures/device-api-harness.ts";
import { LONG_TALK, NOTHING_SHOWN, STILL_ON_ITS_WAY, sawInPicture } from "./answers.ts";

type VoiceParts = Parameters<NonNullable<NonNullable<Parameters<typeof harness>[0]>["voice"]>>[0];

interface StagedSources {
  readonly pictures: Readonly<
    Record<string, { readonly says: string; readonly colour: readonly number[] }>
  >;
  readonly questions: Readonly<Record<string, string>>;
}

interface PhotonImage {
  get_width(): number;
  get_height(): number;
  get_raw_pixels(): Uint8Array;
  free(): void;
}

const FIXTURES = new URL("../fixtures/live-view-call/", import.meta.url);
const STANDBY_FIXTURES = new URL("../fixtures/standby-call/", import.meta.url);
const VIEW = { keepSeconds: 5, keepPictures: 4 };
const WAV_HEADER_BYTES = 44;
const CHANNELS = 4;

const requireFromPi = createRequire(
  new URL("../../node_modules/@earendil-works/pi-coding-agent/package.json", import.meta.url),
);

const sources = JSON.parse(
  await readFile(new URL("sources.json", FIXTURES), "utf8"),
) as StagedSources;

const standbyLines = JSON.parse(
  await readFile(new URL("sources.json", STANDBY_FIXTURES), "utf8"),
) as Readonly<Record<string, string>>;

const fixture = (name: string) => new URL(name, FIXTURES);

const spoken = async (line: string) =>
  (
    await readFile(new URL(`${line}.wav`, line in standbyLines ? STANDBY_FIXTURES : FIXTURES))
  ).subarray(WAV_HEADER_BYTES);

export function averageColour(jpeg: Uint8Array): readonly number[] {
  const photon = requireFromPi("@silvia-odwyer/photon-node") as {
    PhotonImage: { new_from_byteslice(bytes: Uint8Array): PhotonImage };
  };
  const picture = photon.PhotonImage.new_from_byteslice(jpeg);
  try {
    const pixels = picture.get_raw_pixels();
    const sums = [0, 0, 0];
    for (let at = 0; at < pixels.length; at += CHANNELS)
      for (const channel of [0, 1, 2])
        sums[channel] = (sums[channel] ?? 0) + (pixels[at + channel] ?? 0);
    return sums.map((sum) => Math.round(sum / (pixels.length / CHANNELS)));
  } finally {
    picture.free();
  }
}

export function whatIsShown(jpeg: Uint8Array): string {
  const colour = averageColour(jpeg);
  const far = (from: readonly number[]) =>
    Math.hypot(...from.map((channel, at) => channel - (colour[at] ?? 0)));
  const [nearest] = Object.values(sources.pictures).toSorted(
    (one, other) => far(one.colour) - far(other.colour),
  );
  if (!nearest) throw new Error("IOS_E2E_NO_STAGED_PICTURES");
  return nearest.says;
}

function pictureAfterTheQuestion(context: unknown): Buffer | null {
  const { messages = [] } = context as {
    messages?: readonly { readonly role?: string; readonly content?: unknown }[];
  };
  const asked = messages.findLastIndex(({ role }) => role === "user");
  const picture = messages
    .slice(asked)
    .flatMap(({ content }) => (Array.isArray(content) ? content : []))
    .findLast((part): part is { type: "image"; data: string } => part?.type === "image");
  return picture ? Buffer.from(picture.data, "base64") : null;
}

export const needsToLook = (context: unknown): boolean => pictureAfterTheQuestion(context) === null;

let nextAnswerIsLong = false;

export function answerFromPicture(context: unknown, looked: string): string {
  const long = nextAnswerIsLong ? LONG_TALK : "";
  return `${whatTheCallShows(context, looked)}${long}`;
}

function whatTheCallShows(context: unknown, looked: string): string {
  const picture = pictureAfterTheQuestion(context);
  if (picture) return sawInPicture(whatIsShown(picture));
  return looked.includes(TOOL_RESULT_VIEW_NOT_SHOWN.text) ? NOTHING_SHOWN : STILL_ON_ITS_WAY;
}

const EAR_LOADS_WITHIN_MS = 240_000;

export class StagedCalls {
  readonly folder: string;
  readonly calls: LiveCalls;
  readonly viewLook: ProductionViewLook;
  readonly #speech = new LocalSpeech({
    stateRoot:
      process.env["HIMAWARI_E2E_SPEECH_STATE"] ?? path.join(homedir(), ".cache/himawari-e2e"),
  });
  readonly #note: (line: string) => void;
  readonly #reports: VoiceCallReport[] = [];
  readonly #sights: unknown[] = [];
  readonly #conditions: unknown[] = [];
  #harness: Harness | undefined;
  #close: () => Promise<void> = async () => undefined;

  constructor(root: string, note: (line: string) => void) {
    this.folder = path.join(root, "staged-senses");
    this.#note = note;
    const scope = { ownerId, agentId };
    const threads = () => this.#harness?.repository.threadRepository();
    this.calls = new LiveCalls({
      heardInCalls: async (runId) => {
        const found = threads();
        return found ? heardInCalls(found, scope, runId) : [];
      },
      ownerWordsIn: async (threadId, runId) => {
        const found = threads();
        return found ? ownerWordsIn(found, scope, threadId, runId) : [];
      },
    });
    this.viewLook = new ProductionViewLook({
      calls: this.calls,
      acceptsImages: async () => true,
    });
  }

  attach(h: Harness) {
    this.#harness = h;
  }

  voice(parts: VoiceParts, origin: string, live: ExecutionLiveFeed, wake: () => void) {
    const voice = createProductionVoice({
      configuration: {
        ownerId,
        agentId,
        publicOrigin: origin,
        voiceCall: { quietSeconds: 180, view: VIEW },
      } as unknown as ProductConfiguration,
      calls: this.calls,
      judge: undefined,
      store: parts.repository.voiceCalls(),
      threads: parts.repository.threadRepository(),
      runs: parts.repository.runLifecycle(ownerId, agentId, authority),
      commands: parts.commands,
      approvals: parts.repository.authorizationStore(),
      gateway: parts.threadGateway,
      live,
      authority: () => authority,
      modelTakesPictures: async () => true,
      modelSelection: async () => null,
      payloads: parts.repository.payloadStore(ownerId, agentId),
      protector: parts.protector,
      clock: parts.clock,
      wake,
      stillAllowed: parts.stillAllowed,
      ear: { open: () => this.#speech.listen() },
      onReport: (_callId, report) => {
        this.#reports.push(report);
        this.#note(`CALL_REPORT ${JSON.stringify(report)}`);
      },
      onPhoneCondition: (_callId, condition) => {
        this.#conditions.push(condition);
        this.#note(`CALL_CONDITION ${JSON.stringify(condition)}`);
      },
      onSight: (_callId, tally) => {
        this.#sights.push(tally);
        this.#note(`CALL_SIGHT ${JSON.stringify(tally)}`);
      },
      onFailure: (stage, _callId, error) => this.#note(`CALL_FAILED ${stage} ${String(error)}`),
    });
    this.#close = async () => voice?.calls.close();
    return voice;
  }

  async prepare(): Promise<{ readonly folder: string; readonly heard: string }> {
    await rm(this.folder, { recursive: true, force: true });
    await mkdir(this.folder, { recursive: true });
    const [question = ""] = Object.keys(sources.questions);
    const sound = await spoken(question);
    const until = Date.now() + EAR_LOADS_WITHIN_MS;
    while (true) {
      const ear = this.#speech.listen();
      const began = Date.now();
      try {
        const heard = await ear.writeDown(sound);
        this.#note(`EAR_READY ms=${Date.now() - began} heard=${heard}`);
        return { folder: this.folder, heard };
      } catch (error) {
        this.#note(`EAR_LOADING ms=${Date.now() - began} ${String(error)}`);
        if (Date.now() > until) throw error;
      } finally {
        ear.close();
      }
    }
  }

  async show(where: string, picture: string): Promise<{ readonly says: string }> {
    const shown = sources.pictures[picture];
    if (!shown || (where !== "camera" && where !== "screen"))
      throw new Error("IOS_E2E_UNKNOWN_STAGED_PICTURE");
    const next = path.join(this.folder, `${where}.next`);
    const now = path.join(this.folder, where);
    await cp(fixture(picture), next, { recursive: true });
    await rm(now, { recursive: true, force: true });
    await rename(next, now);
    return { says: sawInPicture(shown.says) };
  }

  async say(question: string, getsLongAnswer: boolean): Promise<void> {
    if (!(question in sources.questions) && !(question in standbyLines))
      throw new Error("IOS_E2E_UNKNOWN_STAGED_QUESTION");
    nextAnswerIsLong = getsLongAnswer;
    const next = path.join(this.folder, "said.next");
    await writeFile(next, await spoken(question));
    await rename(next, path.join(this.folder, "said.pcm"));
  }

  async wear(headset: boolean): Promise<void> {
    const worn = path.join(this.folder, "headset");
    await (headset ? writeFile(worn, "") : rm(worn, { force: true }));
  }

  told() {
    return {
      reports: this.#reports,
      sights: this.#sights,
      conditions: this.#conditions,
      standby: (this.#harness?.warnings ?? []).filter(({ event }) => event === "device.standby"),
    };
  }

  close(): Promise<void> {
    return this.#close();
  }
}
