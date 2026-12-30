export interface StepWithoutResult {
  readonly id: string;
  readonly name: string;
  readonly askedAt: number;
}

interface SavedMessage {
  readonly role?: unknown;
  readonly stopReason?: unknown;
  readonly timestamp?: unknown;
  readonly content?: unknown;
  readonly toolCallId?: unknown;
  readonly isError?: unknown;
}

interface SavedPart {
  readonly type?: unknown;
  readonly id?: unknown;
  readonly name?: unknown;
  readonly text?: unknown;
}

function partsOf({ content }: SavedMessage): readonly SavedPart[] {
  return Array.isArray(content) ? (content as readonly SavedPart[]) : [];
}

export function stepsWithoutResult(messages: readonly unknown[]): readonly StepWithoutResult[] {
  const saved = messages as readonly SavedMessage[];
  const last = saved.findLastIndex(({ role }) => role === "assistant");
  const asked = saved[last];
  if (!asked || asked.stopReason === "error" || asked.stopReason === "aborted") return [];
  const answered = new Set(
    saved
      .slice(last + 1)
      .flatMap(({ role, toolCallId }) => (role === "toolResult" ? [toolCallId] : [])),
  );
  return partsOf(asked).flatMap(({ type, id, name }) =>
    type === "toolCall" &&
    typeof id === "string" &&
    typeof name === "string" &&
    typeof asked.timestamp === "number" &&
    !answered.has(id)
      ? [{ id, name, askedAt: asked.timestamp }]
      : [],
  );
}

export function resultsOf(
  steps: readonly StepWithoutResult[],
  messages: readonly unknown[],
): readonly string[] {
  const wanted = new Set<unknown>(steps.map(({ id }) => id));
  return (messages as readonly SavedMessage[]).flatMap((message) =>
    message.role === "toolResult" && message.isError !== true && wanted.has(message.toolCallId)
      ? partsOf(message).flatMap(({ type, text }) =>
          type === "text" && typeof text === "string" ? [text] : [],
        )
      : [],
  );
}
