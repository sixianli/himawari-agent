import { createHash } from "node:crypto";
import {
  APP_TOOL_QUESTION_TEXT,
  APP_TOOL_READINGS,
  type AppToolEffect,
  AppToolJudgment,
  type AppToolReading,
  type AuthorityFence,
  type ClockPort,
  type IdempotentAgentCommand,
  type JsonObject,
  type JudgmentPort,
  type ProductConfiguration,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import type { AppTool } from "@himawari-agent/platform-node";
import { isConflict } from "./context-external-content.js";

export const APP_TOOL_READING_PREFIX = "app-tool-reading:";
export const APP_TOOL_AGREED_PREFIX = "app-tool-agreed:";
export const APP_TOOLS_LISTED_PREFIX = "app-tools-listed:";
const READINGS_AT_ONCE = 4;
const WRITE_ATTEMPTS = 3;

export interface AppToolOf {
  readonly app: string;
  readonly title: string;
  readonly tool: AppTool;
}

export interface AppCallConsequence {
  readonly effect: AppToolEffect;
  readonly asks: boolean;
  readonly rememberAgreement: boolean;
}

export interface AppToolNotes {
  read(key: string): Promise<JsonObject | undefined>;
  write(key: string, value: JsonObject): Promise<void>;
}

export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function appDefinitionDigest({ app, tool }: AppToolOf): string {
  return digest([app, tool.name, tool.description, tool.inputSchema, labelsOf(tool)]).slice(0, 48);
}

function labelsOf(tool: AppTool) {
  return tool.labels ?? { readOnly: tool.readOnly ? true : null, destructive: null };
}

function labelledAs(tool: AppTool): "look" | "change" | "nothing" {
  const { readOnly, destructive } = labelsOf(tool);
  if (destructive === true || readOnly === false) return "change";
  return readOnly === true ? "look" : "nothing";
}

const settled = (effect: AppToolEffect): AppCallConsequence => ({
  effect,
  asks: effect !== "look",
  rememberAgreement: false,
});

export class AppToolEffects {
  readonly #judge: Pick<AppToolJudgment, "read" | "readCall"> | undefined;
  readonly #minConfidence: number;
  readonly #notes: AppToolNotes | undefined;
  readonly #reading = new Map<string, Promise<AppToolReading | undefined>>();
  readonly #calls = new Map<string, Promise<AppToolEffect>>();
  readonly #readAhead = new Map<string, string>();

  constructor(
    options: {
      readonly judge?: Pick<AppToolJudgment, "read" | "readCall">;
      readonly minConfidence?: number;
      readonly notes?: AppToolNotes;
    } = {},
  ) {
    this.#judge = options.judge;
    this.#minConfidence = options.minConfidence ?? 1;
    this.#notes = options.notes;
  }

  async of(subject: AppToolOf, values: JsonObject): Promise<AppCallConsequence> {
    const label = labelledAs(subject.tool);
    const reading = await this.#read(subject);
    if (reading === "own" || reading === "outside") return settled(reading);
    if (reading === "depends") return settled(await this.#readCall(subject, values));
    if (label === "look") return settled("look");
    if (reading === undefined) return settled("outside");
    if (label === "nothing" || (await this.#agreed(subject))) return settled("look");
    return { effect: "look", asks: true, rememberAgreement: true };
  }

  async asksBeforeUse(subject: AppToolOf): Promise<boolean> {
    const label = labelledAs(subject.tool);
    const reading = await this.#stored(subject);
    if (reading === undefined) return label !== "look";
    if (reading !== "look") return true;
    return label === "change" && !(await this.#agreed(subject));
  }

  async agree(subject: AppToolOf): Promise<void> {
    await this.#notes?.write(`${APP_TOOL_AGREED_PREFIX}${appDefinitionDigest(subject)}`, {
      app: subject.app,
      tool: subject.tool.name,
    });
  }

  async readAhead(
    app: { readonly name: string; readonly title: string },
    tools: readonly AppTool[],
  ): Promise<void> {
    const subjects = tools.map((tool) => ({ app: app.name, title: app.title, tool }));
    const listed = digest(subjects.map(appDefinitionDigest));
    if (this.#readAhead.get(app.name) === listed) return;
    this.#readAhead.set(app.name, listed);
    await this.#notes
      ?.write(`${APP_TOOLS_LISTED_PREFIX}${app.name}`, {
        app: app.name,
        labels: Object.fromEntries(tools.map((tool) => [tool.name, labelledAs(tool)])),
      })
      .catch(() => this.#readAhead.delete(app.name));
    if (!this.#judge || !this.#notes) return;
    const next = async () => {
      for (let subject = subjects.shift(); subject; subject = subjects.shift())
        await this.#read(subject).catch(() => undefined);
    };
    await Promise.all(Array.from({ length: READINGS_AT_ONCE }, next));
  }

  #readingKey(subject: AppToolOf): string {
    return `${APP_TOOL_READING_PREFIX}${digest([appDefinitionDigest(subject), APP_TOOL_QUESTION_TEXT]).slice(0, 48)}`;
  }

  async #stored(subject: AppToolOf): Promise<AppToolReading | undefined> {
    const reading = (await this.#notes?.read(this.#readingKey(subject)))?.["reading"];
    return APP_TOOL_READINGS.find((known) => known === reading);
  }

  async #agreed(subject: AppToolOf): Promise<boolean> {
    const key = `${APP_TOOL_AGREED_PREFIX}${appDefinitionDigest(subject)}`;
    return (await this.#notes?.read(key)) !== undefined;
  }

  async #read(subject: AppToolOf): Promise<AppToolReading | undefined> {
    const key = this.#readingKey(subject);
    const running = this.#reading.get(key);
    if (running) return running;
    const reading = this.#readNow(subject, key).finally(() => this.#reading.delete(key));
    this.#reading.set(key, reading);
    return reading;
  }

  async #readNow(subject: AppToolOf, key: string): Promise<AppToolReading | undefined> {
    const stored = await this.#stored(subject);
    if (stored || !this.#judge) return stored;
    const { app, title, tool } = subject;
    const answer = await this.#judge.read({ ...tool, app: title }).catch(() => undefined);
    if (!answer || answer.confidence < this.#minConfidence) return undefined;
    await this.#notes?.write(key, {
      app,
      tool: tool.name,
      reading: answer.choice,
      confidence: answer.confidence,
      label: labelledAs(tool),
    });
    return answer.choice;
  }

  async #readCall(subject: AppToolOf, values: JsonObject): Promise<AppToolEffect> {
    const key = digest([appDefinitionDigest(subject), values]);
    const running = this.#calls.get(key);
    if (running) return running;
    const reading = this.#readCallNow(subject, values);
    this.#calls.set(key, reading);
    if (this.#calls.size > CALLS_KEPT) {
      const [oldest] = this.#calls.keys();
      if (oldest !== undefined) this.#calls.delete(oldest);
    }
    return reading;
  }

  async #readCallNow({ title, tool }: AppToolOf, values: JsonObject): Promise<AppToolEffect> {
    const answer = await this.#judge
      ?.readCall({ ...tool, app: title }, values)
      .catch(() => undefined);
    return answer && answer.confidence >= this.#minConfidence ? answer.choice : "outside";
  }
}

const CALLS_KEPT = 200;

export function appToolNotes(options: {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
  readonly authority: () => AuthorityFence;
  readonly clock: ClockPort;
}): AppToolNotes {
  const { ownerId, agentId } = options.configuration;
  const record = (key: string) => options.state.readScopedState(ownerId, agentId, key);
  return {
    read: async (key) => (await record(key))?.value,
    write: async (key, value) => {
      for (let attempt = 1; ; attempt += 1) {
        const before = await record(key);
        if (before && digest(before.value) === digest(value)) return;
        const expectedRevision = before?.revision ?? null;
        try {
          await options.state.commitStateAndEvents({
            command: {
              ownerId,
              agentId,
              commandType: "app_tool.note",
              idempotencyKey:
                `${key}:${expectedRevision ?? 0}:${digest(value).slice(0, 16)}` as IdempotentAgentCommand["idempotencyKey"],
              commandFingerprint: digest([expectedRevision, value]),
              authority: options.authority(),
            },
            state: { key, expectedRevision, value },
            events: [],
            resultRef: key,
            committedAt: options.clock.now(),
          });
          return;
        } catch (error) {
          if (!isConflict(error) || attempt >= WRITE_ATTEMPTS) throw error;
        }
      }
    },
  };
}

export function configuredAppToolEffects(options: {
  readonly judge: JudgmentPort | undefined;
  readonly notes: AppToolNotes;
}): AppToolEffects {
  const { judge, notes } = options;
  const settings = judge?.settings("appTool");
  return new AppToolEffects({
    notes,
    ...(judge && settings
      ? { judge: new AppToolJudgment(judge), minConfidence: settings.minConfidence }
      : {}),
  });
}
