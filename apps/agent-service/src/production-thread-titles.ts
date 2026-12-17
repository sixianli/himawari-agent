import {
  type ClockPort,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type RuntimeRequest,
  type SubthreadStorePort,
  ThreadCommandService,
  type ThreadRepositoryPort,
  type ThreadUpdateInput,
} from "@himawari-agent/application";
import {
  type RecordedClassification,
  sameClassification,
  storedClassification,
} from "@himawari-agent/application/runtime-port";
import { THREAD_TITLE, TRUSTED_PROMPT_TEXTS } from "@himawari-agent/prompt-catalog";
import {
  type EgressPlaceholderKind,
  placeholderTable,
  restorePlaceholders,
} from "@himawari-agent/sensitive-capture";

export function threadTitlePrompt(text: string): string {
  return `${THREAD_TITLE.text}\n${JSON.stringify({ userMessage: text.slice(0, 4096) })}`;
}

export function parseThreadTitle(generated: string): string {
  const title = generated
    .trim()
    .replace(/^["“「]|["”」]$/gu, "")
    .trim();
  if (!title || title.length > 120 || /[\r\n]/u.test(title))
    throw new Error("THREAD_TITLE_RESPONSE_INVALID");
  return title;
}

export class ProductionThreadTitles {
  readonly #pending = new Map<string, { work: Promise<void>; admitted: Promise<void> }>();
  #stopping = false;
  private readonly options: {
    threads: ThreadRepositoryPort;
    payloads: PayloadStorePort;
    protector: PayloadProtectorPort;
    clock: ClockPort;
    authority: () => ThreadUpdateInput["authority"];
    assertActive: () => Promise<void>;
    externalTag: () => Promise<(kind: EgressPlaceholderKind, value: string) => string>;
    generate: (request: RuntimeRequest, prompt: string, onAdmitted: () => void) => Promise<string>;
    onFailure: (error: unknown) => void;
    rounds?: Pick<SubthreadStorePort, "untitledRounds" | "recordRoundTitle">;
  };
  constructor(options: ProductionThreadTitles["options"]) {
    this.options = options;
  }

