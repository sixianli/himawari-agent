import type { VoiceCallRecord, VoiceCallStorePort } from "@himawari-agent/application";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.ts";

type Input<Name extends keyof VoiceCallStorePort> = Parameters<VoiceCallStorePort[Name]>[0];

function validTime(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export class SqliteVoiceCallOperations {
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
      case "voiceCalls.asked":
        return this.asked(payload as Input<"asked">);
      case "voiceCalls.metered":
        return this.metered(payload as Input<"metered">);
      case "voiceCalls.ready":
        return this.ready(payload as Input<"ready">);
      case "voiceCalls.ended":
        return this.ended(payload as Input<"ended">);
      case "voiceCalls.endLeftOver":
        return this.endLeftOver(payload as Input<"endLeftOver">);
      case "voiceCalls.since":
        return this.since(payload as Input<"since">);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown voice call operation ${operation}`);
    }
  }

  private asked(input: Input<"asked">): Awaited<ReturnType<VoiceCallStorePort["asked"]>> {
    this.time(input.askedAt);
    this.assertDiskHeadroom();
    const { changes } = this.database
      .prepare(
        `INSERT INTO voice_calls (id, owner_id, agent_id, thread_id, asked_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      )
      .run(input.callId, input.ownerId, input.agentId, input.threadId, input.askedAt);
    if (changes === 1) return { fresh: true, endReason: null };
    const known = this.database
      .prepare(
        `SELECT end_reason AS endReason FROM voice_calls
         WHERE id = ? AND owner_id = ? AND agent_id = ?`,
      )
      .get(input.callId, input.ownerId, input.agentId) as
      | Pick<VoiceCallRecord, "endReason">
      | undefined;
    return { fresh: false, endReason: known?.endReason ?? null };
  }

  private metered(input: Input<"metered">): void {
    this.changed(
      input.callId,
      this.database
        .prepare(
          `UPDATE voice_calls SET metered_micros = ? WHERE id = ? AND owner_id = ? AND agent_id = ?`,
        )
        .run(input.meteredMicros, input.callId, input.ownerId, input.agentId).changes,
    );
  }

  private ready(input: Input<"ready">): void {
    this.time(input.readyAt);
    this.changed(
      input.callId,
      this.database
        .prepare(
          `UPDATE voice_calls SET ready_at = ?, hourly_micros = ?, idle_seconds = ?
           WHERE id = ? AND owner_id = ? AND agent_id = ?`,
        )
        .run(
          input.readyAt,
          input.hourlyMicros,
          input.idleSeconds,
          input.callId,
          input.ownerId,
          input.agentId,
        ).changes,
    );
  }

  private ended(input: Input<"ended">): void {
    this.time(input.endedAt);
    this.changed(
      input.callId,
      this.database
        .prepare(
          `UPDATE voice_calls SET ended_at = COALESCE(ended_at, ?), end_reason = COALESCE(end_reason, ?)
           WHERE id = ? AND owner_id = ? AND agent_id = ?`,
        )
        .run(input.endedAt, input.reason, input.callId, input.ownerId, input.agentId).changes,
    );
  }

  private endLeftOver(input: Input<"endLeftOver">): number {
    this.time(input.endedAt);
    return this.database
      .prepare(
        `UPDATE voice_calls SET ended_at = ?, end_reason = 'restarted'
         WHERE owner_id = ? AND agent_id = ? AND ended_at IS NULL`,
      )
      .run(input.endedAt, input.ownerId, input.agentId).changes;
  }

  private since(input: Input<"since">): readonly VoiceCallRecord[] {
    this.time(input.at);
    return this.database
      .prepare(
        `SELECT id AS callId, asked_at AS askedAt, metered_micros AS meteredMicros,
           ready_at AS readyAt, hourly_micros AS hourlyMicros, idle_seconds AS idleSeconds,
           ended_at AS endedAt, end_reason AS endReason
         FROM voice_calls WHERE owner_id = ? AND agent_id = ? AND asked_at >= ?
         ORDER BY asked_at, id`,
      )
      .all(input.ownerId, input.agentId, input.at) as VoiceCallRecord[];
  }

  private time(value: string): void {
    if (!validTime(value)) this.fail("PORT_INVALID_OPERATION", "Voice call time is invalid");
  }

  private changed(callId: string, changes: number): void {
    if (changes !== 1) this.fail("PORT_NOT_FOUND", "Voice call is missing", { callId });
  }
}
