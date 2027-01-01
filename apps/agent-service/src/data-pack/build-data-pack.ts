import { createHash } from "node:crypto";
import { mkdir, rm, stat, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PayloadProtectorPort } from "@himawari-agent/application";
import {
  buildChatExport,
  buildPortableExport,
  type ChatPackedFile,
  type ExportScope,
  type ExportTextPolicy,
  LATEST_MIGRATION_SEQUENCE,
  openReadOnlyDatabase,
  type PortableFiles,
  SHORT_TEXT_OMISSION_LABEL,
  WITHHELD_PLACEHOLDER,
} from "@himawari-agent/persistence-sqlite";
import {
  LEGACY_PLACE_MAXIMUM_BYTES,
  legacySharedPlace,
} from "@himawari-agent/platform-node/legacy-shared-places";
import { hideMailLinks } from "@himawari-agent/platform-node/raw-mail";
import { stableCodeOf } from "./data-pack-messages.ts";
import { listMadeLooks, lookPictureName } from "./pack-looks.ts";
import {
  listMailFiles,
  listMails,
  type MailFileRow,
  mailBody,
  mailDirection,
  mailPeople,
  mailsMarkdown,
  mailTitle,
  type PackedMail,
  parseStoredMail,
} from "./pack-mailbox.ts";
import { UniquePaths } from "./pack-names.ts";
import { listOwed, owedMarkdown, owedState, owedText } from "./pack-owed.ts";
import {
  listPhoneCalls,
  listShopsRefusingAi,
  type PackedPhoneCall,
  parsePhoneCallPapers,
  phoneCallNote,
  phoneCallsMarkdown,
  phoneCallText,
  phoneCallTitle,
} from "./pack-phone-calls.ts";
import { listProjects, projectsMarkdown, projectText } from "./pack-projects.ts";
import {
  type PackReaderChat,
  type PackReaderEntry,
  type PackReaderFile,
  type PackReaderFiledEntry,
  readerPage,
} from "./pack-reader-page.ts";
import { PackReport, type PackReportItem, reportMarkdown } from "./pack-report.ts";
import {
  listSkills,
  type OpenedSkill,
  type SkillVersionRow,
  type StoredSkill,
  skillChangeReason,
  skillHistoryMarkdown,
  skillState,
  skillsMarkdown,
} from "./pack-skills.ts";
import { fileSource, memorySource, type PackSource } from "./pack-source.ts";
import { checkString, checkText, textSource } from "./pack-text.ts";
import { ZipFileWriter } from "./zip-file-writer.ts";

export const DATA_PACK_ROOT = "himawari-export";
export const DATA_PACK_DISK_FULL = "DATA_EXPORT_DISK_FULL";
export const DATA_PACK_READER = "打开看.html";
export const DATA_PACK_LEFT_OUT = "没放进去的.md";
export const DATA_PACK_DIRECTORIES = Object.freeze({
  chats: "聊天",
  files: "照片和文件",
  actions: "做过的事",
  mailbox: "Himawari 的邮箱",
  looks: "Himawari 的样子",
  skills: "技能",
  skillHistory: "技能的旧版本",
  memory: "记忆和规则",
});
const DISK_RESERVE_BYTES = 1024 * 1024 * 1024;
const TEXT_PACKING_SHARE = 2;

const IMAGE_CONTENT_TYPE = "text/x-himawari-image";
const IMAGE_DATA_URL = /^data:(image\/(png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/u;
const IMAGE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  png: [".png"],
  jpeg: [".jpg", ".jpeg"],
  webp: [".webp"],
  gif: [".gif"],
};
const BROWSER_IMAGES = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
  ".bmp",
  ".svg",
  ".heic",
]);
const ALREADY_PACKED = new Set([
  ".zip",
  ".gz",
  ".tgz",
  ".7z",
  ".rar",
  ".xz",
  ".zst",
  ".bz2",
  ".docx",
  ".xlsx",
  ".xlsm",
  ".pptx",
  ".epub",
  ".odt",
]);
const ACTION_STATES: Readonly<Record<string, string>> = {
  started: "正在做",
  done: "做成了",
  not_done: "没做成",
  unknown: "不确定做成没有",
};
const MEMORY_STATES: Readonly<Record<string, string>> = {
  active: "",
  archived: "已归档",
  trashed: "在回收站",
};
const RULE_LINE = /^- 〔r:[^〕]+〕 (.+)$/u;

export type DocumentText =
  | { readonly state: "text"; readonly text: string }
  | { readonly state: "unreadable"; readonly reason: string }
  | { readonly state: "not_a_document" };

export interface ComputerFileRequest {
  readonly paths: readonly string[];
  readonly expectedBytes: number | null;
  readonly target: string;
}

export interface DataPackPorts {
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
  readPayload(
    ref: string,
  ): Promise<{ readonly contentType: string; readonly bytes: Uint8Array } | null>;
  openSkill(stored: StoredSkill): Promise<OpenedSkill | null>;
  documentText(input: { readonly file: string; readonly name: string }): Promise<DocumentText>;
  copyFromComputer(input: ComputerFileRequest): Promise<number | null>;
}

