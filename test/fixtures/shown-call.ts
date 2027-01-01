import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { VoicePhoneMessage } from "@himawari-agent/application";
import type {
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
} from "@himawari-agent/application/runtime-port";
import { createThreadId } from "@himawari-agent/domain";
import { vi } from "vitest";
import {
  ProductionViewLook,
  type SavePhoto,
  VIEW_CLOSE_CAPABILITY_REF,
  VIEW_KEEP_CAPABILITY_REF,
  VIEW_LOOK_CAPABILITY_REF,
  viewCloseDescriptor,
  viewKeepDescriptor,
  viewLookDescriptor,
} from "../../apps/agent-service/src/production-view-look.ts";
import { answeredCall } from "./answered-call.ts";
import { agentId, ownerId, send, signedRequest } from "./device-api-harness.ts";
import { until } from "./voice-call-server.ts";

type Replies = Parameters<typeof answeredCall>[0];
type CallOptions = NonNullable<Parameters<typeof answeredCall>[1]>;

const TURN_MS = 90_000;
const NOTICED_MS = 10_000;
const STILL_MS = 1_500;
const SHOWS_EVERY_MS = 1_000;
const GREETING = "喂，听得到吗？";

export interface ReadByPhone {
  readonly width: number;
  readonly height: number;
  readonly lines: readonly {
    readonly text: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }[];
}

export async function callThatShows(
  replies: Replies,
  options: CallOptions & { readonly acceptsImages?: boolean; readonly savePhoto?: SavePhoto } = {},
) {
  let viewLook: ProductionViewLook | undefined;
  const marked: string[] = [];
  const mark = vi.fn(async (_runId: string, origin: string) => void marked.push(origin));
  const call = await answeredCall(replies, {
    sees: true,
    tools: [viewLookDescriptor(), viewCloseDescriptor(), viewKeepDescriptor()],
    externalContent: {
      mark,
      markRunSource: async () => undefined,
      read: async () => [],
    } as never,
    seesAgain: async (invocation: RuntimeToolInvocation) => {
      if (!viewLook) throw new Error("VIEW_LOOK_MISSING");
      if (invocation.capabilityRef === VIEW_CLOSE_CAPABILITY_REF)
        return { modelContent: JSON.stringify((await viewLook.close(invocation)).value) };
      if (invocation.capabilityRef === VIEW_KEEP_CAPABILITY_REF && options.savePhoto)
        return {
          modelContent: JSON.stringify((await viewLook.keep(invocation, options.savePhoto)).value),
        };
      if (invocation.capabilityRef !== VIEW_LOOK_CAPABILITY_REF)
        return { modelContent: (await options.returns?.(invocation)) ?? "晴" };
      const { value, passingImage } = await viewLook.look(invocation);
      return {
        modelContent: JSON.stringify(value),
        ...(passingImage ? { modelImages: [passingImage] } : {}),
      };
    },
    ...options,
  });
  viewLook = new ProductionViewLook({
    calls: call.liveCalls,
    acceptsImages: async () => options.acceptsImages ?? true,
  });
  const protect = vi.spyOn(call.h.protector, "protect");
  const written = () =>
    protect.mock.calls.map(([{ plaintext }]) => new TextDecoder().decode(plaintext)).join("\n");
  const shows = async (
    picture: Buffer,
    at: number,
    read?: ReadByPhone,
    of: "camera" | "screen" = "camera",
  ) => {
    if (read) {
      const { statusCode } = await send(
        call.h,
        signedRequest(call.h, call.client, {
          method: "POST",
          path: "/api/device/v1/voice/pictures/words",
          body: JSON.stringify({ ...read, shownIn: { call: call.callId, at } }),
        }),
      );
      if (statusCode !== 200) throw new Error(`WORDS_NOT_TAKEN ${statusCode}`);
    }
    const { statusCode } = await send(
      call.h,
      signedRequest(call.h, call.client, {
        method: "POST",
        path: "/api/device/v1/voice/pictures",
        query: `call=${call.callId}&at=${at}&width=1080&height=1920&scale=0.5${of === "screen" ? "&shows=screen" : ""}`,
        body: picture,
        contentType: "image/jpeg",
      }),
    );
    if (statusCode !== 204) throw new Error(`PICTURE_NOT_TAKEN ${statusCode}`);
  };
  const answers = (words: string) =>
    call.phone.hears("saying", ({ text }) => text.includes(words)).then(() => call.requests.at(-1));
  const sends = async (text: string) => {
    const thread = await call.h.repository
      .threadRepository()
      .read(ownerId, agentId, createThreadId(call.threadId));
    const { statusCode, body } = await send(
      call.h,
      signedRequest(call.h, call.client, {
        method: "POST",
        path: "/api/device/v1/messages",
        body: JSON.stringify({
          messageId: randomUUID(),
          threadId: call.threadId,
          expectedRevision: thread?.revision ?? 0,
          text,
          spoken: true,
        }),
      }),
    );
    if (statusCode >= 300) throw new Error(`MESSAGE_NOT_TAKEN ${statusCode} ${body}`);
  };
  return { call, viewLook, shows, sends, answers, written, marked };
}

