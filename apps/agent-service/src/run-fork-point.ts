import type {
  ConversationHead,
  ConversationListItem,
  PayloadRef,
  RunPayloadArtifactPort,
} from "@himawari-agent/application";
import type { RunId } from "@himawari-agent/domain";

type Message = {
  readonly role?: unknown;
  readonly content?: unknown;
  readonly toolCallId?: unknown;
};

function toolCallIds(message: Message): readonly string[] {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return [];
  return message.content.flatMap((part: { type?: unknown; id?: unknown }) =>
    part.type === "toolCall" && typeof part.id === "string" ? [part.id] : [],
  );
}

async function lengthWithoutOpenCalls(
  items: readonly ConversationListItem[],
  read: (ref: PayloadRef) => Promise<string | undefined>,
): Promise<number> {
  const answered = new Set<unknown>();
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const text = await read((items[index] as ConversationListItem).payloadRef);
    if (text === undefined) throw new Error("RUN_FORK_HISTORY_UNAVAILABLE");
    const message = JSON.parse(text) as Message;
    if (message.role === "toolResult") answered.add(message.toolCallId);
    const calls = toolCallIds(message);
    if (calls.length > 0) return calls.every((id) => answered.has(id)) ? items.length : index;
  }
  return items.length;
}

export async function runForkPoint(input: {
  readonly runId: string;
  readonly artifacts: Pick<RunPayloadArtifactPort, "conversationHead" | "readConversation">;
  readonly read: (ref: PayloadRef) => Promise<string | undefined>;
}): Promise<ConversationHead> {
  const head = await input.artifacts.conversationHead(input.runId as RunId);
  if (!head) throw new Error("RUN_FORK_HISTORY_UNAVAILABLE");
  const { items } = await input.artifacts.readConversation(head);
  const { runId, segmentId, dataClassification } = head;
  return {
    runId,
    segmentId,
    dataClassification,
    length: await lengthWithoutOpenCalls(items, input.read),
  };
}