export type DataPackStage = "files" | "chats" | "actions" | "memory" | "finishing";

export interface DataPackProgress {
  readonly stage: DataPackStage;
  readonly done: number;
  readonly total: number;
}

export interface DataPackSummary {
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly exportedAt: string;
  readonly chatMessages: number;
  readonly files: number;
  readonly actions: number;
  readonly memories: number;
  readonly rules: number;
  readonly withheld: number;
  readonly leftOut: number;
}

export interface BuildDataPackOptions {
  readonly databasePath: string;
  readonly scope: ExportScope;
  readonly policy: ExportTextPolicy;
  readonly ports: DataPackPorts;
  readonly workDirectory: string;
  readonly target: string;
  readonly now: () => string;
  readonly onProgress: (progress: DataPackProgress) => void;
  readonly freeBytes?: (directory: string) => Promise<number>;
}

interface ArtifactRow {
  readonly id: string;
  readonly threadId: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly source: string;
  readonly path: string;
  readonly kind: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly copyRef: string | null;
  readonly createdAt: string;
}

interface ActionRow {
  readonly id: string;
  readonly tool: string;
  readonly detail: string;
  readonly title: string | null;
  readonly preview: string | null;
  readonly reason: string | null;
  readonly state: string;
  readonly basis: string | null;
  readonly createdAt: string;
  readonly settledAt: string | null;
  readonly undoOf: string | null;
}

type Database = ReturnType<typeof openReadOnlyDatabase>;

const UPLOAD_CALL = "upload:";
const uploadRefOf = ({ toolCallId }: ArtifactRow) =>
  toolCallId.startsWith(UPLOAD_CALL) ? toolCallId.slice(UPLOAD_CALL.length) : null;
const lastPart = (file: string) => file.split("/").at(-1) || file;
const extensionOf = (name: string) => path.posix.extname(name).toLowerCase();
const isPicture = (mediaType: string) =>
  /^(?:image|audio|video)\//u.test(mediaType) && mediaType !== "image/svg+xml";

const KEPT_ARTIFACTS = `FROM thread_artifacts a
  LEFT JOIN threads t ON t.id = a.thread_id
  WHERE a.owner_id = @ownerId AND a.agent_id = @agentId AND a.deleted_at IS NULL
    AND (t.id IS NULL OR t.status IN ('open', 'trashed'))`;
const LATER_VERSION = `EXISTS (
  SELECT 1 FROM thread_artifacts later WHERE later.owner_id = a.owner_id
    AND later.agent_id = a.agent_id AND later.thread_id = a.thread_id
    AND later.path = a.path AND later.version > a.version)`;

function listArtifacts(database: Database, scope: ExportScope): readonly ArtifactRow[] {
  return database
    .prepare(
      `SELECT a.id, a.thread_id AS threadId, a.run_id AS runId, a.tool_call_id AS toolCallId,
        a.source, a.path, a.kind, a.media_type AS mediaType, a.size_bytes AS sizeBytes,
        a.copy_ref AS copyRef, a.created_at AS createdAt
      ${KEPT_ARTIFACTS} AND (a.source = 'upload' OR NOT ${LATER_VERSION})
      ORDER BY a.created_at, a.id`,
    )
    .all({ ownerId: scope.ownerId, agentId: scope.agentId }) as ArtifactRow[];
}

function countEarlierVersions(database: Database, scope: ExportScope): number {
  return Number(
    database
      .prepare(`SELECT COUNT(*) ${KEPT_ARTIFACTS} AND a.source <> 'upload' AND ${LATER_VERSION}`)
      .pluck()
      .get({ ownerId: scope.ownerId, agentId: scope.agentId }),
  );
}

function listActions(database: Database, scope: ExportScope): readonly ActionRow[] {
  return database
    .prepare(
      `SELECT id, tool, detail, title, preview, reason, state, basis,
        created_at AS createdAt, settled_at AS settledAt, undo_of AS undoOf
      FROM action_ledger
      WHERE owner_id = @ownerId AND agent_id = @agentId AND state <> 'asked'
        AND id NOT IN (SELECT entry_id FROM action_ledger_put_away)
      ORDER BY created_at, id`,
    )
    .all({ ownerId: scope.ownerId, agentId: scope.agentId }) as ActionRow[];
}

function answerAnchors(
  database: Database,
  scope: ExportScope,
): (artifact: ArtifactRow) => string | null {
  const answers = database.prepare(
    `SELECT id, committed_at AS committedAt FROM thread_messages
    WHERE owner_id = ? AND agent_id = ? AND thread_id = ? AND run_id = ? AND role = 'agent'
      AND message_status = 'committed' AND internal = 0
    ORDER BY sequence`,
  );
  return (artifact) => {
    const said = answers.all(scope.ownerId, scope.agentId, artifact.threadId, artifact.runId) as {
      readonly id: string;
      readonly committedAt: string;
    }[];
    return (
      (said.find(({ committedAt }) => committedAt >= artifact.createdAt) ?? said.at(-1))?.id ?? null
    );
  };
}

async function digestOf(source: PackSource): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of source.read()) hash.update(chunk);
  return hash.digest("hex");
}

