import type {
  StandingRequestChange,
  StandingRequestConfirmation,
  StandingRequestQuestion,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import { quotesPartOfSentence, quotesWholeSentences } from "./standing-request.js";

export const OWNER_MESSAGES_CHECKED = 6;
const MESSAGES_SCANNED = 200;

type ThreadPlace = Parameters<ThreadRepositoryPort["read"]>;

export async function recentMessages(
  threads: Pick<ThreadRepositoryPort, "read" | "listMessages">,
  { ownerId, agentId }: { readonly ownerId: ThreadPlace[0]; readonly agentId: ThreadPlace[1] },
  threadId: string | null,
) {
  if (threadId === null) return [];
  const id = threadId as ThreadPlace[2];
  const thread = await threads.read(ownerId, agentId, id);
  if (!thread) return [];
  const messages = await threads.listMessages(
    ownerId,
    agentId,
    id,
    Math.max(0, thread.messageWatermark - MESSAGES_SCANNED),
    MESSAGES_SCANNED,
  );
  return messages.filter(({ status }) => status === "committed");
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
  readonly messages: Awaited<ReturnType<typeof recentMessages>>;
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
  const visible = input.messages.filter(
    ({ role, internal }) => internal !== true && (role === "owner" || role === "agent"),
  );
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
