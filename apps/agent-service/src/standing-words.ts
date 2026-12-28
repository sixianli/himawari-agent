import type {
  StandingRequestChange,
  StandingRequestConfirmation,
  StandingRequestQuestion,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import { INBOX_EVENT_MESSAGE_PREFIX } from "./context-external-content.js";
import { quotesPartOfSentence, quotesWholeSentences } from "./standing-request.js";

export const OWNER_MESSAGES_CHECKED = 6;
const MESSAGES_SCANNED = 200;

type ThreadPlace = Parameters<ThreadRepositoryPort["read"]>;

type Threads = Pick<ThreadRepositoryPort, "read" | "listMessages">;
type Scope = { readonly ownerId: ThreadPlace[0]; readonly agentId: ThreadPlace[1] };

async function sequenceAt(
  threads: Threads,
  { ownerId, agentId }: Scope,
  threadId: ThreadPlace[2],
  watermark: number,
  until: string,
): Promise<number> {
  let before = 0;
  let after = watermark + 1;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    const [message] = await threads.listMessages(ownerId, agentId, threadId, middle - 1, 1);
    if (message && message.sequence < after && message.committedAt <= until)
      before = message.sequence;
    else after = middle;
  }
  return before;
}

export async function recentMessages(
  threads: Threads,
  scope: Scope,
  threadId: string | null,
  until?: string,
) {
  if (threadId === null) return [];
  const id = threadId as ThreadPlace[2];
  const thread = await threads.read(scope.ownerId, scope.agentId, id);
  if (!thread) return [];
  const last =
    until === undefined
      ? thread.messageWatermark
      : await sequenceAt(threads, scope, id, thread.messageWatermark, until);
  const messages = await threads.listMessages(
    scope.ownerId,
    scope.agentId,
    id,
    Math.max(0, last - MESSAGES_SCANNED),
    MESSAGES_SCANNED,
  );
  return messages.filter(
    ({ status, sequence }) => status === "committed" && (until === undefined || sequence <= last),
  );
}

type RecentMessages = Awaited<ReturnType<typeof recentMessages>>;

export function ownerAndAgentMessages(messages: RecentMessages): RecentMessages {
  return messages.filter(
    ({ id, role, internal }) =>
      internal !== true &&
      !String(id).startsWith(INBOX_EVENT_MESSAGE_PREFIX) &&
      (role === "owner" || role === "agent"),
  );
}

export type StandingWordsProblem =
  | "quote_not_whole"
  | "quote_not_owner"
  | "not_confirmed"
  | "unanswered";

export interface StandingWords {
  readonly quote: string | null;
  readonly ownerMessage: string | null;
  readonly before: string | null;
}

export async function findStandingWords(input: {
  readonly messages: RecentMessages;
  readonly readText: (ref: string) => Promise<string | undefined>;
  readonly standingRequest:
    | ((question: StandingRequestQuestion) => Promise<StandingRequestConfirmation>)
    | undefined;
  readonly change: StandingRequestChange;
  readonly rule: string | null;
  readonly existing: string | null;
  readonly agreed: boolean;
  readonly quote: string;
  readonly external: boolean;
  readonly ownerChose: boolean;
}): Promise<StandingWords | StandingWordsProblem> {
  const visible = ownerAndAgentMessages(input.messages);
  const owners = visible.filter(({ role }) => role === "owner").slice(-OWNER_MESSAGES_CHECKED);
  let partly = false;
  for (const message of owners.reverse()) {
    const said = await input.readText(message.contentRef);
    if (said === undefined) continue;
    if (!quotesWholeSentences(said, input.quote)) {
      partly ||= quotesPartOfSentence(said, input.quote);
      continue;
    }
    const previous = visible[visible.indexOf(message) - 1];
    const before = previous?.role === "agent" ? previous : undefined;
    if (input.agreed && !before) continue;
    if (input.external && !input.ownerChose) {
      const answer =
        (await input.standingRequest?.({
          change: input.change,
          ownerMessage: said,
          quote: input.quote,
          himawariBefore: before ? ((await input.readText(before.contentRef)) ?? null) : null,
          rule: input.rule,
          existing: input.existing,
        })) ?? "unanswered";
      if (answer !== "confirmed") return answer;
    }
    return {
      quote: input.quote,
      ownerMessage: String(message.contentRef),
      before: before ? String(before.contentRef) : null,
    };
  }
  if (input.ownerChose) return { quote: null, ownerMessage: null, before: null };
  return partly ? "quote_not_whole" : "quote_not_owner";
}
