import type { TraceEventId } from "../ports/common.js";
import type { RecordTraceInput, SessionTraceRecorder } from "./session-trace-recorder.js";

export class TraceLine {
  private written: Promise<unknown> = Promise.resolve();
  private readonly recorder: Pick<SessionTraceRecorder, "nextEventId" | "record">;
  private last: TraceEventId | null;
  private failure: { readonly error: unknown } | undefined;

  constructor(
    recorder: Pick<SessionTraceRecorder, "nextEventId" | "record">,
    last: TraceEventId | null,
  ) {
    this.recorder = recorder;
    this.last = last;
  }

  add(
    input: Omit<RecordTraceInput, "eventId" | "after" | "parentEventId" | "causationId">,
  ): TraceEventId {
    if (this.failure) throw this.failure.error;
    const eventId = this.recorder.nextEventId();
    this.written = this.recorder.record({
      ...input,
      eventId,
      parentEventId: this.last,
      causationId: this.last,
      after: this.written,
    });
    this.written.catch((error: unknown) => {
      this.failure ??= { error };
    });
    this.last = eventId;
    return eventId;
  }

  async stored(): Promise<void> {
    await this.written;
  }
}
