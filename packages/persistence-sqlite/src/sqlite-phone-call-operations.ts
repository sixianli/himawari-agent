import type {
  PhoneCallDirection,
  PhoneCallProgress,
  PhoneCallRecord,
  PhoneCallStorePort,
  PhoneCardRecord,
  PhoneSettings,
  PhoneShopRefusingAi,
  PhoneYen,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof PhoneCallStorePort> = Parameters<PhoneCallStorePort[TName]>[0];
type Scope = Input<"settings">;

interface CallRow {
  readonly id: string;
  readonly threadId: string | null;
  readonly direction: PhoneCallDirection;
  readonly contentRef: string;
  readonly callAt: string | null;
  readonly callingSince: string | null;
  readonly endedAt: string | null;
  readonly tries: number;
  readonly triesAllowed: number;
  readonly yenHundredths: number;
  readonly heldYenHundredths: number;
  readonly createdAt: string;
}

const MAX_LISTED = 1000;
const DIRECTIONS: readonly string[] = [
  "placed",
  "received",
] satisfies readonly PhoneCallDirection[];

const callColumns = `id, thread_id AS threadId, direction, content_ref AS contentRef,
  call_at AS callAt, calling_since AS callingSince, ended_at AS endedAt, tries,
  tries_allowed AS triesAllowed, yen_hundredths AS yenHundredths,
  held_yen_hundredths AS heldYenHundredths, created_at AS createdAt`;
const cardColumns = "id, content_ref AS contentRef, revision";
const refusalColumns = "number, shop, refused_at AS refusedAt";

function progress({ callAt, callingSince, endedAt }: CallRow): PhoneCallProgress {
  if (endedAt !== null) return Object.freeze({ kind: "over", endedAt });
  if (callingSince !== null) return Object.freeze({ kind: "calling", since: callingSince });
  return Object.freeze({ kind: "waiting", callAt: callAt as string });
}

function record(row: CallRow): PhoneCallRecord {
  return Object.freeze({
    id: row.id,
    threadId: row.threadId,
    direction: row.direction,
    contentRef: row.contentRef,
    progress: progress(row),
    tries: row.tries,
    triesAllowed: row.triesAllowed,
    yenHundredths: row.yenHundredths,
    heldYenHundredths: row.heldYenHundredths,
    createdAt: row.createdAt,
  });
}

export class SqlitePhoneCallOperations {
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

  readonly operations = {
    "phoneCalls.add": (payload: Input<"add">) => this.add(payload),
    "phoneCalls.read": (payload: Input<"read">) => this.read(payload),
    "phoneCalls.lastPlacedTo": (payload: Input<"lastPlacedTo">) => this.lastPlacedTo(payload),
    "phoneCalls.list": (payload: Input<"list">) => this.list(payload),
    "phoneCalls.listDue": (payload: Input<"listDue">) => this.listDue(payload),
    "phoneCalls.nextCallAt": (payload: Input<"nextCallAt">) => this.nextCallAt(payload),
    "phoneCalls.listRunning": (payload: Input<"listRunning">) => this.listRunning(payload),
    "phoneCalls.start": (payload: Input<"start">) => this.start(payload),
    "phoneCalls.tryAgainAt": (payload: Input<"tryAgainAt">) => this.tryAgainAt(payload),
    "phoneCalls.finish": (payload: Input<"finish">) => this.finish(payload),
    "phoneCalls.listUntold": (payload: Input<"listUntold">) => this.listUntold(payload),
    "phoneCalls.markTold": (payload: Input<"markTold">) => this.markTold(payload),
    "phoneCalls.yenHundredthsBetween": (payload: Input<"yenHundredthsBetween">) =>
      this.yenHundredthsBetween(payload),
    "phoneCalls.keepCard": (payload: Input<"keepCard">) => this.keepCard(payload),
    "phoneCalls.card": (payload: Input<"card">) => this.card(payload),
    "phoneCalls.changeCard": (payload: Input<"changeCard">) => this.changeCard(payload),
    "phoneCalls.dropCard": (payload: Input<"dropCard">) => this.dropCard(payload),
    "phoneCalls.listCardsAskedUntil": (payload: Input<"listCardsAskedUntil">) =>
      this.listCardsAskedUntil(payload),
    "phoneCalls.shopRefusedAi": (payload: Input<"shopRefusedAi">) => this.shopRefusedAi(payload),
    "phoneCalls.forgetRefusal": (payload: Input<"forgetRefusal">) => this.forgetRefusal(payload),
    "phoneCalls.refusal": (payload: Input<"refusal">) => this.refusal(payload),
    "phoneCalls.listRefusals": (payload: Input<"listRefusals">) => this.listRefusals(payload),
    "phoneCalls.settings": (payload: Scope) => this.settings(payload),
    "phoneCalls.setPaused": (payload: Input<"setPaused">) => this.setPaused(payload),
    "phoneCalls.setMostYenAMonth": (payload: Input<"setMostYenAMonth">) =>
      this.setMostYenAMonth(payload),
  };

  private invalid(message: string): never {
    return this.fail("PORT_INVALID_OPERATION", message);
  }

  private text(value: unknown, maximum: number, what: string): string {
    if (typeof value !== "string" || value.length < 1 || value.length > maximum)
      this.invalid(`Phone call ${what} is invalid`);
    return value;
  }

  private time(value: unknown): string {
    if (typeof value !== "string") return this.invalid("Phone call time is invalid");
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value)
      this.invalid("Phone call time is invalid");
    return value;
  }

  private whole(value: unknown, least: number, most: number, what: string): number {
    if (!Number.isInteger(value) || (value as number) < least || (value as number) > most)
      this.invalid(`Phone call ${what} is invalid`);
    return value as number;
  }

  private yen(value: unknown): number {
    return this.whole(value, 0, Number.MAX_SAFE_INTEGER, "yen");
  }

  private rows(sql: string, ...values: readonly unknown[]): readonly PhoneCallRecord[] {
    return Object.freeze((this.database.prepare(sql).all(...values) as CallRow[]).map(record));
  }

  private add(input: Input<"add">): PhoneCallRecord {
    this.assertDiskHeadroom();
    if (!DIRECTIONS.includes(input.direction)) this.invalid("Phone call direction is invalid");
    const waiting = input.progress.kind === "waiting" ? this.time(input.progress.callAt) : null;
    const calling = input.progress.kind === "calling" ? this.time(input.progress.since) : null;
    this.database
      .prepare(
        `INSERT INTO phone_calls (id, owner_id, agent_id, thread_id, direction, number, content_ref, tries,
           tries_allowed, yen_hundredths, held_yen_hundredths, call_at, calling_since, ended_at, told_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(
        this.text(input.id, 128, "id"),
        input.ownerId,
        input.agentId,
        input.threadId,
        input.direction,
        input.number === null ? null : this.text(input.number, 32, "number"),
        this.text(input.contentRef, 256, "content"),
        calling === null ? 0 : 1,
        this.whole(input.triesAllowed, 1, 100, "tries"),
        this.yen(input.heldYenHundredths),
        waiting,
        calling,
        this.time(input.now),
      );
    return this.read(input) ?? this.invalid("Phone call was not stored");
  }

  private read(input: Input<"read">): PhoneCallRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT ${callColumns} FROM phone_calls WHERE owner_id = ? AND agent_id = ? AND id = ?`,
      )
      .get(input.ownerId, input.agentId, this.text(input.id, 128, "id")) as CallRow | undefined;
    return row && record(row);
  }

  private lastPlacedTo(input: Input<"lastPlacedTo">): PhoneCallRecord | undefined {
    return this.rows(
      `SELECT ${callColumns} FROM phone_calls
       WHERE owner_id = ? AND agent_id = ? AND direction = 'placed' AND number = ?
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      input.ownerId,
      input.agentId,
      this.text(input.number, 32, "number"),
    )[0];
  }

  private list(input: Input<"list">): readonly PhoneCallRecord[] {
    const { before } = input;
    return this.rows(
      `SELECT ${callColumns} FROM phone_calls
       WHERE owner_id = ? AND agent_id = ? ${before ? "AND (created_at, id) < (?, ?)" : ""}
       ORDER BY created_at DESC, id DESC LIMIT ?`,
      input.ownerId,
      input.agentId,
      ...(before ? [this.time(before.createdAt), this.text(before.id, 128, "id")] : []),
      this.whole(input.limit, 1, MAX_LISTED, "limit"),
    );
  }

  private listDue(input: Input<"listDue">): readonly PhoneCallRecord[] {
    return this.rows(
      `SELECT ${callColumns} FROM phone_calls
       WHERE owner_id = ? AND agent_id = ? AND call_at IS NOT NULL AND call_at <= ?
       ORDER BY call_at, id LIMIT ?`,
      input.ownerId,
      input.agentId,
      this.time(input.now),
      this.whole(input.limit, 1, MAX_LISTED, "limit"),
    );
  }

  private nextCallAt(input: Input<"nextCallAt">): string | null {
    const row = this.database
      .prepare(
        `SELECT min(call_at) AS callAt FROM phone_calls
         WHERE owner_id = ? AND agent_id = ? AND call_at IS NOT NULL`,
      )
      .get(input.ownerId, input.agentId) as { readonly callAt: string | null };
    return row.callAt;
  }

  private listRunning(input: Input<"listRunning">): readonly PhoneCallRecord[] {
    return this.rows(
      `SELECT ${callColumns} FROM phone_calls
       WHERE owner_id = ? AND agent_id = ? AND calling_since IS NOT NULL ORDER BY calling_since, id`,
      input.ownerId,
      input.agentId,
    );
  }

  private start(input: Input<"start">): PhoneCallRecord | undefined {
    const { changes } = this.database
      .prepare(
        `UPDATE phone_calls SET call_at = NULL, calling_since = ?, tries = tries + 1
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND call_at IS NOT NULL
           AND tries < tries_allowed`,
      )
      .run(this.time(input.now), input.ownerId, input.agentId, this.text(input.id, 128, "id"));
    return changes === 1 ? this.read(input) : undefined;
  }

  private tryAgainAt(input: Input<"tryAgainAt">): PhoneCallRecord | undefined {
    const { changes } = this.database
      .prepare(
        `UPDATE phone_calls SET call_at = ?, calling_since = NULL, content_ref = ?,
           yen_hundredths = yen_hundredths + ?
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND calling_since IS NOT NULL
           AND tries < tries_allowed`,
      )
      .run(
        this.time(input.callAt),
        this.text(input.contentRef, 256, "content"),
        this.yen(input.yenHundredths),
        input.ownerId,
        input.agentId,
        this.text(input.id, 128, "id"),
      );
    return changes === 1 ? this.read(input) : undefined;
  }

  private finish(input: Input<"finish">): PhoneCallRecord | undefined {
    const { changes } = this.database
      .prepare(
        `UPDATE phone_calls SET call_at = NULL, calling_since = NULL, ended_at = ?, content_ref = ?,
           yen_hundredths = yen_hundredths + ?, held_yen_hundredths = 0
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND ended_at IS NULL`,
      )
      .run(
        this.time(input.now),
        this.text(input.contentRef, 256, "content"),
        this.yen(input.yenHundredths),
        input.ownerId,
        input.agentId,
        this.text(input.id, 128, "id"),
      );
    return changes === 1 ? this.read(input) : undefined;
  }

  private listUntold(input: Input<"listUntold">): readonly PhoneCallRecord[] {
    return this.rows(
      `SELECT ${callColumns} FROM phone_calls
       WHERE owner_id = ? AND agent_id = ? AND ended_at IS NOT NULL AND told_at IS NULL
       ORDER BY ended_at, id LIMIT ?`,
      input.ownerId,
      input.agentId,
      this.whole(input.limit, 1, MAX_LISTED, "limit"),
    );
  }

  private markTold(input: Input<"markTold">): void {
    this.database
      .prepare(
        `UPDATE phone_calls SET told_at = ?
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND ended_at IS NOT NULL AND told_at IS NULL`,
      )
      .run(this.time(input.now), input.ownerId, input.agentId, this.text(input.id, 128, "id"));
  }

  private yenHundredthsBetween(input: Input<"yenHundredthsBetween">): PhoneYen {
    const row = this.database
      .prepare(
        `SELECT coalesce(sum(yen_hundredths), 0) AS spentHundredths,
           coalesce(sum(held_yen_hundredths), 0) AS heldHundredths FROM phone_calls
         WHERE owner_id = ? AND agent_id = ?
           AND coalesce(ended_at, calling_since, call_at) >= ?
           AND coalesce(ended_at, calling_since, call_at) < ?`,
      )
      .get(input.ownerId, input.agentId, this.time(input.from), this.time(input.to)) as PhoneYen;
    return Object.freeze({ ...row });
  }

  private keepCard(input: Input<"keepCard">): PhoneCardRecord {
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO phone_call_cards (id, owner_id, agent_id, content_ref, revision, asked_until)
         VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT (id) DO NOTHING`,
      )
      .run(
        this.text(input.id, 128, "id"),
        input.ownerId,
        input.agentId,
        this.text(input.contentRef, 256, "content"),
        this.time(input.askedUntil),
      );
    return this.card(input) ?? this.invalid("Phone call card was not stored");
  }

  private card(input: Input<"card">): PhoneCardRecord | undefined {
    const row = this.database
      .prepare(
        `SELECT ${cardColumns} FROM phone_call_cards WHERE owner_id = ? AND agent_id = ? AND id = ?`,
      )
      .get(input.ownerId, input.agentId, this.text(input.id, 128, "id")) as
      | PhoneCardRecord
      | undefined;
    return row && Object.freeze({ ...row });
  }

  private changeCard(input: Input<"changeCard">): PhoneCardRecord | undefined {
    const { changes } = this.database
      .prepare(
        `UPDATE phone_call_cards SET content_ref = ?, revision = revision + 1
         WHERE owner_id = ? AND agent_id = ? AND id = ? AND revision = ?`,
      )
      .run(
        this.text(input.contentRef, 256, "content"),
        input.ownerId,
        input.agentId,
        this.text(input.id, 128, "id"),
        this.whole(input.revision, 1, Number.MAX_SAFE_INTEGER, "revision"),
      );
    return changes === 1 ? this.card(input) : undefined;
  }

  private dropCard(input: Input<"dropCard">): PhoneCardRecord | undefined {
    const row = this.database
      .prepare(
        `DELETE FROM phone_call_cards WHERE owner_id = ? AND agent_id = ? AND id = ?
         RETURNING ${cardColumns}`,
      )
      .get(input.ownerId, input.agentId, this.text(input.id, 128, "id")) as
      | PhoneCardRecord
      | undefined;
    return row && Object.freeze({ ...row });
  }

  private listCardsAskedUntil(input: Input<"listCardsAskedUntil">): readonly PhoneCardRecord[] {
    const rows = this.database
      .prepare(
        `SELECT ${cardColumns} FROM phone_call_cards
         WHERE owner_id = ? AND agent_id = ? AND asked_until < ? ORDER BY asked_until, id LIMIT ?`,
      )
      .all(
        input.ownerId,
        input.agentId,
        this.time(input.before),
        this.whole(input.limit, 1, MAX_LISTED, "limit"),
      ) as PhoneCardRecord[];
    return Object.freeze(rows.map((row) => Object.freeze({ ...row })));
  }

  private shopRefusedAi(input: Input<"shopRefusedAi">): void {
    this.assertDiskHeadroom();
    this.database
      .prepare(
        `INSERT INTO phone_shops_refusing_ai (owner_id, agent_id, number, shop, refused_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (owner_id, agent_id, number)
         DO UPDATE SET shop = excluded.shop, refused_at = excluded.refused_at`,
      )
      .run(
        input.ownerId,
        input.agentId,
        this.text(input.number, 32, "number"),
        this.text(input.shop, 240, "shop"),
        this.time(input.now),
      );
  }

  private forgetRefusal(input: Input<"forgetRefusal">): void {
    this.database
      .prepare(
        "DELETE FROM phone_shops_refusing_ai WHERE owner_id = ? AND agent_id = ? AND number = ?",
      )
      .run(input.ownerId, input.agentId, this.text(input.number, 32, "number"));
  }

  private refusal(input: Input<"refusal">): PhoneShopRefusingAi | undefined {
    const row = this.database
      .prepare(
        `SELECT ${refusalColumns} FROM phone_shops_refusing_ai
         WHERE owner_id = ? AND agent_id = ? AND number = ?`,
      )
      .get(input.ownerId, input.agentId, this.text(input.number, 32, "number")) as
      | PhoneShopRefusingAi
      | undefined;
    return row && Object.freeze({ ...row });
  }

  private listRefusals(input: Input<"listRefusals">): readonly PhoneShopRefusingAi[] {
    const rows = this.database
      .prepare(
        `SELECT ${refusalColumns} FROM phone_shops_refusing_ai
         WHERE owner_id = ? AND agent_id = ? ORDER BY refused_at DESC, number`,
      )
      .all(input.ownerId, input.agentId) as PhoneShopRefusingAi[];
    return Object.freeze(rows.map((row) => Object.freeze({ ...row })));
  }

  private settings(input: Scope): PhoneSettings {
    const row = this.database
      .prepare(
        `SELECT paused_at AS pausedAt, most_yen_a_month AS mostYenAMonth FROM phone_settings
         WHERE owner_id = ? AND agent_id = ?`,
      )
      .get(input.ownerId, input.agentId) as PhoneSettings | undefined;
    return Object.freeze(row ? { ...row } : { pausedAt: null, mostYenAMonth: null });
  }

  private setPaused(input: Input<"setPaused">): PhoneSettings {
    const pausedAt = input.paused ? this.time(input.now) : null;
    this.database
      .prepare(
        `INSERT INTO phone_settings (owner_id, agent_id, paused_at, most_yen_a_month)
         VALUES (?, ?, ?, NULL)
         ON CONFLICT (owner_id, agent_id) DO UPDATE SET paused_at =
           CASE WHEN excluded.paused_at IS NULL THEN NULL
             ELSE coalesce(paused_at, excluded.paused_at) END`,
      )
      .run(input.ownerId, input.agentId, pausedAt);
    return this.settings(input);
  }

  private setMostYenAMonth(input: Input<"setMostYenAMonth">): PhoneSettings {
    const most = input.mostYenAMonth === null ? null : this.yen(input.mostYenAMonth);
    this.database
      .prepare(
        `INSERT INTO phone_settings (owner_id, agent_id, paused_at, most_yen_a_month)
         VALUES (?, ?, NULL, ?)
         ON CONFLICT (owner_id, agent_id)
         DO UPDATE SET most_yen_a_month = excluded.most_yen_a_month`,
      )
      .run(input.ownerId, input.agentId, most);
    return this.settings(input);
  }
}
