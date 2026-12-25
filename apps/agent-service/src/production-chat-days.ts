import {
  ApplicationPortError,
  CHAT_DELETION_ERROR_CODES,
  type ChatDeletionScope,
  type ChatDeletionStorePort,
  type ChatRoundStart,
  type ClockPort,
  type OwnerTimeZoneReader,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";

export interface ChosenRounds {
  readonly threadId: string | null;
  readonly messageIds: readonly string[];
  readonly days: {
    readonly dates: readonly string[];
    readonly timeZone: string;
    readonly until: string;
  } | null;
}

interface ChatDay {
  readonly date: string;
  readonly rounds: number;
  readonly messageIds: readonly string[];
}

export function chatDays(rounds: readonly ChatRoundStart[], timeZone: string): readonly ChatDay[] {
  const local = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const dated = rounds.map((round) => ({ ...round, date: local.format(new Date(round.saidAt)) }));
  const shown = [...new Set(dated.filter(({ seen }) => seen).map(({ date }) => date))].sort();
  const days = new Map(shown.map((date) => [date, { rounds: 0, messageIds: [] as string[] }]));
  for (const { date, messageId, seen } of dated) {
    const day = days.get(shown.findLast((candidate) => candidate <= date) ?? shown[0] ?? "");
    if (day === undefined) continue;
    day.messageIds.push(messageId);
    if (seen) day.rounds += 1;
  }
  return [...days].map(([date, day]) => ({ date, ...day }));
}

export interface ProductionChatDaysOptions {
  readonly configuration: ChatDeletionScope;
  readonly store: Pick<ChatDeletionStorePort, "rounds" | "present">;
  readonly timeZone: Pick<OwnerTimeZoneReader, "current">;
  readonly clock: ClockPort;
}

export class ProductionChatDays {
  readonly #options: ProductionChatDaysOptions;

  constructor(options: ProductionChatDaysOptions) {
    this.#options = options;
  }

  async list() {
    const generatedAt = this.#options.clock.now();
    const timeZone = this.#options.timeZone.current();
    const days = chatDays(await this.#rounds(generatedAt), timeZone);
    return {
      days: days.map(({ date, rounds }) => ({ date, rounds })).reverse(),
      timeZone,
      generatedAt,
    };
  }

  async chosen({ messageIds, days }: ChosenRounds): Promise<readonly string[]> {
    if (days === null) return messageIds;
    const wanted = new Set(days.dates);
    const found = chatDays(await this.#rounds(days.until), days.timeZone).filter(({ date }) =>
      wanted.has(date),
    );
    if (found.length !== wanted.size)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_FOUND,
        CHAT_DELETION_ERROR_CODES.NOT_FOUND,
      );
    return [...new Set([...found.flatMap((day) => day.messageIds), ...messageIds])];
  }

  async remaining(selection: ChosenRounds): Promise<ChosenRounds | null> {
    const { ownerId, agentId } = this.#options.configuration;
    const present = new Set(
      selection.messageIds.length === 0
        ? []
        : await this.#options.store.present({
            ownerId,
            agentId,
            messageIds: selection.messageIds,
          }),
    );
    const messageIds = selection.messageIds.filter((id) => present.has(id));
    const chosen = selection.days;
    const left =
      chosen === null
        ? []
        : chatDays(await this.#rounds(chosen.until), chosen.timeZone).map(({ date }) => date);
    const dates = chosen === null ? [] : chosen.dates.filter((date) => left.includes(date));
    if (messageIds.length + dates.length === 0) return null;
    return {
      threadId: selection.threadId,
      messageIds,
      days: chosen === null || dates.length === 0 ? null : { ...chosen, dates },
    };
  }

  #rounds(until: string): Promise<readonly ChatRoundStart[]> {
    const { ownerId, agentId } = this.#options.configuration;
    return this.#options.store.rounds({ ownerId, agentId, until });
  }
}
