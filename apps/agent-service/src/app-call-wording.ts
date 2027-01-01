import { setTimeout as sleep } from "node:timers/promises";
import {
  ACTION_HOLD_DEFAULT_SECONDS,
  type AppToolEffect,
  cardLocaleOf,
  type JsonObject,
  type OwnerPreferenceLocale,
} from "@himawari-agent/application";
import type { AppTool } from "@himawari-agent/platform-node";
import { APP_TOOL_WORDS } from "@himawari-agent/prompt-catalog";
import { AppThingNames } from "./app-thing-names.js";
import {
  type AppToolNotes,
  type AppToolOf,
  appDefinitionDigest,
  digest,
} from "./app-tool-effects.js";
import {
  type AppCardText,
  type AppToolWords,
  appCallCard,
  appToolWordsPrompt,
  parseAppToolWords,
} from "./app-tool-words.js";

export const APP_TOOL_WORDS_PREFIX = "app-tool-words:";
const LISTINGS_TRIED = 3;
const WRITTEN_AT_ONCE = 2;
const WAIT_FOR_WORDS_MS = 8_000;

export interface AppCallWordingOptions {
  readonly write?: (prompt: string, key: string) => Promise<string>;
  readonly notes: AppToolNotes;
  readonly names: AppThingNames;
  readonly readLocale: () => Promise<OwnerPreferenceLocale | null>;
  readonly holdSeconds: () => Promise<number>;
  readonly onFailure?: (error: unknown) => void;
  readonly waitMs?: number;
}

export class AppCallWording {
  readonly #options: AppCallWordingOptions;
  readonly #writing = new Map<string, Promise<AppToolWords | undefined>>();
  readonly #written = new Map<string, { readonly listed: string; readonly tries: number }>();

  constructor(options: AppCallWordingOptions) {
    this.#options = options;
  }

  async card(subject: AppToolOf, values: JsonObject, effect: AppToolEffect): Promise<AppCardText> {
    const { names, readLocale, holdSeconds, waitMs } = this.#options;
    const [words, nameOf, locale, seconds] = await Promise.all([
      Promise.race([
        this.#words(subject),
        sleep(waitMs ?? WAIT_FOR_WORDS_MS, undefined, { ref: false }),
      ]),
      names.lookup(subject.app),
      readLocale().catch(() => null),
      holdSeconds(),
    ]);
    return appCallCard(
      {
        app: subject.title,
        effect,
        arguments: values,
        words,
        locale: cardLocaleOf(locale),
        nameOf,
      },
      seconds,
    );
  }

  async readAhead(
    app: { readonly name: string; readonly title: string },
    tools: readonly AppTool[],
  ): Promise<void> {
    if (!this.#options.write) return;
    const subjects = tools.map((tool) => ({ app: app.name, title: app.title, tool }));
    const listed = digest(subjects.map(appDefinitionDigest));
    const before = this.#written.get(app.name);
    const tries = before?.listed === listed ? before.tries : 0;
    if (tries >= LISTINGS_TRIED) return;
    this.#written.set(app.name, { listed, tries: LISTINGS_TRIED });
    let missing = false;
    const next = async () => {
      for (let subject = subjects.shift(); subject; subject = subjects.shift())
        missing = (await this.#words(subject)) === undefined || missing;
    };
    await Promise.all(Array.from({ length: WRITTEN_AT_ONCE }, next));
    if (missing) this.#written.set(app.name, { listed, tries: tries + 1 });
  }

  learn(app: string, returned: unknown): Promise<void> {
    return this.#options.names.learn(app, returned).catch((error) => this.#fail(error));
  }

  #fail(error: unknown): undefined {
    this.#options.onFailure?.(error);
    return undefined;
  }

  #words(subject: AppToolOf): Promise<AppToolWords | undefined> {
    const key = `${APP_TOOL_WORDS_PREFIX}${digest([appDefinitionDigest(subject), APP_TOOL_WORDS.text]).slice(0, 48)}`;
    const running = this.#writing.get(key);
    if (running) return running;
    const words = this.#wordsNow(subject, key)
      .catch((error) => this.#fail(error))
      .finally(() => this.#writing.delete(key));
    this.#writing.set(key, words);
    return words;
  }

  async #wordsNow(subject: AppToolOf, key: string): Promise<AppToolWords | undefined> {
    const { notes, write } = this.#options;
    const stored = await notes.read(key);
    if (stored) return stored["words"] as unknown as AppToolWords;
    if (!write) return undefined;
    const words = parseAppToolWords(
      await write(appToolWordsPrompt(subject.title, subject.tool), key),
    );
    await notes.write(key, {
      app: subject.app,
      tool: subject.tool.name,
      words: words as unknown as JsonObject,
    });
    return words;
  }
}

export const plainAppCallWording = (): AppCallWording =>
  new AppCallWording({
    notes: { read: async () => undefined, write: async () => undefined },
    names: new AppThingNames(),
    readLocale: async () => null,
    holdSeconds: async () => ACTION_HOLD_DEFAULT_SECONDS,
  });
