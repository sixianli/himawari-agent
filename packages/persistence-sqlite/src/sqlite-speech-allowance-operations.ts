import type { SpeechAllowanceStorePort } from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof SpeechAllowanceStorePort> = Parameters<
  SpeechAllowanceStorePort[TName]
>[0];

const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/u;

export class SqliteSpeechAllowanceOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;

  constructor(database: Database.Database, fail: SqliteApplicationFailure) {
    this.database = database;
    this.fail = fail;
  }

  execute(operation: string, payload: unknown): unknown {
    switch (operation) {
      case "speechAllowance.spend":
        return this.spend(payload as Input<"spend">);
      case "speechAllowance.used":
        return this.used(payload as Input<"used">);
      default:
        return this.fail(
          "PORT_INVALID_OPERATION",
          `Unknown speech allowance operation ${operation}`,
        );
    }
  }

  private month(value: unknown): string {
    if (typeof value !== "string" || !MONTH.test(value))
      this.fail("PORT_INVALID_OPERATION", "Speech allowance month is invalid");
    return value as string;
  }

  private count(value: unknown, minimum: number): number {
    if (!Number.isSafeInteger(value) || (value as number) < minimum)
      this.fail("PORT_INVALID_OPERATION", "Speech allowance count is invalid");
    return value as number;
  }

  private spend(input: Input<"spend">): boolean {
    const month = this.month(input.month);
    const characters = this.count(input.characters, 1);
    const most = this.count(input.most, 0);
    return this.database
      .transaction(() => {
        if (this.used({ month }) + characters > most) return false;
        this.database
          .prepare(
            `INSERT INTO speech_months (month, billed_characters, updated_at) VALUES (?, ?, ?)
             ON CONFLICT (month) DO UPDATE SET
               billed_characters = billed_characters + excluded.billed_characters,
               updated_at = excluded.updated_at`,
          )
          .run(month, characters, input.now);
        return true;
      })
      .immediate();
  }

  private used(input: Input<"used">): number {
    const row = this.database
      .prepare("SELECT billed_characters AS used FROM speech_months WHERE month = ?")
      .get(this.month(input.month)) as { readonly used: number } | undefined;
    return row?.used ?? 0;
  }
}
