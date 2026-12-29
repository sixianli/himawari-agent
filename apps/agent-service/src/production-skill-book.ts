import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type {
  OwnerSkill,
  OwnerSkillSource,
  OwnerSkillStorePort,
  OwnerSkillVersion,
  PayloadProtectorPort,
  PayloadRef,
  PayloadStorePort,
  SkillReadCount,
} from "@himawari-agent/application";
import { type SkillCatalogEntry, type SkillIndexEntry, skillIndexText } from "./skill-catalog.js";
import type { SkillImportFormat } from "./skill-import.js";
import {
  decodeSkillFiles,
  readSkillText,
  type SkillFile,
  SkillPackageError,
  skillDigest,
  skillText,
} from "./skill-package.js";

type Scope = Parameters<OwnerSkillStorePort["list"]>[0];

export interface SkillState {
  readonly version: number | null;
  readonly enabled: boolean;
}

export interface SkillOrigin {
  readonly format: SkillImportFormat;
  readonly name: string;
  readonly title: string;
  readonly version: string | null;
  readonly connections: readonly { readonly name: string; readonly url: string }[];
}

export interface SkillEvidence {
  readonly reason: string;
  readonly quotes: readonly {
    readonly text: string;
    readonly messageId: string;
    readonly runId: string | null;
    readonly saidAt: string;
  }[];
  readonly externalOrigins: readonly string[];
  readonly before: SkillState | null;
  readonly untried?: string;
  readonly origin?: SkillOrigin;
}

export function parseSkillEvidence(stored: string): SkillEvidence {
  return JSON.parse(stored) as SkillEvidence;
}

export interface SkillListing {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly origin: "owner" | "bundled";
  readonly bundled: SkillCatalogEntry | null;
  readonly skill: OwnerSkill | null;
  readonly version: number | null;
  readonly broken: boolean;
}

export interface SkillContent {
  readonly files: readonly SkillFile[];
  readonly digest: string;
}

export class SkillDigestError extends Error {
  constructor() {
    super("SKILL_DIGEST_MISMATCH");
    this.name = "SkillDigestError";
  }
}

export interface ProductionSkillBookOptions {
  readonly scope: Scope;
  readonly store: OwnerSkillStorePort;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
  readonly bundled: readonly SkillCatalogEntry[];
  readonly indexWindowShare: number;
  readonly onBroken?: (name: string, version: number, error: unknown) => void;
}

async function directoryFiles(directory: string): Promise<readonly SkillFile[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const full = path.join(entry.parentPath, entry.name);
        return {
          path: path.relative(directory, full).split(path.sep).join("/"),
          bytes: new Uint8Array(await readFile(full)),
        };
      }),
  );
}

export class ProductionSkillBook {
  readonly #options: ProductionSkillBookOptions;
  readonly #headlines = new Map<string, { readonly title: string; readonly description: string }>();

  constructor(options: ProductionSkillBookOptions) {
    this.#options = options;
  }

  get scope(): Scope {
    return this.#options.scope;
  }

