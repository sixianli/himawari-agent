import { createHash } from "node:crypto";
import {
  renderPrompt,
  SOUL_ACCEPTED_EVENT,
  SOUL_FACTORY_EVENT,
  SOUL_RULES_EVENT,
} from "@himawari-agent/prompt-catalog";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";
import {
  type AcceptedSoulProposal,
  type ProductionSoulProposals,
  soulChangeLines,
} from "./production-soul-proposals.js";

export const SOUL_EVENT_KIND = "soul";
const PRIORITY = 4;

export interface SoulReportsOptions {
  readonly factory: string;
  readonly olderRules: () => Promise<boolean>;
}

export class SoulReports {
  readonly #options: SoulReportsOptions;
  #inbox: Pick<ProductionInbox, "submit"> | undefined;

  constructor(options: SoulReportsOptions) {
    this.#options = options;
  }

  registerSource(registry: InboxSourceRegistry): void {
    registry.register({
      kind: SOUL_EVENT_KIND,
      describe: "你的 Soul 有变化",
      label: { zh: "Soul 有变化", en: "The Soul changed", ja: "Soul が変わった" },
      externalContent: false,
      fromOwner: false,
      priority: PRIORITY,
      verbatim: true,
    });
  }

  attach(inbox: Pick<ProductionInbox, "submit">): void {
    this.#inbox = inbox;
  }

  async #submit(sourceRef: string, sourceVersion: string, summary: string): Promise<void> {
    if (!this.#inbox) throw new Error("SOUL_INBOX_UNAVAILABLE");
    const { accepted, ...refused } = await this.#inbox.submit({
      sourceKind: SOUL_EVENT_KIND,
      sourceRef,
      sourceVersion,
      summary,
      externalContent: false,
      threadId: null,
    });
    if (!accepted) throw new Error(`SOUL_EVENT_REFUSED:${JSON.stringify(refused)}`);
  }

  async accepted({ proposal, version, changes }: AcceptedSoulProposal): Promise<void> {
    await this.#submit(
      proposal.id,
      "accepted",
      renderPrompt(SOUL_ACCEPTED_EVENT, {
        version: String(version.version),
        changes: soulChangeLines(changes),
      }),
    );
  }

  async tellNews(proposals: Pick<ProductionSoulProposals, "factoryNews">): Promise<void> {
    if (await this.#options.olderRules())
      await this.#submit("soul-rules", "1", SOUL_RULES_EVENT.text);
    if (await proposals.factoryNews())
      await this.#submit(
        "soul-factory",
        createHash("sha256").update(this.#options.factory).digest("hex").slice(0, 32),
        SOUL_FACTORY_EVENT.text,
      );
  }
}
