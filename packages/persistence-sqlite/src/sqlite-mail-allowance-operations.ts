import type { MailAllowanceStorePort } from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof MailAllowanceStorePort> = Parameters<
  MailAllowanceStorePort[TName]
>[0];

const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/u;

export class SqliteMailAllowanceOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;

  constructor(database: Database.Database, fail: SqliteApplicationFailure) {
    this.database = database;
    this.fail = fail;
  }

  execute(operation: string, payload: unknown): unknown {
    switch (operation) {
      case "mailAllowance.rememberFree":
        return this.rememberFree(payload as Input<"rememberFree">);
      case "mailAllowance.freeIn":
        return this.freeIn(payload as Input<"freeIn">);
      case "mailAllowance.reserve":
        return this.reserve(payload as Input<"reserve">);
      case "mailAllowance.used":
        return this.used(payload as Input<"used">);
      case "mailAllowance.release":
        return this.release(payload as Input<"release">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown mail allowance operation ${operation}`);
    }
  }

  private month(value: unknown): string {
    if (typeof value !== "string" || !MONTH.test(value))
      this.fail("PORT_INVALID_OPERATION", "Mail allowance month is invalid");
    return value as string;
  }

  private count(value: unknown, minimum: number): number {
    if (!Number.isSafeInteger(value) || (value as number) < minimum)
      this.fail("PORT_INVALID_OPERATION", "Mail allowance count is invalid");
    return value as number;
  }

  private rememberFree(input: Input<"rememberFree">): void {
    this.database
      .prepare(
        `INSERT INTO own_mail_months (month, free_mails, read_at) VALUES (?, ?, ?)
         ON CONFLICT (month) DO UPDATE SET free_mails = excluded.free_mails, read_at = excluded.read_at`,
      )
      .run(this.month(input.month), this.count(input.free, 0), input.now);
  }

  private freeIn(input: Input<"freeIn">): number | undefined {
    const row = this.database
      .prepare("SELECT free_mails AS free FROM own_mail_months WHERE month = ?")
      .get(this.month(input.month)) as { readonly free: number } | undefined;
    return row?.free;
  }

  private reserve(input: Input<"reserve">): boolean {
    const month = this.month(input.month);
    const mails = this.count(input.mails, 1);
    const free = this.count(input.free, 0);
    return this.database
      .transaction(() => {
        if (this.used({ month }) + mails > free) return false;
        this.database
          .prepare(
            `INSERT INTO own_mail_submissions (id, owner_id, agent_id, month, mails, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(input.id, input.ownerId, input.agentId, month, mails, input.now);
        return true;
      })
      .immediate();
  }

  private used(input: Input<"used">): number {
    const { used } = this.database
      .prepare("SELECT coalesce(sum(mails), 0) AS used FROM own_mail_submissions WHERE month = ?")
      .get(this.month(input.month)) as { readonly used: number };
    return used;
  }

  private release(input: Input<"release">): void {
    this.database.prepare("DELETE FROM own_mail_submissions WHERE id = ?").run(input.id);
  }
}
