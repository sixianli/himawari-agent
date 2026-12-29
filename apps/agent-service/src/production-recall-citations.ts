import {
  CONVERSATION_RECALL_USED_EVENT,
  type ContextConversationRecall,
  type ContextConversationRecallPort,
  citedRecalledTurns,
  highestClassification,
  type RecallCitation,
  type RecordTraceInput,
  type RuntimeRequest,
  splitRecallCitations,
  withoutPendingRecallCitation,
} from "@himawari-agent/application";

const RETAINED_RUNS = 200;

export interface AnsweredWithRecall {
  readonly runId: string;
  readonly said: { readonly text: string } | { readonly payloadRef: string };
  readonly reply: string;
  readonly passages: readonly { readonly text: string; readonly cited: boolean }[];
}

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > RETAINED_RUNS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

export class ProductionRecallCitations {
  readonly #recalled = new Map<string, ContextConversationRecall>();
  readonly #cited = new Map<string, readonly RecallCitation[]>();
  readonly #said = new Map<string, AnsweredWithRecall["said"]>();
  readonly #replies = new Map<string, string>();
  readonly #answered: ((answered: AnsweredWithRecall) => void) | undefined;
  readonly #record: (input: RecordTraceInput) => Promise<unknown>;

  constructor(
    record: (input: RecordTraceInput) => Promise<unknown>,
    answered?: (answered: AnsweredWithRecall) => void,
  ) {
    this.#record = record;
    this.#answered = answered;
  }

  conversations(port: ContextConversationRecallPort): ContextConversationRecallPort {
    return {
      find: async (request) => {
        this.#recalled.delete(request.runId);
        const found = await port.find(request);
        return (
          found && {
            ...found,
            attach: async (needed, complete) => {
              const recalled = await found.attach(needed, complete);
              if (recalled && recalled.turns.length > 0) {
                remember(this.#recalled, request.runId, recalled);
                remember(
                  this.#said,
                  request.runId,
                  request.queryText === undefined
                    ? { payloadRef: request.queryRef }
                    : { text: request.queryText },
                );
              }
              return recalled;
            },
          }
        );
      },
    };
  }

  finalAnswer(runId: string, text: string): string {
    const { answer, cited } = splitRecallCitations(text);
    if (this.#recalled.has(runId)) remember(this.#replies, runId, answer);
    if (cited.length > 0) remember(this.#cited, runId, cited);
    else this.#cited.delete(runId);
    return answer;
  }

  liveText(text: string): string {
    return withoutPendingRecallCitation(text);
  }

  stoppedAnswer(text: string): string {
    return splitRecallCitations(withoutPendingRecallCitation(text)).answer;
  }

  async recordUsed(
    request: Pick<
      RuntimeRequest,
      | "ownerId"
      | "agentId"
      | "sessionId"
      | "threadId"
      | "runId"
      | "correlationId"
      | "dataClassification"
    >,
  ): Promise<void> {
    const recalled = this.#recalled.get(request.runId);
    const cited = this.#cited.get(request.runId) ?? [];
    this.#recalled.delete(request.runId);
    this.#cited.delete(request.runId);
    const said = this.#said.get(request.runId);
    const reply = this.#replies.get(request.runId);
    this.#said.delete(request.runId);
    this.#replies.delete(request.runId);
    if (!recalled) return;
    const used = citedRecalledTurns(recalled.turns, cited);
    if (said && reply)
      this.#answered?.({
        runId: request.runId,
        said,
        reply,
        passages: recalled.turns.flatMap((turn) =>
          turn.text ? [{ text: turn.text, cited: used.includes(turn) }] : [],
        ),
      });
    if (used.length === 0) return;
    await this.#record({
      ownerId: request.ownerId,
      agentId: request.agentId,
      sessionId: request.sessionId,
      threadId: request.threadId,
      runId: request.runId,
      turnId: null,
      parentEventId: null,
      causationId: null,
      correlationId: request.correlationId,
      actorId: "agent-service",
      dataClassification: highestClassification(request.dataClassification, [
        recalled.dataClassification,
      ]),
      eventType: CONVERSATION_RECALL_USED_EVENT,
      payload: {
        turns: used.map(({ conversationId, sequence, day, startedAt, preview, files }) => ({
          conversationId,
          sequence,
          day,
          startedAt,
          preview,
          files: files ?? [],
        })),
      },
    });
  }
}