  start(request: RuntimeRequest): Promise<void> {
    if (!request.threadId || this.#stopping) return Promise.resolve();
    const id = request.threadId;
    const pending = this.#pending.get(id);
    if (pending) return pending.admitted;
    let onAdmitted = () => {};
    const admitted = new Promise<void>((resolve) => {
      onAdmitted = resolve;
    });
    const work = this.#generate(request, onAdmitted)
      .catch(this.options.onFailure)
      .finally(() => {
        onAdmitted();
        this.#pending.delete(id);
      });
    this.#pending.set(id, { work, admitted });
    return admitted;
  }
  async stop(): Promise<void> {
    this.#stopping = true;
    await Promise.allSettled([...this.#pending.values()].map(({ work }) => work));
  }
  async #summarize(
    request: RuntimeRequest,
    dataClassification: RecordedClassification,
    text: string,
    onAdmitted: () => void,
  ): Promise<string> {
    const prompt = threadTitlePrompt(text);
    const generated = await this.options.generate(
      { ...request, dataClassification: storedClassification(dataClassification) },
      prompt,
      onAdmitted,
    );
    const tag = await this.options.externalTag();
    const restored = restorePlaceholders(
      generated,
      placeholderTable(prompt, tag, { trusted: TRUSTED_PROMPT_TEXTS, jsonEmbedded: true }),
    );
    return parseThreadTitle(restored);
  }

  async #titleRounds(
    request: RuntimeRequest,
    threadId: string,
    onAdmitted: () => void,
  ): Promise<void> {
    const rounds = this.options.rounds;
    if (!rounds) return;
    const { ownerId, agentId } = request;
    const skipped = new Set<string>();
    while (!this.#stopping) {
      const batch = (
        await rounds.untitledRounds({
          ownerId,
          agentId,
          threadId,
          limit: ROUND_TITLE_BATCH + skipped.size,
        })
      ).filter((round) => !skipped.has(round.runId));
      if (batch.length === 0) return;
      for (const round of batch) {
        if (this.#stopping) return;
        const own = round.runId === request.runId;
        const source = await this.options.payloads.get(round.contentRef);
        const text =
          source &&
          source.contentType === "text/plain" &&
          sameClassification(source.dataClassification, round.classification)
            ? new TextDecoder("utf-8", { fatal: true }).decode(
                await this.options.protector.unprotect({ ownerId, agentId, payload: source }),
              )
            : "";
        if (!text.trim()) {
          skipped.add(round.runId);
          continue;
        }
        await this.options.assertActive();
        let title: string;
        try {
          title = await this.#summarize(request, round.classification, text, onAdmitted);
        } catch (error) {
          this.options.onFailure(error);
          if (!own) return;
          title = openingWords(text);
        }
        await this.options.assertActive();
        const ref = `round-title:${round.runId}`;
        if (!(await this.options.payloads.get(ref as never)))
          await this.options.payloads.put(
            await this.options.protector.protect({
              ownerId,
              agentId,
              ref,
              contentType: "text/plain",
              dataClassification: storedClassification(round.classification),
              plaintext: new TextEncoder().encode(title),
              createdAt: this.options.clock.now(),
            }),
          );
        await rounds.recordRoundTitle({
          ownerId,
          agentId,
          runId: round.runId,
          threadId,
          titleRef: ref,
          now: this.options.clock.now(),
        });
      }
    }
  }

  async #generate(request: RuntimeRequest, onAdmitted: () => void): Promise<void> {
    const { threadId, ownerId, agentId } = request;
    if (!threadId) return;
    const thread = await this.options.threads.read(ownerId, agentId, threadId);
    if (!thread || thread.status !== "active") return;
    if ((await this.options.threads.readMain(ownerId, agentId)) === threadId) {
      await this.#titleRounds(request, threadId, onAdmitted);
      return;
    }
    if (thread.origin === "think" || thread.titleRef || thread.titleSource === "owner") return;
    const messages = await this.options.threads.listMessages(ownerId, agentId, threadId, 0, 20);
    const first = messages.find(
      (message) => message.role === "owner" && message.status === "committed",
    );
    if (!first) return;
    const source = await this.options.payloads.get(first.contentRef);
    if (
      !source ||
      source.contentType !== "text/plain" ||
      !sameClassification(source.dataClassification, first.dataClassification)
    )
      return;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      await this.options.protector.unprotect({ ownerId, agentId, payload: source }),
    );
    if (!text.trim()) return;
    await this.options.assertActive();
    let title: string;
    try {
      title = await this.#summarize(request, first.dataClassification, text, onAdmitted);
    } catch (error) {
      this.options.onFailure(error);
      title = openingWords(text);
    }
    await this.options.assertActive();
    const current = await this.options.threads.read(ownerId, agentId, threadId);
    if (
      !current ||
      current.status !== "active" ||
      current.titleRef ||
      current.titleSource === "owner"
    )
      return;
    const ref = `thread-title:${request.runId}`;
    await this.options.payloads.put(
      await this.options.protector.protect({
        ownerId,
        agentId,
        ref,
        contentType: "text/plain",
        dataClassification: storedClassification(first.dataClassification),
        plaintext: new TextEncoder().encode(title),
        createdAt: this.options.clock.now(),
      }),
    );
    const commands = new ThreadCommandService({
      repository: this.options.threads,
      clock: this.options.clock,
      authority: this.options.authority,
    });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const latest = await this.options.threads.read(ownerId, agentId, threadId);
      if (
        !latest ||
        latest.status !== "active" ||
        latest.titleRef ||
        latest.titleSource === "owner"
      )
        return;
      try {
        await commands.rename({
          ownerId,
          agentId,
          threadId,
          expectedRevision: latest.revision,
          titleRef: ref,
          source: "automatic",
          idempotencyKey: `automatic-title:${request.runId}`,
          resultRef: ref,
        });
        return;
      } catch (error) {
        const changed = await this.options.threads.read(ownerId, agentId, threadId);
        if (attempt === 2 || changed?.revision === latest.revision) throw error;
      }
    }
  }
}

const FALLBACK_TITLE_LENGTH = 24;
const ROUND_TITLE_BATCH = 20;

function openingWords(text: string): string {
  const characters = Array.from(text.trim().replace(/\s+/gu, " "));
  const opening = characters.slice(0, FALLBACK_TITLE_LENGTH).join("").trim();
  return characters.length > FALLBACK_TITLE_LENGTH ? `${opening}…` : opening;
}