export interface ShownQuestion {
  readonly asked: string;
  readonly picture: Buffer;
  readonly read?: ReadByPhone | undefined;
  readonly tools: readonly RuntimeToolDescriptor[];
  readonly elsewhere: (tool: string, given: RuntimeToolInvocation["arguments"]) => string;
}

export interface ShownAnswer {
  readonly said: string;
  readonly did: readonly string[];
  readonly looks: number;
  readonly askedAt: number;
  readonly firstSaidMs: number | null;
  readonly failures: readonly string[];
}

export async function answerWhileShown(
  { asked, picture, read, tools, elsewhere }: ShownQuestion,
  { replies = [], ...options }: CallOptions & { readonly replies?: Replies },
): Promise<ShownAnswer> {
  const names = new Map(tools.map(({ capabilityRef, name }) => [capabilityRef, name]));
  const did: string[] = [];
  let asking = false;
  const { call, shows } = await callThatShows(replies, {
    ...options,
    reviewsEndings: () => asking,
    tools: [viewLookDescriptor(), viewCloseDescriptor(), viewKeepDescriptor(), ...tools],
    returns: ({ capabilityRef, arguments: given }) => {
      const tool = names.get(capabilityRef) ?? capabilityRef;
      did.push(`${tool} ${JSON.stringify(given)}`);
      return elsewhere(tool, given);
    },
  });
  const { phone } = call;
  let heardAt = performance.now();
  phone.socket.on("message", (data) => {
    heardAt = performance.now();
    const message = JSON.parse(data.toString()) as VoicePhoneMessage;
    if (message.type === "said") phone.tell({ type: "played", reply: message.reply, playedMs: 1 });
  });
  const says = async (words: string) => {
    const before = phone.states().length;
    phone.says(words);
    await until(`“${words}” to be noticed`, () => phone.states().length > before, NOTICED_MS);
    await until(
      `“${words}” to be answered`,
      () => phone.states().at(-1) === "listening" && performance.now() - heardAt > STILL_MS,
      TURN_MS,
    );
  };
  await says(GREETING);
  asking = true;
  const greeted = phone.told.length;
  const didBefore = did.length;
  const ranBefore = call.ran.length;
  let takenAt = 1_000;
  await shows(picture, takenAt, read);
  const showing = setInterval(() => {
    takenAt += SHOWS_EVERY_MS;
    void shows(picture, takenAt, read).catch(() => undefined);
  }, SHOWS_EVERY_MS);
  try {
    const saidAt = performance.now();
    const askedAt = Date.now();
    let firstSaidMs: number | null = null;
    phone.socket.on("message", (data) => {
      const { type } = JSON.parse(data.toString()) as VoicePhoneMessage;
      if (type === "saying") firstSaidMs ??= Math.round(performance.now() - saidAt);
    });
    await says(asked);
    return {
      said: phone.told
        .slice(greeted)
        .flatMap((message) => (message.type === "saying" ? [message.text] : []))
        .join("")
        .trim(),
      did: did.slice(didBefore),
      looks: call.ran.length - ranBefore - (did.length - didBefore),
      askedAt,
      firstSaidMs,
      failures: call.failures(),
    };
  } finally {
    clearInterval(showing);
    await call.hangUp();
  }
}
