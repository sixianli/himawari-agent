import type { AgentId, MessageId, OwnerId } from "@himawari-agent/domain";
import type { DataClassification, ThreadRepositoryPort } from "../ports/index.js";

export interface CallOwnerNotes {
  readonly alsoHeard: readonly string[];
  readonly frontClaimed: string | null;
  readonly seen: string | null;
}

export interface CallTalk {
  readonly role: "owner" | "agent";
  readonly text: string;
}

export interface OwnerMessageCallParts {
  readonly notes: CallOwnerNotes | null;
  readonly talkBefore: readonly CallTalk[];
  readonly classifications: readonly DataClassification[];
}

export type CallSpeechReader = Pick<ThreadRepositoryPort, "readCallSpeech" | "readCallTalkBefore">;

export function encodeCallOwnerNotes(notes: CallOwnerNotes): string | null {
  return notes.alsoHeard.length === 0 && notes.frontClaimed === null && notes.seen === null
    ? null
    : JSON.stringify(notes);
}

export function decodeCallOwnerNotes(text: string): CallOwnerNotes {
  const stored = JSON.parse(text) as Partial<Record<keyof CallOwnerNotes, unknown>>;
  const { alsoHeard, frontClaimed, seen = null } = stored;
  if (
    !Array.isArray(alsoHeard) ||
    alsoHeard.some((heard) => typeof heard !== "string") ||
    (frontClaimed !== null && typeof frontClaimed !== "string") ||
    (seen !== null && typeof seen !== "string")
  )
    throw new Error("CALL_OWNER_NOTES_INVALID");
  return { alsoHeard: alsoHeard as string[], frontClaimed, seen };
}

export async function readOwnerMessageCallParts(input: {
  readonly reader: CallSpeechReader;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly messageIds: readonly string[];
  readonly readText: (ref: string) => Promise<string>;
}): Promise<ReadonlyMap<string, OwnerMessageCallParts>> {
  const { reader, ownerId, agentId, readText } = input;
  const messageIds = input.messageIds as readonly MessageId[];
  const speech = new Map<string, string>();
  for (const { messageId, notesRef, cut } of await reader.readCallSpeech({
    ownerId,
    agentId,
    messageIds,
  }))
    if (notesRef !== null && !cut) speech.set(messageId, notesRef);
  const parts = new Map<string, OwnerMessageCallParts>();
  for (const messageId of messageIds) {
    const notesRef = speech.get(messageId);
    const lines = await reader.readCallTalkBefore({ ownerId, agentId, messageId });
    if (notesRef === undefined && lines.length === 0) continue;
    const talkBefore: CallTalk[] = [];
    for (const { role, contentRef } of lines)
      talkBefore.push({ role, text: await readText(contentRef) });
    parts.set(messageId, {
      notes: notesRef === undefined ? null : decodeCallOwnerNotes(await readText(notesRef)),
      talkBefore,
      classifications: lines.map(({ dataClassification }) => dataClassification),
    });
  }
  return parts;
}
