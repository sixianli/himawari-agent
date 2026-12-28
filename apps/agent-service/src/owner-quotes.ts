import type {
  PayloadProtectorPort,
  PayloadRef,
  PayloadStorePort,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import { INBOX_EVENT_MESSAGE_PREFIX } from "./context-external-content.js";

const MESSAGES_PER_READ = 200;

type ThreadPlace = Parameters<ThreadRepositoryPort["read"]>;

export interface OwnerQuote {
  readonly text: string;
  readonly messageId: string;
  readonly runId: string | null;
  readonly saidAt: string;
}

export function messageText(contentType: string, text: string): string | undefined {
  if (contentType === "text/plain") return text;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === "string") return parsed;
    const inner =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)["text"]
        : undefined;
    return typeof inner === "string" ? inner : undefined;
  } catch {
    return text;
  }
}

export async function findOwnerQuotes(input: {
  readonly threads: Pick<ThreadRepositoryPort, "read" | "listMessages">;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
  readonly scope: { readonly ownerId: ThreadPlace[0]; readonly agentId: ThreadPlace[1] };
  readonly threadId: ThreadPlace[2];
  readonly wanted: readonly string[];
  readonly matches: (message: string, quote: string) => boolean;
}): Promise<ReadonlyMap<string, OwnerQuote>> {
  const { threads, payloads, protector, threadId, wanted, matches } = input;
  const { ownerId, agentId } = input.scope;
  const found = new Map<string, OwnerQuote>();
  const read = async (ref: string): Promise<string | undefined> => {
    const payload = await payloads.get(ref as PayloadRef);
    if (!payload) return undefined;
    const text = new TextDecoder("utf-8", { fatal: false }).decode(
      await protector.unprotect({ ownerId, agentId, payload }),
    );
    return messageText(payload.contentType, text);
  };
  let end = (await threads.read(ownerId, agentId, threadId))?.messageWatermark ?? 0;
  while (end > 0 && wanted.some((quote) => !found.has(quote))) {
    const start = Math.max(0, end - MESSAGES_PER_READ);
    const messages = await threads.listMessages(ownerId, agentId, threadId, start, end - start);
    for (const message of [...messages].reverse()) {
      if (
        message.role !== "owner" ||
        message.status !== "committed" ||
        message.internal ||
        message.id.startsWith(INBOX_EVENT_MESSAGE_PREFIX)
      )
        continue;
      const text = await read(message.contentRef);
      for (const quote of wanted)
        if (text !== undefined && !found.has(quote) && matches(text, quote))
          found.set(quote, {
            text: quote.trim(),
            messageId: message.id,
            runId: message.runId,
            saidAt: message.committedAt,
          });
    }
    end = start;
  }
  return found;
}