const freeBytesOf = async (directory: string) => {
  const { bavail, bsize } = await statfs(directory);
  return bavail * bsize;
};

class DataPackBuild {
  readonly #options: BuildDataPackOptions;
  readonly #database: Database;
  readonly #zip: ZipFileWriter;
  readonly #report = new PackReport();
  readonly #knownUploads = new Set<string>();
  readonly #uploads = new Map<string, { path: string } | { place: string }>();
  readonly #generated = new Map<string, ChatPackedFile[]>();
  readonly #files: PackReaderFile[] = [];

  constructor(options: BuildDataPackOptions, database: Database, zip: ZipFileWriter) {
    this.#options = options;
    this.#database = database;
    this.#zip = zip;
  }

  async run(exportedAt: string): Promise<Omit<DataPackSummary, "sizeBytes" | "sha256">> {
    const artifacts = listArtifacts(this.#database, this.#options.scope);
    const mailFiles = listMailFiles(this.#database, this.#options.scope);
    await this.#assertRoom([
      ...artifacts.map(({ sizeBytes }) => sizeBytes),
      ...mailFiles.map(({ bytes }) => bytes),
    ]);
    const total = artifacts.length + mailFiles.length;
    await this.#packFiles(artifacts, total);
    const mails = await this.#packMailbox(mailFiles, exportedAt, artifacts.length, total);
    this.#options.onProgress({ stage: "files", done: total, total });
    const chats = await this.#packChats();
    const actions = await this.#packActions(exportedAt);
    await this.#packLooks();
    const skills = await this.#packSkills(exportedAt);
    const phoneCalls = await this.#packPhoneCalls(exportedAt);
    const memory = await this.#packMemory();
    this.#options.onProgress({ stage: "finishing", done: 0, total: 1 });
    const left = this.#report.sections(this.#neverIncluded(chats));
    await this.#putText(DATA_PACK_LEFT_OUT, reportMarkdown(left, exportedAt));
    await this.#putText(
      DATA_PACK_READER,
      readerPage({
        exportedAt,
        chats: chats.read,
        files: this.#files,
        actions: actions.read,
        projects: actions.projects,
        owed: actions.owed,
        skills,
        phoneCalls,
        mails,
        memories: memory.memories,
        rules: memory.rules,
        left,
      }),
    );
    return {
      exportedAt,
      chatMessages: chats.messages,
      files: this.#files.length,
      actions: actions.read.length,
      memories: memory.memoryCount,
      rules: memory.ruleCount,
      withheld: this.#report.maskedCount,
      leftOut: this.#report.missingCount,
    };
  }

  async #assertRoom(sizes: readonly number[]): Promise<void> {
    const originals = sizes.reduce((total, size) => total + size, 0);
    const largest = sizes.reduce((most, size) => Math.max(most, size), 0);
    const database = (await stat(this.#options.databasePath)).size;
    const wanted = originals + largest + database / TEXT_PACKING_SHARE + DISK_RESERVE_BYTES;
    const free = await (this.#options.freeBytes ?? freeBytesOf)(this.#options.workDirectory);
    if (free < wanted) throw new Error(DATA_PACK_DISK_FULL);
  }

  async #put(name: string, source: PackSource, compress: boolean): Promise<number> {
    const { plainBytes } = await this.#zip.add({
      name: `${DATA_PACK_ROOT}/${name}`,
      expectedBytes: source.bytes,
      compress,
      content: source.read(),
    });
    return plainBytes;
  }

  #putText(name: string, text: string): Promise<number> {
    return this.#put(name, textSource(text), true);
  }

  async #putDirectory(directory: string, files: PortableFiles): Promise<void> {
    for (const name of [...files.keys()].sort())
      await this.#put(
        `${directory}/${name}`,
        memorySource(files.get(name) ?? new Uint8Array()),
        true,
      );
  }

  #shownName(name: string): string {
    const checked = checkString(name, this.#options.policy);
    return checked.kind === "withheld" ? "名字里有密码的文件" : checked.text;
  }

  async #packFiles(artifacts: readonly ArtifactRow[], total: number): Promise<void> {
    const anchorOf = answerAnchors(this.#database, this.#options.scope);
    const names = new UniquePaths();
    for (const [index, artifact] of artifacts.entries()) {
      this.#options.onProgress({ stage: "files", done: index, total });
      const scratch = path.join(this.#options.workDirectory, "file");
      const name = this.#shownName(lastPart(artifact.path));
      const uploadRef = uploadRefOf(artifact);
      if (uploadRef !== null) this.#knownUploads.add(uploadRef);
      try {
        const packed = await this.#packFile(artifact, name, names, scratch);
        if (packed === null) continue;
        if ("place" in packed) {
          if (uploadRef !== null) this.#uploads.set(uploadRef, packed);
          continue;
        }
        this.#files.push({
          name,
          path: packed.path,
          bytes: packed.bytes,
          image: BROWSER_IMAGES.has(extensionOf(packed.path)),
          at: artifact.createdAt,
        });
        if (uploadRef !== null) {
          this.#uploads.set(uploadRef, { path: packed.path });
          continue;
        }
        const messageId = anchorOf(artifact);
        if (messageId === null) continue;
        const beside = this.#generated.get(messageId) ?? [];
        beside.push({ name, bytes: packed.bytes, kind: artifact.kind, path: packed.path });
        this.#generated.set(messageId, beside);
      } catch (error) {
        this.#report.missing(name, `读的时候出错了（${stableCodeOf(error, "READ_FAILED")}）`);
      } finally {
        await rm(scratch, { force: true });
      }
    }
  }

  async #packLooks(): Promise<void> {
    const names = new UniquePaths();
    for (const look of listMadeLooks(this.#database, this.#options.scope)) {
      const name = lookPictureName(look);
      const stored = await this.#options.ports.readPayload(look.contentRef);
      if (stored === null) {
        this.#report.missing(name, "原图已经不在服务器上了");
        continue;
      }
      const path = names.take(DATA_PACK_DIRECTORIES.looks, name);
      const bytes = await this.#put(path, memorySource(stored.bytes), false);
      this.#files.push({ name, path, bytes, image: true, at: look.madeAt });
    }
  }

  async #packMailbox(
    files: readonly MailFileRow[],
    exportedAt: string,
    before: number,
    total: number,
  ): Promise<readonly PackReaderFiledEntry[]> {
    const { policy, ports, scope, onProgress } = this.#options;
    const directory = DATA_PACK_DIRECTORIES.mailbox;
    const names = new UniquePaths();
    let done = before;
    let hidden = 0;
    const shown = (text: string) => {
      const withoutLinks = hideMailLinks(text, "secrets").text;
      const checked = checkString(withoutLinks, policy);
      if (withoutLinks !== text || checked.kind !== "clean") hidden += 1;
      return checked.kind === "withheld" ? WITHHELD_PLACEHOLDER : checked.text;
    };
    const mails: PackedMail[] = [];
    for (const { contentRef, ...row } of listMails(this.#database, scope)) {
      const attached = files.filter(({ mailId }) => mailId === row.id);
      const stored = await ports.readPayload(contentRef);
      if (stored === null) {
        this.#report.missing(
          `${row.receivedAt.slice(0, 10)} 的一封信`,
          "原件已经不在服务器上了，连同它的附件都没放",
        );
        done += attached.length;
        continue;
      }
      const content = parseStoredMail(stored.bytes);
      const packed: { name: string; path: string | null }[] = [];
      for (const file of attached) {
        onProgress({ stage: "files", done, total });
        packed.push(
          await this.#packMailFile(
            file,
            this.#shownName(content.files[file.position - 1]?.filename ?? ""),
            content.files[file.position - 1]?.mimeType ?? "",
            `${directory}/附件/${row.receivedAt.slice(0, 7)}`,
            names,
          ),
        );
        done += 1;
      }
      mails.push({
        ...row,
        from: shown(content.from),
        fromAddress: content.fromAddress,
        to: content.to,
        cc: content.cc,
        subject: shown(content.subject),
        text: content.text === null ? null : shown(content.text),
        truncated: content.truncated,
        files: packed,
      });
    }
    await this.#putText(
      `${directory}/data/mails.jsonl`,
      mails.map((mail) => `${JSON.stringify(mail)}\n`).join(""),
    );
    await this.#putText(
      `${directory}/信.md`,
      mailsMarkdown(mails, exportedAt, (target) =>
        path.posix.relative(directory, target).split("/").map(encodeURIComponent).join("/"),
      ),
    );
    if (hidden > 0)
      this.#report.masked(
        `Himawari 邮箱里的 ${hidden} 处`,
        "密码、密钥和能直接登录的链接换成了占位符",
        hidden,
      );
    return mails.toReversed().map((mail) => ({
      title: mailTitle(mail),
      text: mailBody(mail),
      at: mail.receivedAt,
      note: `${mailDirection(mail)} · ${mailPeople(mail)}`,
      files: mail.files,
    }));
  }

  async #packMailFile(
    { contentRef }: MailFileRow,
    name: string,
    mediaType: string,
    directory: string,
    names: UniquePaths,
  ): Promise<{ name: string; path: string | null }> {
    const scratch = path.join(this.#options.workDirectory, "file");
    try {
      const payload = await this.#options.ports.readPayload(contentRef);
      if (payload === null) {
        this.#report.missing(name, "信里的附件，原件已经不在服务器上了");
        return { name, path: null };
      }
      const source = memorySource(payload.bytes);
      const packed = await this.#putChecked({
        shownName: name,
        name,
        source,
        mediaType,
        directory,
        names,
        scratch,
      });
      return { name, path: packed?.path ?? null };
    } catch (error) {
      this.#report.missing(name, `读的时候出错了（${stableCodeOf(error, "READ_FAILED")}）`);
      return { name, path: null };
    } finally {
      await rm(scratch, { force: true });
    }
  }

  async #packFile(
    artifact: ArtifactRow,
    shownName: string,
    names: UniquePaths,
    scratch: string,
  ): Promise<{ path: string; bytes: number } | { place: string } | null> {
    const original = await this.#original(artifact, scratch);
    if (original === null) {
      this.#report.missing(
        shownName,
        artifact.copyRef === null
          ? "太大，只存在 Himawari 的电脑里，那里也找不到了"
          : "原件已经不在服务器上了",
      );
      return null;
    }
    const { source, mediaType, extensions } = original;
    if (
      artifact.source === "upload" &&
      artifact.mediaType === "text/plain" &&
      source.bytes <= LEGACY_PLACE_MAXIMUM_BYTES
    ) {
      const place = legacySharedPlace(await textOf(source));
      if (place)
        return {
          place: `[位置：${place.address === null ? "" : `${place.address}，`}${place.latitude}, ${place.longitude}]`,
        };
    }
    const name =
      extensions !== null && !extensions.includes(extensionOf(shownName))
        ? `${shownName}${extensions[0] ?? ""}`
        : shownName;
    return this.#putChecked({
      shownName,
      name,
      source,
      mediaType,
      directory: `${DATA_PACK_DIRECTORIES.files}/${artifact.createdAt.slice(0, 7)}`,
      names,
      scratch,
    });
  }

  async #putChecked({
    shownName,
    name,
    source,
    mediaType,
    directory,
    names,
    scratch,
  }: {
    readonly shownName: string;
    readonly name: string;
    readonly source: PackSource;
    readonly mediaType: string;
    readonly directory: string;
    readonly names: UniquePaths;
    readonly scratch: string;
  }): Promise<{ path: string; bytes: number } | null> {
    const put = async (as: string, content: PackSource, compress: boolean) => {
      const target = names.take(directory, as);
      return { path: target, bytes: await this.#put(target, content, compress) };
    };
    if (isPicture(mediaType)) {
      this.#report.picture();
      return put(name, source, false);
    }
    const document = await this.#documentText(name, source, scratch);
    if (document.state === "text") {
      const checked = checkString(document.text, this.#options.policy);
      if (checked.kind === "clean")
        return put(name, source, !ALREADY_PACKED.has(extensionOf(name)));
      if (checked.kind === "withheld") {
        this.#report.missing(shownName, "里面有密码，遮不干净，整个没放");
        return null;
      }
      this.#report.masked(shownName, "放了一份遮好的文字版，原件没放");
      return put(`${name}.txt`, textSource(checked.text), true);
    }
    if (document.state === "unreadable") {
      this.#report.unchecked(shownName, `原样放进来了。${document.reason}`);
      return put(name, source, !ALREADY_PACKED.has(extensionOf(name)));
    }
    const checked = await checkText(source, this.#options.policy);
    switch (checked.kind) {
      case "clean":
        return put(name, source, true);
      case "masked":
        this.#report.masked(shownName, "放了一份遮好的，名字没变");
        return put(name, checked.source, true);
      case "withheld":
        this.#report.missing(shownName, "里面有密码，遮不干净，整个没放");
        return null;
      case "not_text":
        this.#report.unchecked(shownName, "原样放进来了。这种文件读不出文字。");
        return put(name, source, !ALREADY_PACKED.has(extensionOf(name)));
    }
  }

  async #original(
    artifact: ArtifactRow,
    scratch: string,
  ): Promise<{
    readonly source: PackSource;
    readonly mediaType: string;
    readonly extensions: readonly string[] | null;
  } | null> {
    if (artifact.copyRef === null) {
      const bytes = await this.#options.ports.copyFromComputer({
        paths:
          artifact.source === "upload"
            ? placedUploadPaths(artifact.threadId, artifact.path)
            : [artifact.path],
        expectedBytes: artifact.source === "upload" ? artifact.sizeBytes : null,
        target: scratch,
      });
      return bytes === null
        ? null
        : {
            source: fileSource(scratch, bytes),
            mediaType: artifact.mediaType,
            extensions: null,
          };
    }
    const payload = await this.#options.ports.readPayload(artifact.copyRef);
    if (payload === null) return null;
    if (payload.contentType !== IMAGE_CONTENT_TYPE)
      return {
        source: memorySource(payload.bytes),
        mediaType: artifact.mediaType,
        extensions: null,
      };
    const image = IMAGE_DATA_URL.exec(new TextDecoder().decode(payload.bytes));
    if (!image) return null;
    return {
      source: memorySource(Buffer.from(image[3] ?? "", "base64")),
      mediaType: image[1] ?? artifact.mediaType,
      extensions: IMAGE_EXTENSIONS[image[2] ?? ""] ?? null,
    };
  }

  async #documentText(name: string, source: PackSource, scratch: string): Promise<DocumentText> {
    if (!DOCUMENT_EXTENSIONS.has(extensionOf(name))) return { state: "not_a_document" };
    const onDisk = await stat(scratch).catch(() => null);
    if (!onDisk) await writeFile(scratch, source.read(), { mode: 0o600 });
    return this.#options.ports.documentText({ file: scratch, name });
  }

  async #packChats() {
    const { scope, policy, ports, now } = this.#options;
    const total = Number(
      this.#database
        .prepare("SELECT COUNT(*) FROM thread_messages WHERE owner_id = ? AND agent_id = ?")
        .pluck()
        .get(scope.ownerId, scope.agentId),
    );
    this.#options.onProgress({ stage: "chats", done: 0, total });
    let read = 0;
    const { files, manifest, threads } = await buildChatExport({
      database: this.#database,
      scope,
      migrationSequence: LATEST_MIGRATION_SEQUENCE,
      policy,
      now,
      protector: {
        unprotect: async (input) => {
          const text = await ports.protector.unprotect(input);
          read = Math.min(read + 1, total);
          this.#options.onProgress({ stage: "chats", done: read, total });
          return text;
        },
      },
      packedFiles: {
        chatDirectory: DATA_PACK_DIRECTORIES.chats,
        uploaded: (ref, name) => {
          if (!this.#knownUploads.has(ref)) {
            this.#knownUploads.add(ref);
            this.#report.missing(this.#shownName(name), "聊天里发过，原件没有存下来");
          }
          return this.#uploads.get(ref) ?? null;
        },
        generated: (messageId) => this.#generated.get(messageId) ?? [],
      },
    });
    await this.#putDirectory(DATA_PACK_DIRECTORIES.chats, files);
    const chats: PackReaderChat[] = threads
      .filter(({ messages }) => messages.length > 0)
      .map((thread) => ({
        title: thread.title?.text ?? "",
        at: thread.createdAt,
        messages: thread.messages.map((message) => ({
          role: message.role,
          at: message.committedAt,
          text: message.text,
          files: message.attachments.map((file) => ({ name: file.name, path: file.path ?? null })),
        })),
      }));
    if (manifest.withheld.texts > 0)
      this.#report.masked(
        `聊天里的 ${manifest.withheld.texts} 段话`,
        "密码和密钥换成了占位符",
        manifest.withheld.texts,
      );
    return {
      read: chats,
      messages: manifest.counts.messages,
      omitted: manifest.omitted,
    };
  }

  async #packActions(exportedAt: string) {
    const rows = listActions(this.#database, this.#options.scope);
    let masked = 0;
    const cleaned = (text: string) => {
      const checked = checkString(text, this.#options.policy);
      if (checked.kind !== "clean") masked += 1;
      return checked.kind === "withheld" ? WITHHELD_PLACEHOLDER : checked.text;
    };
    const shown = (text: string | null) => (text === null ? null : cleaned(text));
    const actions = rows.map((row) => ({
      id: row.id,
      at: row.createdAt,
      settledAt: row.settledAt,
      state: row.state,
      basis: row.basis,
      tool: row.tool,
      undoOf: row.undoOf,
      title: shown(row.title),
      detail: shown((JSON.parse(row.detail) as { readonly zh: string }).zh) ?? "",
      preview: shown(row.preview),
      reason: shown(row.reason),
    }));
    const read: PackReaderEntry[] = actions.toReversed().map((action) => ({
      title: action.title ?? action.detail,
      text: [
        action.title === null ? null : action.detail,
        action.preview,
        action.reason === null ? null : `为什么：${action.reason}`,
      ]
        .filter((text) => text !== null && text !== "")
        .join("\n"),
      at: action.at,
      note: ACTION_STATES[action.state] ?? action.state,
    }));
    const directory = DATA_PACK_DIRECTORIES.actions;
    await this.#putText(
      `${directory}/data/actions.jsonl`,
      actions.map((action) => `${JSON.stringify(action)}\n`).join(""),
    );
    await this.#putText(
      `${directory}/做过的事.md`,
      [
        "# Himawari 做过的事",
        "",
        `到 ${exportedAt} 为止，共 ${read.length} 件，新的在前。时间是世界时。`,
        "",
        ...read.flatMap((entry) => [
          `## ${entry.title.replace(/\s+/gu, " ")}`,
          "",
          `${entry.at?.slice(0, 16).replace("T", " ") ?? ""} · ${entry.note}`,
          "",
          ...(entry.text === "" ? [] : [entry.text, ""]),
        ]),
      ].join("\n"),
    );
    const reader = {
      shown: cleaned,
      read: async (ref: string) => {
        const stored = await this.#options.ports.readPayload(ref);
        return stored === null ? null : JSON.parse(new TextDecoder().decode(stored.bytes));
      },
      missing: (name: string) => this.#report.missing(name, "原件已经不在服务器上了"),
    };
    const projects = await listProjects(this.#database, this.#options.scope, reader);
    const owed = await listOwed(this.#database, this.#options.scope, reader);
    await this.#putText(
      `${directory}/data/projects.jsonl`,
      projects.map((project) => `${JSON.stringify(project)}\n`).join(""),
    );
    await this.#putText(`${directory}/项目.md`, projectsMarkdown(projects, exportedAt));
    await this.#putText(
      `${directory}/data/owed.jsonl`,
      owed.map((thing) => `${JSON.stringify(thing)}\n`).join(""),
    );
    await this.#putText(`${directory}/欠着的事.md`, owedMarkdown(owed, exportedAt));
    if (masked > 0)
      this.#report.masked(`做过的事里的 ${masked} 处`, "密码和密钥换成了占位符", masked);
    this.#options.onProgress({ stage: "actions", done: rows.length, total: rows.length });
    return {
      read,
      projects: projects.toReversed().map(
        (project): PackReaderEntry => ({
          title: project.name,
          text: projectText(project),
          at: project.createdAt,
          note: "",
        }),
      ),
      owed: owed.toReversed().map(
        (thing): PackReaderEntry => ({
          title: thing.what,
          text: owedText(thing),
          at: thing.createdAt,
          note: owedState(thing),
        }),
      ),
    };
  }

  async #packSkills(exportedAt: string): Promise<readonly PackReaderFiledEntry[]> {
    const { policy, ports, scope } = this.#options;
    const shown = (text: string) => {
      const checked = checkString(text, policy);
      return checked.kind === "withheld" ? WITHHELD_PLACEHOLDER : checked.text;
    };
    const names = new UniquePaths();
    const packed: PackReaderFiledEntry[] = [];
    const folders: { title: string; note: string; folder: string }[] = [];
    for (const { name, versions, currentVersion, enabled } of listSkills(this.#database, scope)) {
      const history = `${DATA_PACK_DIRECTORIES.skillHistory}/${name}`;
      const changes: Parameters<typeof skillHistoryMarkdown>[1][number][] = [];
      let title = name;
      for (const row of versions) {
        const current = row.version === currentVersion;
        const placed = await this.#placeSkill(name, row, {
          shownName: current ? `技能“${name}”` : `技能“${name}”的第 ${row.version} 版`,
          directory: current
            ? `${DATA_PACK_DIRECTORIES.skills}/${name}`
            : `${history}/第 ${row.version} 版`,
          names,
        });
        const evidence = await ports.readPayload(row.evidenceRef);
        const reason = evidence === null ? "" : shown(skillChangeReason(evidence.bytes));
        changes.push({ version: row.version, savedAt: row.savedAt, current, reason });
        if (!current || placed === null) continue;
        title = shown(placed.title);
        const entry = { title, note: skillState({ enabled }) };
        folders.push({ ...entry, folder: name });
        packed.push({
          ...entry,
          text: shown(placed.text),
          at: row.savedAt,
          files: placed.files,
        });
      }
      await this.#putText(`${history}/改动记录.md`, skillHistoryMarkdown(title, changes));
    }
    await this.#putText(
      `${DATA_PACK_DIRECTORIES.skills}/技能.md`,
      skillsMarkdown(folders, exportedAt),
    );
    return packed;
  }

  async #placeSkill(
    name: string,
    version: SkillVersionRow,
    place: {
      readonly shownName: string;
      readonly directory: string;
      readonly names: UniquePaths;
    },
  ) {
    const { ports } = this.#options;
    const stored = await ports.readPayload(version.contentRef);
    const opened =
      stored === null
        ? null
        : await ports.openSkill({ name, digest: version.digest, bytes: stored.bytes });
    if (opened === null) {
      this.#report.missing(
        place.shownName,
        stored === null ? "原件已经不在服务器上了" : "存着的内容和当初记下的对不上，没放",
      );
      return null;
    }
    const files: { name: string; path: string | null }[] = [];
    for (const file of opened.files) {
      const scratch = path.join(this.#options.workDirectory, "file");
      try {
        const put = await this.#putChecked({
          shownName: `${place.shownName}的 ${this.#shownName(file.path)}`,
          name: this.#shownName(lastPart(file.path)),
          source: memorySource(file.bytes),
          mediaType: "",
          directory: path.posix.dirname(`${place.directory}/${file.path}`),
          names: place.names,
          scratch,
        });
        files.push({ name: this.#shownName(file.path), path: put?.path ?? null });
      } finally {
        await rm(scratch, { force: true });
      }
    }
    return { title: opened.title, text: opened.text, files };
  }

  async #packPhoneCalls(exportedAt: string): Promise<readonly PackReaderEntry[]> {
    const { policy, ports, scope } = this.#options;
    let hidden = 0;
    const calls: PackedPhoneCall[] = [];
    for (const { contentRef, ...row } of listPhoneCalls(this.#database, scope)) {
      const stored = await ports.readPayload(contentRef);
      if (stored === null) {
        this.#report.missing(
          `${row.createdAt.slice(0, 10)} 的一通电话`,
          "通话文字已经不在服务器上了",
        );
        continue;
      }
      const shown = (value: unknown): unknown => {
        if (typeof value === "string") {
          const checked = checkString(value, policy);
          if (checked.kind !== "clean") hidden += 1;
          return checked.kind === "withheld" ? WITHHELD_PLACEHOLDER : checked.text;
        }
        if (Array.isArray(value)) return value.map(shown);
        if (value === null || typeof value !== "object") return value;
        return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shown(inner)]));
      };
      const papers = parsePhoneCallPapers(new TextDecoder().decode(stored.bytes));
      calls.push({ ...row, ...(shown(papers) as typeof papers) });
    }
    const directory = DATA_PACK_DIRECTORIES.actions;
    await this.#putText(
      `${directory}/data/phone-calls.jsonl`,
      calls.map((call) => `${JSON.stringify(call)}\n`).join(""),
    );
    await this.#putText(
      `${directory}/打过的电话.md`,
      phoneCallsMarkdown(calls, listShopsRefusingAi(this.#database, scope), exportedAt),
    );
    if (hidden > 0)
      this.#report.masked(`通话文字里的 ${hidden} 处`, "密码和密钥换成了占位符", hidden);
    return calls.toReversed().map((call) => ({
      title: phoneCallTitle(call),
      text: phoneCallText(call),
      at: call.createdAt,
      note: phoneCallNote(call),
    }));
  }

  async #packMemory() {
    const { scope, policy, ports, now, onProgress } = this.#options;
    const { files, manifest } = await buildPortableExport({
      database: this.#database,
      scope,
      migrationSequence: LATEST_MIGRATION_SEQUENCE,
      protector: ports.protector,
      policy,
      now,
      onProgress: (done, total) => onProgress({ stage: "memory", done, total }),
    });
    await this.#putDirectory(DATA_PACK_DIRECTORIES.memory, files);
    const lines = (name: string) =>
      new TextDecoder()
        .decode(files.get(name) ?? new Uint8Array())
        .split("\n")
        .filter((line) => line !== "");
    const memories: PackReaderEntry[] = lines("data/memories.jsonl")
      .map(
        (line) =>
          JSON.parse(line) as {
            readonly status: string;
            readonly updatedAt: string;
            readonly content: { readonly text: string };
          },
      )
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map((memory) => ({
        title: "",
        text: memory.content.text,
        at: memory.updatedAt,
        note: MEMORY_STATES[memory.status] ?? memory.status,
      }));
    const rules: PackReaderEntry[] = lines("RULES.md").flatMap((line) => {
      const rule = RULE_LINE.exec(line);
      return rule ? [{ title: "", text: rule[1] ?? "", at: null, note: "" }] : [];
    });
    const withheld =
      manifest.withheld.texts +
      (manifest.omitted.find(({ what }) => what === SHORT_TEXT_OMISSION_LABEL)?.count ?? 0);
    if (withheld > 0)
      this.#report.masked(`记忆和规则里的 ${withheld} 处`, "密码和密钥换成了占位符", withheld);
    return {
      memories,
      rules,
      memoryCount: manifest.counts.memories,
      ruleCount: manifest.counts.enforcedRules,
    };
  }

  #neverIncluded(chats: {
    readonly omitted: readonly { readonly what: string; readonly count: number | null }[];
  }): readonly PackReportItem[] {
    const omitted = (what: string) => chats.omitted.find((item) => item.what === what)?.count ?? 0;
    const deleted = omitted("正在删除或已删除的对话");
    const drafts = omitted("Himawari 自己想一想时开的对话");
    const versions = countEarlierVersions(this.#database, this.#options.scope);
    return [
      {
        name: "密码保险箱",
        reason: "里面的密码只有你的设备能解开，服务器上也读不出来，所以整个没放。",
      },
      ...(versions > 0
        ? [
            {
              name: `Himawari 做的文件的 ${versions} 个旧版本`,
              reason: "只放了每个文件最新的一版。",
            },
          ]
        : []),
      ...(drafts > 0
        ? [
            {
              name: `Himawari 干活时自己开的 ${drafts} 段对话`,
              reason: "是它干活的过程，不是和你的聊天；结果已经写在聊天里。",
            },
          ]
        : []),
      ...(deleted > 0 ? [{ name: `${deleted} 段你删掉的对话`, reason: "删掉的不再给出来。" }] : []),
      {
        name: "连着的应用里的东西",
        reason: "你自己的邮件、日历这些在你的账号里，这里只有 Himawari 聊到和记下的部分。",
      },
    ];
  }
}

