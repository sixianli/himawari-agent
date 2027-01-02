import {
  type ClockPort,
  type DeviceActionService,
  type JsonObject,
  PHONE_ERRAND_ACTION,
  type PhoneErrandNumbers,
  PhoneErrandUnreadable,
  PictureGlanceFailure,
  type ProductConfiguration,
  phoneErrandAsked,
  phoneErrandWords,
  type RunExecutionSourcePort,
  readPhoneErrandDecision,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import type { DevicePhoneErrands } from "@himawari-agent/platform-node";
import { PHONE_ERRAND_EYE } from "@himawari-agent/prompt-catalog";
import {
  boundPictureModel,
  type ModelResponse,
  type PiModelBindingPort,
  PiPictureGlance,
  type PiPictureGlanceOptions,
} from "@himawari-agent/runtime-pi";
import { isConflict } from "./context-external-content.js";
import { parameterFingerprint } from "./parameter-fingerprint.js";

export const PHONE_ERRAND_NUMBERS_KEY = "phone-errands:numbers";
export const PHONE_ERRANDS_COUNTED = 100;
export const PHONE_ERRAND_OUTPUT_TOKENS = 4_000;
export const PHONE_ERRAND_LOOK_MS = 45_000;
const TRIES = 2;
const WRITES = 3;

export interface PhoneErrandGlance {
  readonly lead: string;
  readonly picture: Uint8Array;
  readonly tail: string;
}

export type PhoneErrandEye = (
  modelRefs: readonly string[],
  glance: PhoneErrandGlance,
  signal: AbortSignal,
) => Promise<string | null>;

export interface PhoneErrandEyeOptions
  extends Pick<PiPictureGlanceOptions, "egress" | "egressContext" | "fetch" | "onUsage"> {
  readonly models: PiModelBindingPort;
  readonly onResponse?: (response: ModelResponse) => void;
}

export function phoneErrandEye({
  models,
  onResponse,
  ...reported
}: PhoneErrandEyeOptions): PhoneErrandEye {
  return async (modelRefs, { lead, picture, tail }, signal) => {
    for (const modelRef of modelRefs) {
      const binding = await models.resolve(modelRef).catch(() => undefined);
      if (!binding?.model.input.includes("image")) continue;
      const { text } = await new PiPictureGlance({
        ...reported,
        ...(onResponse ? { onResponse: (response) => onResponse({ ...response, modelRef }) } : {}),
        model: boundPictureModel(binding),
        prompt: PHONE_ERRAND_EYE.text,
        maxOutputTokens: PHONE_ERRAND_OUTPUT_TOKENS,
        timeoutMs: PHONE_ERRAND_LOOK_MS,
      }).look({ lead, tail, pictures: [{ mimeType: "image/jpeg", bytes: picture }] }, signal);
      return text;
    }
    return null;
  };
}

export interface ProductionPhoneErrandsOptions {
  readonly actions: Pick<DeviceActionService, "underWay">;
  readonly eye: PhoneErrandEye;
  readonly runs: RunExecutionSourcePort;
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId" | "modelDescriptors">;
  readonly usable: (modelRef: string) => boolean;
  readonly state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
  readonly clock: ClockPort;
  readonly said?: (runId: string, toolCallId: string, words: string) => void;
  readonly onFailure: (error: unknown) => void;
}

export class ProductionPhoneErrands implements DevicePhoneErrands {
  readonly #options: ProductionPhoneErrandsOptions;
  readonly #thinking = new Map<string, number>();

  constructor(options: ProductionPhoneErrandsOptions) {
    this.#options = options;
  }

  async #task(deviceId: string, actionId: string) {
    const underWay = await this.#options.actions.underWay(deviceId, actionId);
    return underWay?.record.action === PHONE_ERRAND_ACTION ? underWay : undefined;
  }

  async #models(runId: string): Promise<readonly string[]> {
    const { runs, configuration, usable } = this.#options;
    const run = await runs.read(runId as Parameters<RunExecutionSourcePort["read"]>[0]);
    const chosen = run?.modelSelection?.modelRef;
    const known = configuration.modelDescriptors.filter(({ role }) => role !== "embedding");
    const first = known.filter(({ ref }) => ref === chosen);
    const primary = known.filter(({ role }) => role === "primary");
    return [...new Set([...first, ...primary, ...known].map(({ ref }) => ref))].filter(usable);
  }

  async step({
    deviceId,
    actionId,
    picture,
    view,
    signal,
  }: Parameters<DevicePhoneErrands["step"]>[0]): ReturnType<DevicePhoneErrands["step"]> {
    const task = await this.#task(deviceId, actionId);
    if (!task) return { kind: "not_under_way" };
    const lead = phoneErrandAsked(
      { app: String(task.arguments["app"]), goal: String(task.arguments["goal"]) },
      view.done,
    );
    const modelRefs = await this.#models(task.record.runId);
    let problem: string | null = null;
    for (let tried = 0; tried < TRIES; tried += 1) {
      try {
        const answer = await this.#timed(actionId, () =>
          this.#options.eye(
            modelRefs,
            { lead, picture, tail: phoneErrandWords(view, problem) },
            signal,
          ),
        );
        if (answer === null) return { kind: "cannot_see" };
        const decision = readPhoneErrandDecision(answer, view);
        if (decision.kind === "steps")
          this.#options.said?.(task.record.runId, task.record.toolCallId, decision.note);
        return { kind: "decided", decision };
      } catch (error) {
        if (error instanceof PhoneErrandUnreadable) problem = error.problem;
        else if (!(error instanceof PictureGlanceFailure)) throw error;
        else if (signal.aborted) break;
        this.#options.onFailure(error);
      }
    }
    return { kind: "no_answer" };
  }

  async #timed<T>(actionId: string, work: () => Promise<T>): Promise<T> {
    const began = performance.now();
    try {
      return await work();
    } finally {
      const sofar = this.#thinking.get(actionId) ?? 0;
      this.#thinking.delete(actionId);
      this.#thinking.set(actionId, sofar + performance.now() - began);
      for (const oldest of [...this.#thinking.keys()].slice(0, -PHONE_ERRANDS_COUNTED))
        this.#thinking.delete(oldest);
    }
  }

  async numbers({
    deviceId,
    actionId,
    numbers,
  }: Parameters<DevicePhoneErrands["numbers"]>[0]): Promise<boolean> {
    if (!(await this.#task(deviceId, actionId))) return false;
    for (let write = 1; ; write += 1)
      try {
        await this.#keep(actionId, numbers);
        this.#thinking.delete(actionId);
        return true;
      } catch (error) {
        if (!isConflict(error) || write >= WRITES) throw error;
      }
  }

  async #keep(actionId: string, numbers: PhoneErrandNumbers): Promise<void> {
    const { state, clock, configuration } = this.#options;
    const { ownerId, agentId } = configuration;
    const key = PHONE_ERRAND_NUMBERS_KEY;
    const record = await state.readScopedState(ownerId, agentId, key);
    const kept = Array.isArray(record?.value["errands"])
      ? (record.value["errands"] as JsonObject[])
      : [];
    if (kept.some((errand) => errand["actionId"] === actionId)) return;
    const { refusals, start, times, sharing, ...rest } = numbers;
    const thinking = this.#thinking.get(actionId);
    const errand: JsonObject = {
      actionId,
      at: clock.now(),
      ...rest,
      refusals: { ...refusals },
      ...(start === undefined ? {} : { start: { ...start } }),
      ...(times === undefined ? {} : { times: { ...times } }),
      ...(sharing === undefined ? {} : { sharing: { ...sharing } }),
      ...(thinking === undefined ? {} : { modelMs: Math.round(thinking) }),
    };
    const value: JsonObject = { errands: [...kept, errand].slice(-PHONE_ERRANDS_COUNTED) };
    const commandFingerprint = parameterFingerprint(value);
    type Command = Parameters<typeof state.commitStateAndEvents>[0]["command"];
    await state.commitStateAndEvents({
      command: {
        ownerId,
        agentId,
        commandType: "phone_errand.numbers.keep",
        idempotencyKey: `${key}:${actionId}` as Command["idempotencyKey"],
        commandFingerprint,
      },
      state: { key, expectedRevision: record?.revision ?? null, value },
      events: [],
      resultRef: key,
      committedAt: clock.now(),
    });
  }
}
