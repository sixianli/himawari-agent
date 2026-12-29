import { createHash } from "node:crypto";
import {
  type ClockPort,
  type FileDiffConfiguration,
  type PayloadProtectorPort,
  type PayloadRef,
  type PayloadStorePort,
  SKILL_IMPORT_CONFIGURATION_DEFAULTS,
  type SkillsConfiguration,
} from "@himawari-agent/application";
import { putPayloadOnce } from "./payload-once.js";
import type {
  ProductionSkillBook,
  SkillContent,
  SkillEvidence,
  SkillListing,
  SkillOrigin,
} from "./production-skill-book.js";
import type { ProductionSkillTrials } from "./production-skill-trials.js";
import { shownSkillFile, skillFilesDiff } from "./skill-diff.js";
import { readSkillImport, type SkillImport, unpackSkillFiles } from "./skill-import.js";
import { encodeSkillFiles, type SkillPackage, SkillPackageError } from "./skill-package.js";

export interface ProductionSkillImportsOptions {
  readonly book: ProductionSkillBook;
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly limits: SkillsConfiguration;
  readonly fileDiff: FileDiffConfiguration;
  readonly trials?: Pick<ProductionSkillTrials, "open">;
}

export class SkillImportError extends Error {
  readonly code: "SKILL_IMPORT_CHANGED" | "SKILL_IMPORT_UNREADABLE" | "SKILL_IMPORT_EMPTY";
  constructor(code: SkillImportError["code"]) {
    super(code);
    this.name = "SkillImportError";
    this.code = code;
  }
}

const hashed = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const keyOf = (...parts: readonly string[]) => hashed(JSON.stringify(parts)).slice(0, 32);

function originOf(read: SkillImport): SkillOrigin {
  const { format, name, title, version, connections } = read;
  return { format, name, title, version, connections };
}

function reasonOf({ format, title, version }: SkillOrigin): string {
  if (format === "skill") return "从文件装的";
  return `从插件包“${title}”装的${version === null ? "" : `（${version}）`}`;
}

export class ProductionSkillImports {
  readonly #options: ProductionSkillImportsOptions;

  constructor(options: ProductionSkillImportsOptions) {
    this.#options = options;
  }

