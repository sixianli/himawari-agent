import {
  ApplicationPortError,
  type ClockPort,
  PORT_ERROR_CODES,
  SOUL_MAXIMUM_CHARACTERS,
  type SoulVersion,
} from "@himawari-agent/application";
import type {
  GatewayV2Command,
  GatewayV2Query,
  GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";
import type { ProductionSoulBook } from "./production-soul-book.js";
import type { ProductionSoulProposals } from "./production-soul-proposals.js";
import type { ProductionSoulWriter } from "./production-soul-writer.js";
import { SoulTextError, tidySoulText } from "./soul-text.js";

export const PRODUCTION_SOUL_OPERATIONS = Object.freeze([
  "soul.read",
  "soul.version.read",
  "soul.change",
] as const);

export interface ProductionSoulControlOptions {
  readonly book: ProductionSoulBook;
  readonly writer: Pick<ProductionSoulWriter, "changesIn">;
  readonly proposals: Pick<ProductionSoulProposals, "waiting">;
  readonly clock: ClockPort;
  readonly onChanged: () => Promise<void>;
}

function refused(reason: string): never {
  throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, reason);
}

export class ProductionSoulControl {
  readonly #options: ProductionSoulControlOptions;

  constructor(options: ProductionSoulControlOptions) {
    this.#options = options;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    const answer = async () => {
      if (query.type === "soul.read")
        return { type: "soul.snapshot", payload: await this.#overview() };
      if (query.type === "soul.version.read")
        return {
          type: "soul.version.snapshot",
          payload: await this.#version(query.payload.version),
        };
      throw new Error("SOUL_OPERATION_NOT_INSTALLED");
    };
    const { type, payload } = await answer();
    return {
      ...query,
      kind: "snapshot",
      type,
      actor: { actorType: "system", actorId: "agent-service" },
      payload: { ...payload, generatedAt: this.#options.clock.now() },
    } as GatewayV2Snapshot;
  }

  #item(
    { version, source, restoredFrom, createdAt }: SoulVersion,
    latest: SoulVersion | undefined,
  ) {
    return { version, source, restoredFrom, createdAt, current: version === latest?.version };
  }

  async #overview() {
    const { book, proposals } = this.#options;
    const versions = await book.versions();
    const [latest] = versions;
    if (!latest) return refused("SOUL_CONTENT_UNAVAILABLE");
    const waiting = await proposals.waiting();
    return {
      version: latest.version,
      text: await book.text(latest),
      maximumCharacters: SOUL_MAXIMUM_CHARACTERS,
      versions: versions.map((version) => this.#item(version, latest)),
      proposal: waiting
        ? {
            approvalId: waiting.approvalId,
            kind: waiting.proposal.kind,
            changes: waiting.content.changes,
            quotes: waiting.content.quotes.map(({ text, saidAt }) => ({ text, saidAt })),
            rules: waiting.content.rules.map(({ text }) => text),
            expiresAt: waiting.proposal.expiresAt,
          }
        : null,
    };
  }

  async #version(wanted: number) {
    const { book, writer } = this.#options;
    const version = await book.version(wanted);
    if (!version) return refused("SOUL_VERSION_NOT_FOUND");
    const [latest] = await book.versions();
    return {
      ...this.#item(version, latest),
      text: await book.text(version),
      changes: await writer.changesIn(version),
      quotes: (await book.evidence(version))?.quotes ?? [],
    };
  }

  async execute(command: GatewayV2Command): Promise<{ resultRef: string; replayed: boolean }> {
    const { book, onChanged } = this.#options;
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== book.scope.ownerId ||
      command.scope.agentId !== book.scope.agentId
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "SOUL_OWNER_REQUIRED");
    if (command.type !== "soul.change") throw new Error("SOUL_OPERATION_NOT_INSTALLED");
    const key = `app:${command.idempotencyKey}`;
    const done = await book.savedAs(key);
    if (done) return { resultRef: `soul:${done.version}`, replayed: true };
    const { action, expectedVersion } = command.payload;
    const text = action === "restore" ? null : (command.payload.text ?? refused("SOUL_EMPTY"));
    const current = await book.current();
    if (current.version !== expectedVersion) return this.#moved();
    if (text !== null && tidySoulText(text) === current.text)
      return { resultRef: `soul:${current.version}`, replayed: true };
    const saved = await this.#checked(async () => {
      if (text !== null) return book.save({ expectedVersion, text, source: "owner_edit", key });
      const version = command.payload.version;
      if (version === null || !(await book.version(version)))
        return refused("SOUL_VERSION_NOT_FOUND");
      if (version === current.version) return refused("SOUL_VERSION_IN_USE");
      return book.restore({ expectedVersion, version, key });
    });
    if (!saved) return this.#moved();
    await onChanged();
    return { resultRef: `soul:${saved.version}`, replayed: false };
  }

  #moved(): never {
    throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "SOUL_CHANGED");
  }

  async #checked<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (error instanceof SoulTextError) refused(error.code);
      throw error;
    }
  }
}