export const DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  ".pdf",
  ".docx",
  ".odt",
  ".rtf",
  ".epub",
  ".xlsx",
  ".xlsm",
  ".pptx",
  ".doc",
  ".xls",
  ".ppt",
]);

const PLACED_NAME_TRIES = 20;

function placedUploadPaths(threadId: string, name: string): readonly string[] {
  const extension = path.posix.extname(name);
  const stem = extension === "" ? name : name.slice(0, -extension.length);
  return Array.from({ length: PLACED_NAME_TRIES }, (_, index) =>
    path.posix.join("uploads", threadId, index === 0 ? name : `${stem} (${index + 1})${extension}`),
  );
}

async function textOf(source: PackSource): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of source.read()) chunks.push(chunk);
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function buildDataPack(options: BuildDataPackOptions): Promise<DataPackSummary> {
  await mkdir(options.workDirectory, { recursive: true, mode: 0o700 });
  const exportedAt = options.now();
  const database = openReadOnlyDatabase(options.databasePath);
  try {
    const zip = await ZipFileWriter.create(options.target, { modifiedAt: exportedAt });
    try {
      const counted = await new DataPackBuild(options, database, zip).run(exportedAt);
      const { sizeBytes } = await zip.finish();
      return {
        ...counted,
        sizeBytes,
        sha256: await digestOf(fileSource(options.target, sizeBytes)),
      };
    } catch (error) {
      await zip.abandon().catch(() => undefined);
      await rm(options.target, { force: true });
      throw error;
    }
  } finally {
    database.close();
  }
}