  async #plaintext(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref as PayloadRef);
    if (!payload) return undefined;
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(
        await this.#options.protector.unprotect({ ...this.scope, payload }),
      );
    } catch {
      return undefined;
    }
  }

  async content(version: OwnerSkillVersion): Promise<SkillContent> {
    const stored = await this.#plaintext(version.contentRef);
    if (stored === undefined) throw new SkillDigestError();
    const files = decodeSkillFiles(stored);
    const digest = skillDigest(files);
    if (digest !== version.digest) throw new SkillDigestError();
    return { files, digest };
  }

  async bundledContent(entry: SkillCatalogEntry): Promise<SkillContent> {
    const files = await directoryFiles(entry.directory);
    return { files, digest: skillDigest(files) };
  }

  async evidence(version: OwnerSkillVersion): Promise<SkillEvidence | undefined> {
    const stored = await this.#plaintext(version.evidenceRef);
    return stored === undefined ? undefined : parseSkillEvidence(stored);
  }

  async origin(listing: SkillListing): Promise<SkillOrigin | null> {
    if (!listing.skill || listing.version === null) return null;
    const versions = (await this.versions(listing.skill.id))
      .filter(({ version }) => version <= (listing.version ?? 0))
      .sort((left, right) => right.version - left.version);
    const imported = versions.find(({ source }) => source === "imported");
    return (imported && (await this.evidence(imported))?.origin) ?? null;
  }

  async headline(id: string, version: number) {
    const key = `${id}\0${version}`;
    const known = this.#headlines.get(key);
    if (known) return known;
    const stored = await this.#options.store.readVersion({
      ...this.scope,
      id,
      version,
    });
    if (!stored) throw new SkillDigestError();
    const { title, description } = readSkillText(skillText((await this.content(stored)).files));
    const headline = Object.freeze({ title, description });
    this.#headlines.set(key, headline);
    return headline;
  }

  async #listing(
    skill: OwnerSkill | null,
    bundled: SkillCatalogEntry | null,
  ): Promise<SkillListing | undefined> {
    const name = skill?.name ?? bundled?.name;
    if (name === undefined) return undefined;
    const enabled = skill?.enabled ?? true;
    const common = { name, enabled, bundled, skill };
    if (skill !== null && skill.currentVersion !== null) {
      const own = { ...common, origin: "owner" as const, version: skill.currentVersion };
      try {
        const headline = await this.headline(skill.id, skill.currentVersion);
        return Object.freeze({ ...own, ...headline, broken: false });
      } catch (error) {
        if (!(error instanceof SkillDigestError || error instanceof SkillPackageError)) throw error;
        this.#options.onBroken?.(name, skill.currentVersion, error);
        return Object.freeze({
          ...own,
          title: bundled?.title ?? name,
          description: bundled?.description ?? "",
          broken: true,
        });
      }
    }
    return bundled
      ? Object.freeze({
          ...common,
          origin: "bundled" as const,
          version: null,
          title: bundled.title ?? name,
          description: bundled.description,
          broken: false,
        })
      : undefined;
  }

  async list(): Promise<readonly SkillListing[]> {
    const own = await this.#options.store.list(this.scope);
    const byName = new Map(own.map((skill) => [skill.name, skill]));
    const bundled = new Map(this.#options.bundled.map((entry) => [entry.name, entry]));
    const listings = await Promise.all(
      [...new Set([...byName.keys(), ...bundled.keys()])]
        .sort((left, right) => (left < right ? -1 : 1))
        .map((name) => this.#listing(byName.get(name) ?? null, bundled.get(name) ?? null)),
    );
    return listings.filter((listing) => listing !== undefined);
  }

  async find(name: string): Promise<SkillListing | undefined> {
    return (await this.list()).find((listing) => listing.name === name);
  }

  async usable(): Promise<readonly SkillListing[]> {
    return (await this.list()).filter(({ enabled, broken }) => enabled && !broken);
  }

  async indexText(
    contextWindow: number | undefined,
    trial?: {
      readonly name: string | null;
      readonly skill: Pick<SkillIndexEntry, "name" | "description"> | null;
    },
  ): Promise<string | undefined> {
    const tried = trial?.skill;
    const skills = (await this.usable()).filter(({ name }) => name !== trial?.name);
    const entries: readonly SkillIndexEntry[] = [
      ...skills.map(({ name, description, version }) => ({ name, description, version })),
      ...(tried ? [{ name: tried.name, description: tried.description, version: null }] : []),
    ].sort((left, right) => (left.name < right.name ? -1 : 1));
    if (entries.length === 0) return undefined;
    const whole = skillIndexText(entries);
    if (contextWindow === undefined) return whole;
    const lastChange = skills.reduce<string | null>(
      (latest, { skill }) =>
        skill && (latest === null || skill.updatedAt > latest) ? skill.updatedAt : latest,
      null,
    );
    const budget = (recentlyRead: readonly string[]) => ({
      tokens: Math.floor(contextWindow * this.#options.indexWindowShare),
      recentlyRead: [...(tried ? [tried.name] : []), ...recentlyRead],
    });
    if (skillIndexText(entries, budget([])) === whole) return whole;
    const reads = await this.#options.store.readCounts({ ...this.scope, before: lastChange });
    return skillIndexText(entries, budget(reads.map(({ name }) => name)));
  }

  async versions(id: string): Promise<readonly OwnerSkillVersion[]> {
    return this.#options.store.listVersions({ ...this.scope, id });
  }

  async savedInRuns(runIds: readonly string[]): Promise<readonly OwnerSkillVersion[]> {
    return this.#options.store.versionsOfRuns({ ...this.scope, runIds });
  }

  async version(id: string, version: number): Promise<OwnerSkillVersion | undefined> {
    return this.#options.store.readVersion({ ...this.scope, id, version });
  }

  async reads(): Promise<readonly SkillReadCount[]> {
    return this.#options.store.readCounts({ ...this.scope, before: null });
  }

  async recordRead(input: {
    readonly name: string;
    readonly version: number | null;
    readonly runId: string;
    readonly toolCallId: string;
    readonly now: string;
  }): Promise<void> {
    await this.#options.store.recordRead({ ...this.scope, ...input });
  }

  async save(input: {
    readonly id: string;
    readonly name: string;
    readonly expectedRevision: number | null;
    readonly contentRef: string;
    readonly digest: string;
    readonly source: OwnerSkillSource;
    readonly evidenceRef: string;
    readonly runId: string;
    readonly toolCallId: string;
    readonly now: string;
  }) {
    return this.#options.store.saveVersion({ ...this.scope, ...input });
  }

  #switchId(name: string): string {
    const { ownerId, agentId } = this.scope;
    const owned = createHash("sha256").update(JSON.stringify([ownerId, agentId, name]));
    return `skill:switch:${owned.digest("hex").slice(0, 32)}`;
  }

  async set(input: {
    readonly listing: SkillListing;
    readonly currentVersion: number | null;
    readonly enabled: boolean;
    readonly now: string;
  }): Promise<OwnerSkill> {
    const { skill, name } = input.listing;
    return this.#options.store.set({
      ...this.scope,
      id: skill?.id ?? this.#switchId(name),
      name,
      expectedRevision: skill?.revision ?? null,
      currentVersion: input.currentVersion,
      enabled: input.enabled,
      now: input.now,
    });
  }

  async remove(skill: OwnerSkill): Promise<boolean> {
    for (const key of this.#headlines.keys())
      if (key.startsWith(`${skill.id}\0`)) this.#headlines.delete(key);
    return this.#options.store.remove({
      ...this.scope,
      id: skill.id,
      expectedRevision: skill.revision,
    });
  }
}
