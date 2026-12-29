import type {
  OwnMail,
  OwnMailAddress,
  OwnMailboxStorePort,
  OwnMailFile,
  OwnMailRead,
  OwnMailSender,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof OwnMailboxStorePort> = Parameters<OwnMailboxStorePort[TName]>[0];

const MAX_LISTED = 1000;
const MAX_ANSWERS = 100;
const MAX_FILES = 1000;
const DIGEST = /^[0-9a-f]{64}$/u;
const SENDERS: readonly string[] = [
  "owner",
  "site",
  "other",
  "himawari",
  "delivery",
] satisfies readonly OwnMailSender[];

const addressColumns = `address, site, closed_at AS closedAt, created_at AS createdAt,
  registration_started_at AS registrationStartedAt`;
const mailColumns = `m.id, m.address, a.site, m.sender, m.conversation, m.content_ref AS contentRef,
  m.bytes, m.received_at AS receivedAt`;
const mailTables = "own_mails m JOIN own_mail_addresses a ON a.address = m.address";

function valid(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export class SqliteOwnMailboxOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;
  private readonly assertDiskHeadroom: () => void;

  constructor(
    database: Database.Database,
    fail: SqliteApplicationFailure,
    assertDiskHeadroom: () => void,
  ) {
    this.database = database;
    this.fail = fail;
    this.assertDiskHeadroom = assertDiskHeadroom;
  }

  execute(operation: string, payload: unknown): unknown {
    switch (operation) {
      case "ownMailbox.addAddress":
        return this.addAddress(payload as Input<"addAddress">);
      case "ownMailbox.readAddress":
        return this.readAddress(payload as Input<"readAddress">);
      case "ownMailbox.listAddresses":
        return this.listAddresses(payload as Input<"listAddresses">);
      case "ownMailbox.setAddressClosed":
        return this.setAddressClosed(payload as Input<"setAddressClosed">);
      case "ownMailbox.startRegistration":
        return this.startRegistration(payload as Input<"startRegistration">);
      case "ownMailbox.pausedAt":
        return this.pausedAt(payload as Input<"pausedAt">);
      case "ownMailbox.setPaused":
        return this.setPaused(payload as Input<"setPaused">);
      case "ownMailbox.onBehalfOf":
        return this.onBehalfOf(payload as Input<"onBehalfOf">);
      case "ownMailbox.setOnBehalfOf":
        return this.setOnBehalfOf(payload as Input<"setOnBehalfOf">);
      case "ownMailbox.addMail":
        return this.addMail(payload as Input<"addMail">);
      case "ownMailbox.readMail":
        return this.readMail(payload as Input<"readMail">);
      case "ownMailbox.listMails":
        return this.listMails(payload as Input<"listMails">);
      case "ownMailbox.listConversation":
        return this.listConversation(payload as Input<"listConversation">);
      case "ownMailbox.listFiles":
        return this.listFiles(payload as Input<"listFiles">);
      case "ownMailbox.listUntold":
        return this.listUntold(payload as Input<"listUntold">);
      case "ownMailbox.markTold":
        return this.markTold(payload as Input<"markTold">);
      case "ownMailbox.markRead":
        return this.markRead(payload as Input<"markRead">);
      case "ownMailbox.listRead":
        return this.listRead(payload as Input<"listRead">);
      case "ownMailbox.listReadInRuns":
        return this.listReadInRuns(payload as Input<"listReadInRuns">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown mailbox operation ${operation}`);
    }
  }

  private invalid(message: string): never {
    return this.fail("PORT_INVALID_OPERATION", message);
  }

  private text(value: unknown, maximum: number, what: string): string {
    if (typeof value !== "string" || value.length < 1 || value.length > maximum)
      this.invalid(`Mailbox ${what} is invalid`);
    return value;
  }

  private time(value: unknown): string {
    if (!valid(value)) this.invalid("Mailbox time is invalid");
    return value;
  }

  private limit(value: unknown): number {
    if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_LISTED)
      this.invalid("Mailbox limit is invalid");
    return value as number;
  }

  private digest(value: unknown, what: string): string {
    if (typeof value !== "string" || !DIGEST.test(value))
      this.invalid(`Mailbox ${what} is invalid`);
    return value;
  }

  private addAddress(input: Input<"addAddress">): "added" | "already_yours" | "taken" {
    this.assertDiskHeadroom();
    const address = this.text(input.address, 320, "address");
    const site = input.site === null ? null : this.text(input.site, 253, "site");
    const now = this.time(input.now);
    return this.database.transaction(() => {
      const existing = this.database
        .prepare(
          "SELECT owner_id AS ownerId, agent_id AS agentId, site FROM own_mail_addresses WHERE address = ?",
        )
        .get(address) as
        | {
            readonly ownerId: string | null;
            readonly agentId: string | null;
            readonly site: string | null;
          }
        | undefined;
      if (existing)
        return existing.ownerId === input.ownerId &&
          existing.agentId === input.agentId &&
          existing.site === site
          ? "already_yours"
          : "taken";
      this.database
        .prepare(
          `INSERT INTO own_mail_addresses (address, owner_id, agent_id, site, closed_at, created_at)
           VALUES (?, ?, ?, ?, NULL, ?)`,
        )
        .run(address, input.ownerId, input.agentId, site, now);
      return "added";
    })();
  }

  private readAddress(input: Input<"readAddress">): OwnMailAddress | undefined {
    const row = this.database
      .prepare(
        `SELECT ${addressColumns} FROM own_mail_addresses
         WHERE address = ? AND owner_id = ? AND agent_id = ?`,
      )
      .get(this.text(input.address, 320, "address"), input.ownerId, input.agentId) as
      | OwnMailAddress
      | undefined;
    return row ? Object.freeze({ ...row }) : undefined;
  }

  private listAddresses(input: Input<"listAddresses">): readonly OwnMailAddress[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT ${addressColumns} FROM own_mail_addresses
             WHERE owner_id = ? AND agent_id = ? ORDER BY created_at DESC, address`,
          )
          .all(input.ownerId, input.agentId) as OwnMailAddress[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private setAddressClosed(input: Input<"setAddressClosed">): OwnMailAddress | undefined {
    const now = this.time(input.now);
    this.database
      .prepare(
        `UPDATE own_mail_addresses SET closed_at = CASE WHEN ? = 1 THEN coalesce(closed_at, ?) END
         WHERE address = ? AND owner_id = ? AND agent_id = ? AND site IS NOT NULL`,
      )
      .run(
        input.closed ? 1 : 0,
        now,
        this.text(input.address, 320, "address"),
        input.ownerId,
        input.agentId,
      );
    return this.readAddress(input);
  }

  private startRegistration(input: Input<"startRegistration">): void {
    this.database
      .prepare(
        `UPDATE own_mail_addresses SET registration_started_at = ?
         WHERE site = ? AND owner_id = ? AND agent_id = ?
           AND (registration_started_at IS NULL OR registration_started_at < ?)`,
      )
      .run(
        this.time(input.now),
        this.text(input.site, 253, "site"),
        input.ownerId,
        input.agentId,
        this.time(input.overBefore),
      );
  }

  private pausedAt(input: Input<"pausedAt">): string | null {
    const row = this.database
      .prepare(
        "SELECT paused_at AS pausedAt FROM own_mail_pauses WHERE owner_id = ? AND agent_id = ?",
      )
      .get(input.ownerId, input.agentId) as { readonly pausedAt: string } | undefined;
    return row?.pausedAt ?? null;
  }

  private setPaused(input: Input<"setPaused">): void {
    const now = this.time(input.now);
    if (input.paused)
      this.database
        .prepare(
          `INSERT INTO own_mail_pauses (owner_id, agent_id, paused_at) VALUES (?, ?, ?)
           ON CONFLICT (owner_id, agent_id) DO NOTHING`,
        )
        .run(input.ownerId, input.agentId, now);
    else
      this.database
        .prepare("DELETE FROM own_mail_pauses WHERE owner_id = ? AND agent_id = ?")
        .run(input.ownerId, input.agentId);
  }

  private onBehalfOf(input: Input<"onBehalfOf">): string | null {
    const row = this.database
      .prepare("SELECT name FROM own_mail_names WHERE owner_id = ? AND agent_id = ?")
      .get(input.ownerId, input.agentId) as { readonly name: string } | undefined;
    return row?.name ?? null;
  }

  private setOnBehalfOf(input: Input<"setOnBehalfOf">): void {
    const now = this.time(input.now);
    if (input.name === null)
      this.database
        .prepare("DELETE FROM own_mail_names WHERE owner_id = ? AND agent_id = ?")
        .run(input.ownerId, input.agentId);
    else
      this.database
        .prepare(
          `INSERT INTO own_mail_names (owner_id, agent_id, name, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (owner_id, agent_id)
           DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at`,
        )
        .run(input.ownerId, input.agentId, this.text(input.name, 240, "name"), now);
  }

  private addMail(input: Input<"addMail">): {
    readonly outcome: "stored" | "duplicate";
    readonly mail: OwnMail;
  } {
    this.assertDiskHeadroom();
    const id = this.text(input.id, 128, "mail id");
    const address = this.text(input.address, 320, "address");
    const identity = this.digest(input.identity, "identity");
    const messageKey =
      input.messageKey === null ? null : this.digest(input.messageKey, "message key");
    const contentRef = this.text(input.contentRef, 256, "content");
    const receivedAt = this.time(input.receivedAt);
    if (!SENDERS.includes(input.sender)) this.invalid("Mailbox sender is invalid");
    if (input.answers.length > MAX_ANSWERS) this.invalid("Mailbox answers are too many");
    if (input.files.length > MAX_FILES) this.invalid("Mailbox files are too many");
    const answers = input.answers.map((answer) => this.digest(answer, "answer"));
    return this.database.transaction(() => {
      const existing = this.database
        .prepare(
          `SELECT id FROM own_mails WHERE owner_id = ? AND agent_id = ? AND address = ?
             AND sender = ? AND identity = ?`,
        )
        .get(input.ownerId, input.agentId, address, input.sender, identity) as
        | { readonly id: string }
        | undefined;
      if (existing)
        return { outcome: "duplicate" as const, mail: this.required(input, existing.id) };
      if (!this.readAddress({ ...input, address })) this.invalid("Mailbox address is not yours");
      const answered = this.database
        .prepare(
          `SELECT conversation FROM own_mails WHERE owner_id = ? AND agent_id = ?
             AND message_key IN (SELECT value FROM json_each(?))
           ORDER BY received_at DESC, id DESC LIMIT 1`,
        )
        .get(input.ownerId, input.agentId, JSON.stringify(answers)) as
        | { readonly conversation: string }
        | undefined;
      this.database
        .prepare(
          `INSERT INTO own_mails (id, owner_id, agent_id, address, sender, conversation, message_key,
             identity, content_ref, bytes, received_at, told_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.ownerId,
          input.agentId,
          address,
          input.sender,
          answered?.conversation ?? id,
          messageKey,
          identity,
          contentRef,
          input.bytes,
          receivedAt,
          input.told ? receivedAt : null,
        );
      const file = this.database.prepare(
        "INSERT INTO own_mail_files (mail_id, position, content_ref, bytes) VALUES (?, ?, ?, ?)",
      );
      input.files.forEach((entry, index) => {
        file.run(id, index + 1, this.text(entry.contentRef, 256, "file"), entry.bytes);
      });
      return { outcome: "stored" as const, mail: this.required(input, id) };
    })();
  }

  private required(scope: { readonly ownerId: string; readonly agentId: string }, id: string) {
    const mail = this.fetch(scope, id);
    if (!mail) return this.invalid("Mail was not stored");
    return mail;
  }

  private fetch(
    scope: { readonly ownerId: string; readonly agentId: string },
    id: string,
  ): OwnMail | undefined {
    const row = this.database
      .prepare(
        `SELECT ${mailColumns} FROM ${mailTables}
         WHERE m.owner_id = ? AND m.agent_id = ? AND m.id = ?`,
      )
      .get(scope.ownerId, scope.agentId, id) as OwnMail | undefined;
    return row ? Object.freeze({ ...row }) : undefined;
  }

  private rows(sql: string, ...values: readonly unknown[]): readonly OwnMail[] {
    return Object.freeze(
      (this.database.prepare(sql).all(...values) as OwnMail[]).map((row) =>
        Object.freeze({ ...row }),
      ),
    );
  }

  private readMail(input: Input<"readMail">): OwnMail | undefined {
    return this.fetch(input, this.text(input.id, 128, "mail id"));
  }

  private listMails(input: Input<"listMails">): readonly OwnMail[] {
    const direction =
      input.direction === "both"
        ? ""
        : `AND m.sender ${input.direction === "sent" ? "=" : "<>"} 'himawari'`;
    const before = input.before;
    return this.rows(
      `SELECT ${mailColumns} FROM ${mailTables}
       WHERE m.owner_id = ? AND m.agent_id = ? ${direction}
         ${before ? "AND (m.received_at, m.id) < (?, ?)" : ""}
       ORDER BY m.received_at DESC, m.id DESC LIMIT ?`,
      input.ownerId,
      input.agentId,
      ...(before ? [this.time(before.receivedAt), this.text(before.id, 128, "mail id")] : []),
      this.limit(input.limit),
    );
  }

  private listConversation(input: Input<"listConversation">): readonly OwnMail[] {
    return this.rows(
      `SELECT ${mailColumns} FROM ${mailTables}
       WHERE m.owner_id = ? AND m.agent_id = ? AND m.conversation = ?
       ORDER BY m.received_at DESC, m.id DESC LIMIT ?`,
      input.ownerId,
      input.agentId,
      this.text(input.conversation, 128, "conversation"),
      this.limit(input.limit),
    );
  }

  private listFiles(input: Input<"listFiles">): readonly OwnMailFile[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT f.position, f.content_ref AS contentRef, f.bytes
             FROM own_mail_files f JOIN own_mails m ON m.id = f.mail_id
             WHERE m.owner_id = ? AND m.agent_id = ? AND m.id = ? ORDER BY f.position`,
          )
          .all(
            input.ownerId,
            input.agentId,
            this.text(input.mailId, 128, "mail id"),
          ) as OwnMailFile[]
      ).map((row) => Object.freeze({ ...row })),
    );
  }

  private listUntold(input: Input<"listUntold">): readonly OwnMail[] {
    return this.rows(
      `SELECT ${mailColumns} FROM ${mailTables}
       WHERE m.owner_id = ? AND m.agent_id = ? AND m.told_at IS NULL
       ORDER BY m.received_at, m.id LIMIT ?`,
      input.ownerId,
      input.agentId,
      this.limit(input.limit),
    );
  }

  private markTold(input: Input<"markTold">): void {
    this.database
      .prepare(
        `UPDATE own_mails SET told_at = ?
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND told_at IS NULL`,
      )
      .run(this.time(input.now), input.ownerId, input.agentId, this.text(input.id, 128, "mail id"));
  }

  private ids(value: readonly string[]): string {
    if (value.length > MAX_LISTED) this.invalid("Mailbox mail ids are too many");
    return JSON.stringify(value.map((id) => this.text(id, 128, "mail id")));
  }

  private markRead(input: Input<"markRead">): void {
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO own_mail_reads (mail_id, run_id, read_at)
         SELECT id, ?, ? FROM own_mails
         WHERE owner_id = ? AND agent_id = ? AND id IN (SELECT value FROM json_each(?))
         ON CONFLICT (mail_id, run_id) DO NOTHING`,
      )
      .run(
        this.text(input.runId, 256, "run id"),
        this.time(input.now),
        input.ownerId,
        input.agentId,
        this.ids(input.ids),
      );
  }

  private listRead(input: Input<"listRead">): readonly string[] {
    return Object.freeze(
      (
        this.database
          .prepare(
            `SELECT r.mail_id AS id FROM own_mail_reads r JOIN own_mails m ON m.id = r.mail_id
             WHERE m.owner_id = ? AND m.agent_id = ? AND r.run_id = ?
               AND r.mail_id IN (SELECT value FROM json_each(?)) ORDER BY r.mail_id`,
          )
          .all(
            input.ownerId,
            input.agentId,
            this.text(input.runId, 256, "run id"),
            this.ids(input.ids),
          ) as { readonly id: string }[]
      ).map(({ id }) => id),
    );
  }

  private listReadInRuns(input: Input<"listReadInRuns">): readonly OwnMailRead[] {
    if (input.runIds.length > MAX_LISTED) this.invalid("Mailbox run ids are too many");
    const runIds = JSON.stringify(input.runIds.map((id) => this.text(id, 256, "run id")));
    return Object.freeze(
      this.database
        .prepare(
          `SELECT r.run_id AS runId, m.id AS mailId, m.sender AS sender
           FROM own_mail_reads r JOIN own_mails m ON m.id = r.mail_id
           WHERE m.owner_id = ? AND m.agent_id = ?
             AND r.run_id IN (SELECT value FROM json_each(?))
           ORDER BY r.run_id, m.received_at, m.id`,
        )
        .all(input.ownerId, input.agentId, runIds) as unknown as OwnMailRead[],
    );
  }
}