  async #read(archive: Uint8Array): Promise<SkillImport> {
    const { limits } = this.#options;
    const { maximumFiles, maximumBytes } = limits.import ?? SKILL_IMPORT_CONFIGURATION_DEFAULTS;
    return readSkillImport(
      unpackSkillFiles(archive, { files: maximumFiles, bytes: maximumBytes }),
      limits,
    );
  }

  async #current(listing: SkillListing | undefined): Promise<SkillContent | null> {
    const { book } = this.#options;
    if (!listing || listing.broken) return null;
    if (listing.version === null)
      return listing.bundled ? book.bundledContent(listing.bundled) : null;
    const version = listing.skill && (await book.version(listing.skill.id, listing.version));
    return version ? book.content(version) : null;
  }

  async preview(archive: Uint8Array) {
    const digest = hashed(archive);
    let read: SkillImport;
    try {
      read = await this.#read(archive);
    } catch (error) {
      if (error instanceof SkillPackageError)
        return { digest, problem: error.problem, package: null };
      throw error;
    }
    const { format, name, title, version, connections, leftOut, unreadable } = read;
    return {
      digest,
      problem: null,
      package: {
        format,
        name,
        title,
        version,
        connections,
        leftOut,
        unreadable,
        skills: await Promise.all(read.skills.map((skill) => this.#shown(skill))),
      },
    };
  }

  async #shown(skill: SkillPackage) {
    const { book, fileDiff } = this.#options;
    const listing = await book.find(skill.name);
    const current = await this.#current(listing);
    const same = current?.digest === skill.digest;
    return {
      name: skill.name,
      title: skill.title ?? skill.name,
      description: skill.description,
      state: listing === undefined ? "new" : same ? "same" : "changed",
      replaces: listing?.title ?? null,
      files: skill.files.map(shownSkillFile),
      changes:
        listing === undefined || same
          ? []
          : await skillFilesDiff(current?.files ?? [], skill.files, fileDiff),
    } as const;
  }

  async install(input: {
    readonly archive: Uint8Array;
    readonly digest: string;
    readonly key: string;
  }): Promise<readonly string[]> {
    if (hashed(input.archive) !== input.digest) throw new SkillImportError("SKILL_IMPORT_CHANGED");
    let read: SkillImport;
    try {
      read = await this.#read(input.archive);
    } catch (error) {
      if (error instanceof SkillPackageError) throw new SkillImportError("SKILL_IMPORT_UNREADABLE");
      throw error;
    }
    if (read.skills.length === 0) throw new SkillImportError("SKILL_IMPORT_EMPTY");
    const runId = `skill-import:${keyOf(input.key, input.digest)}`;
    const origin = originOf(read);
    const installed: string[] = [];
    for (const skill of read.skills)
      if (await this.#save(skill, origin, runId)) installed.push(skill.name);
    return installed;
  }

  async #save(skill: SkillPackage, origin: SkillOrigin, runId: string): Promise<boolean> {
    const { book, clock, trials } = this.#options;
    const { name, digest, files } = skill;
    const listing = await book.find(name);
    const already = listing?.skill
      ? (await book.versions(listing.skill.id)).find((version) => version.runId === runId)
      : undefined;
    const current = await this.#current(listing);
    if (!already && current?.digest === digest) return false;
    const key = keyOf(runId, name);
    const contentRef = `skill-content:${key}:${digest.slice(0, 16)}`;
    const evidenceRef = `skill-evidence:${key}:${digest.slice(0, 16)}`;
    const known = already && (await book.evidence(already));
    const before =
      known?.before ?? (listing ? { version: listing.version, enabled: listing.enabled } : null);
    const evidence: SkillEvidence = known ?? {
      reason: reasonOf(origin),
      quotes: [],
      externalOrigins: [],
      before,
      origin,
    };
    if (!already) {
      await this.#store(contentRef, encodeSkillFiles(files));
      await this.#store(evidenceRef, JSON.stringify(evidence));
      await book.save({
        id: listing?.skill?.id ?? `skill:${key}`,
        name,
        expectedRevision: listing?.skill?.revision ?? null,
        contentRef,
        digest,
        source: "imported",
        evidenceRef,
        runId,
        toolCallId: name,
        now: clock.now(),
      });
    }
    await trials?.open({
      key,
      name,
      title: skill.title ?? name,
      source: "imported",
      plan: null,
      base: already
        ? await this.#earlier(listing, before?.version ?? null)
        : (current?.files ?? null),
      baseVersion: before?.version ?? null,
      contentRef,
      digest,
      evidenceRef,
      runId,
      toolCallId: name,
    });
    return true;
  }

  async #earlier(listing: SkillListing | undefined, version: number | null) {
    const content = listing && (await this.#current({ ...listing, version }));
    return content?.files ?? null;
  }

  async changePackage(name: string, enabled: boolean): Promise<number> {
    const { book, clock } = this.#options;
    let changed = 0;
    for (const listing of await this.members(name)) {
      if (listing.enabled === enabled) continue;
      await book.set({ listing, currentVersion: listing.version, enabled, now: clock.now() });
      changed += 1;
    }
    return changed;
  }

  async members(name: string): Promise<readonly SkillListing[]> {
    const { book } = this.#options;
    const found = await Promise.all(
      (await book.list()).map(async (listing) => ({
        listing,
        origin: await book.origin(listing),
      })),
    );
    return found
      .filter(({ origin }) => origin !== null && origin.format !== "skill" && origin.name === name)
      .map(({ listing }) => listing);
  }

  async #store(ref: string, text: string): Promise<void> {
    await putPayloadOnce(this.#options.payloads, ref, () =>
      this.#options.protector.protect({
        ...this.#options.book.scope,
        ref: ref as PayloadRef,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(text),
        createdAt: this.#options.clock.now(),
      }),
    );
  }
}
