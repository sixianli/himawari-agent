import {
  ApplicationPortError,
  type ClockPort,
  FILE_DIFF_CONFIGURATION_DEFAULTS,
  type FileDiffConfiguration,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";
import type {
  GatewayV2Command,
  GatewayV2Query,
  GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";
import { fileByteDiff } from "./file-diff.js";
import {
  type ProductionSkillBook,
  type SkillContent,
  SkillDigestError,
  type SkillListing,
} from "./production-skill-book.js";
import { createSkillArchive, type SkillArchiveFormat } from "./skill-archive.js";
import { SKILL_FILE } from "./skill-catalog.js";
import { readSkillText, type SkillFile, utf8Text } from "./skill-package.js";

export const PRODUCTION_SKILL_OPERATIONS = Object.freeze([
  "skills.read",
  "skills.detail.read",
  "skills.diff.read",
  "skills.export.read",
  "skills.change",
] as const);

type SkillsChange = Extract<GatewayV2Command, { type: "skills.change" }>["payload"];

export interface ProductionSkillControlOptions {
  readonly book: ProductionSkillBook;
  readonly clock: ClockPort;
  readonly fileDiff?: FileDiffConfiguration;
}

function item({ name, title, description, origin, enabled, broken, version }: SkillListing) {
  return { name, title, description: description || title, origin, enabled, broken, version };
}

function words(file: SkillFile): string | null {
  const text = utf8Text(file.bytes) ?? null;
  return file.path === SKILL_FILE && text !== null ? readSkillText(text).body : text;
}

function comparable({ path, bytes }: SkillFile): SkillFile {
  if (path !== SKILL_FILE) return { path, bytes };
  const { title, description, body } = readSkillText(utf8Text(bytes) ?? "");
  return { path, bytes: new TextEncoder().encode(`${title}\n${description}\n\n${body}\n`) };
}

function refused(reason: string): never {
  throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, reason);
}

export class ProductionSkillControl {
  readonly #options: ProductionSkillControlOptions;

  constructor(options: ProductionSkillControlOptions) {
    this.#options = options;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    const answer = async () => {
      switch (query.type) {
        case "skills.read":
          return {
            type: "skills.snapshot",
            payload: { skills: (await this.#options.book.list()).map(item) },
          };
        case "skills.detail.read":
          return {
            type: "skills.detail.snapshot",
            payload: await this.#detail(await this.#known(query.payload.name)),
          };
        case "skills.diff.read":
          return {
            type: "skills.diff.snapshot",
            payload: await this.#diff(await this.#known(query.payload.name), query.payload.version),
          };
        case "skills.export.read":
          return {
            type: "skills.export.snapshot",
            payload: await this.#archive(
              await this.#known(query.payload.name),
              query.payload.format,
            ),
          };
        default:
          throw new Error("SKILL_OPERATION_NOT_INSTALLED");
      }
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

  async #known(name: string): Promise<SkillListing> {
    return (await this.#options.book.find(name)) ?? refused("SKILL_NOT_FOUND");
  }

  async #content(listing: SkillListing, version: number | null): Promise<SkillContent | null> {
    const { book } = this.#options;
    if (version === null) return listing.bundled ? book.bundledContent(listing.bundled) : null;
    const stored = listing.skill ? await book.version(listing.skill.id, version) : undefined;
    if (!stored) return null;
    try {
      return await book.content(stored);
    } catch (error) {
      if (error instanceof SkillDigestError) return null;
      throw error;
    }
  }

  async #detail(listing: SkillListing) {
    const { book } = this.#options;
    const versions = listing.skill ? [...(await book.versions(listing.skill.id))] : [];
    versions.sort((left, right) => right.version - left.version);
    const evidence = new Map(
      await Promise.all(
        versions.map(async (version) => [version.version, await book.evidence(version)] as const),
      ),
    );
    const quotes = new Map(
      versions
        .filter(({ version }) => listing.version !== null && version <= listing.version)
        .flatMap(({ version }) => evidence.get(version)?.quotes ?? [])
        .map(({ text, saidAt }) => [text, { text, saidAt }]),
    );
    const read = (await book.reads()).find(({ name }) => name === listing.name);
    const content = await this.#content(listing, listing.version);
    return {
      ...item(listing),
      hasBundled: listing.bundled !== null,
      quotes: [...quotes.values()].sort((left, right) => (left.saidAt < right.saidAt ? -1 : 1)),
      reads: read?.reads ?? 0,
      lastReadAt: read?.lastReadAt ?? null,
      files: (content?.files ?? []).map((file) => ({
        path: file.path,
        text: words(file),
        sizeBytes: file.bytes.byteLength,
      })),
      versions: versions.map(({ version, createdAt }) => ({
        version,
        reason: evidence.get(version)?.reason ?? null,
        createdAt,
        current: version === listing.version,
      })),
    };
  }

  async #archive(listing: SkillListing, format: SkillArchiveFormat) {
    const content = await this.#content(listing, listing.version);
    if (!content) refused("SKILL_CONTENT_UNAVAILABLE");
    const { name, title, description, version } = listing;
    const { fileName, bytes } = createSkillArchive({
      name,
      title,
      description,
      version,
      files: content.files,
      format,
      now: this.#options.clock.now(),
    });
    return { name, format, fileName, archiveBase64: Buffer.from(bytes).toString("base64") };
  }

  async #diff(listing: SkillListing, version: number) {
    const after = await this.#content(listing, version);
    if (!after) refused("SKILL_VERSION_NOT_FOUND");
    const before = await this.#content(listing, version > 1 ? version - 1 : null);
    const files = (content: SkillContent | null) =>
      new Map((content?.files ?? []).map(comparable).map(({ path, bytes }) => [path, bytes]));
    const [old, now] = [files(before), files(after)];
    const changed = [...new Set([...old.keys(), ...now.keys()])].sort().filter((path) => {
      const [was, is] = [old.get(path), now.get(path)];
      return !was || !is || Buffer.compare(was, is) !== 0;
    });
    const nothing = new Uint8Array();
    return {
      name: listing.name,
      version,
      files: await Promise.all(
        changed.map(async (path) => {
          const [was, is] = [old.get(path) ?? nothing, now.get(path) ?? nothing];
          const diff = await fileByteDiff(
            this.#options.fileDiff ?? FILE_DIFF_CONFIGURATION_DEFAULTS,
            [was.byteLength, is.byteLength],
            async () => [is, was],
          );
          return { path, text: diff.kind === "lines" ? (utf8Text(is) ?? null) : null, ...diff };
        }),
      ),
    };
  }

  async execute(command: GatewayV2Command): Promise<{ resultRef: string; replayed: boolean }> {
    const { scope } = this.#options.book;
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== scope.ownerId ||
      command.scope.agentId !== scope.agentId
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "SKILL_OWNER_REQUIRED");
    if (command.type !== "skills.change") throw new Error("SKILL_OPERATION_NOT_INSTALLED");
    const { name, action, version } = command.payload as SkillsChange;
    const listing = await this.#known(name);
    if (action === "delete") {
      if (!listing.skill || (await this.#options.book.versions(listing.skill.id)).length === 0)
        refused("SKILL_BUNDLED");
      await this.#options.book.remove(listing.skill);
      return { resultRef: `${listing.skill.id}:deleted`, replayed: false };
    }
    if (action === "restore" && !(await this.#content(listing, version)))
      refused("SKILL_VERSION_NOT_FOUND");
    const wanted = {
      currentVersion: action === "restore" ? version : listing.version,
      enabled: action === "restore" ? listing.enabled : action === "enable",
    };
    if (wanted.currentVersion === listing.version && wanted.enabled === listing.enabled)
      return { resultRef: `${name}:${listing.skill?.revision ?? 0}`, replayed: true };
    const changed = await this.#options.book.set({
      listing,
      ...wanted,
      now: this.#options.clock.now(),
    });
    return { resultRef: `${name}:${changed.revision}`, replayed: false };
  }
}
