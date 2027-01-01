import {
  type ClockPort,
  type OwnerNotice,
  type OwnerNoticeOccurrence,
  type OwnerTimeZoneReader,
  ownerNoticeMessageId,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type PushLanding,
  type PushLocale,
  type ThreadCommandService,
  type ThreadRepositoryPort,
} from "@himawari-agent/application";
import {
  forgetOwnerNotice,
  keepOwnerNotice,
  listOwnerNotices,
  ownerNotice,
  stableErrorCode,
} from "@himawari-agent/platform-node";
import { putPayloadOnce } from "./payload-once.js";

type Post = Parameters<ThreadCommandService["postAgentMessage"]>[0];

const INTERVAL_MS = 2_000;

export interface ProductionOwnerNoticesOptions {
  readonly ownerId: Post["ownerId"];
  readonly agentId: Post["agentId"];
  readonly stateRoot: string;
  readonly threads: Pick<
    ThreadRepositoryPort,
    "readMain" | "listRuns" | "readCommittedMessagesByIds"
  >;
  readonly commands: Pick<ThreadCommandService, "postAgentMessage">;
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: Pick<PayloadProtectorPort, "protect">;
  readonly clock: ClockPort;
  readonly locale: () => Promise<PushLocale>;
  readonly timeZone: OwnerTimeZoneReader;
  readonly intervalMs?: number;
  readonly onUnreadable: (noticeId: string) => void;
  readonly onFailure: (error: unknown) => void;
}

export class ProductionOwnerNotices {
  readonly #options: ProductionOwnerNoticesOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #running: Promise<void> | undefined;
  #failed: string | undefined;

  constructor(options: ProductionOwnerNoticesOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.tick(), this.#options.intervalMs ?? INTERVAL_MS);
    this.#timer.unref?.();
    void this.tick();
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#running;
  }

  tick(): Promise<void> {
    this.#running ??= this.#post()
      .catch((error: unknown) => this.#report(error))
      .finally(() => {
        this.#running = undefined;
      });
    return this.#running;
  }

  async keep(occurrence: OwnerNoticeOccurrence): Promise<PushLanding> {
    const notice = ownerNotice(occurrence);
    try {
      await keepOwnerNotice(this.#options.stateRoot, notice);
      await this.#running;
      await this.tick();
    } catch (error) {
      this.#options.onFailure(error);
    }
    return { to: "message", messageId: ownerNoticeMessageId(notice.id) };
  }

  async #post(): Promise<void> {
    const { stateRoot, threads, ownerId, agentId } = this.#options;
    const { notices, unreadable } = await listOwnerNotices(stateRoot);
    for (const id of unreadable) {
      this.#options.onUnreadable(id);
      await forgetOwnerNotice(stateRoot, id);
    }
    if (notices.length === 0) return;
    const threadId = await threads.readMain(ownerId, agentId);
    if (!threadId) return;
    const latest = (await threads.listRuns(ownerId, agentId, threadId)).reduce<
      Awaited<ReturnType<ThreadRepositoryPort["listRuns"]>>[number] | undefined
    >((newest, run) => (newest && newest.createdAt >= run.createdAt ? newest : run), undefined);
    if (!latest) return;
    const locale = await this.#options.locale();
    for (const notice of notices) {
      if (!(await this.#said(notice, threadId)))
        await this.#say(notice, threadId, latest.runId, locale);
      await forgetOwnerNotice(stateRoot, notice.id);
    }
    this.#failed = undefined;
  }

  #report(error: unknown): void {
    const code = stableErrorCode(error);
    if (code !== this.#failed) this.#options.onFailure(error);
    this.#failed = code;
  }

  async #said(notice: OwnerNotice, threadId: Post["threadId"]): Promise<boolean> {
    const { threads, ownerId, agentId } = this.#options;
    const found = await threads.readCommittedMessagesByIds({
      ownerId,
      agentId,
      threadId,
      messageIds: [ownerNoticeMessageId(notice.id) as Post["messageId"]],
    });
    return found.length > 0;
  }

  async #say(
    notice: OwnerNotice,
    threadId: Post["threadId"],
    runId: Post["runId"],
    locale: PushLocale,
  ): Promise<void> {
    const { ownerId, agentId, payloads, protector, commands, clock } = this.#options;
    const contentRef = `notice:${notice.id}` as Post["contentRef"];
    const { title, body } = notice.words[locale];
    await putPayloadOnce(payloads, contentRef, () =>
      protector.protect({
        ownerId,
        agentId,
        ref: contentRef,
        contentType: "text/plain",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(`${this.#moment(notice.at, locale)} ${title}\n${body}`),
        createdAt: clock.now(),
      }),
    );
    await commands.postAgentMessage({
      ownerId,
      agentId,
      threadId,
      runId,
      messageId: ownerNoticeMessageId(notice.id) as Post["messageId"],
      idempotencyKey: contentRef,
      contentRef,
      dataClassification: "private",
      resultRef: contentRef,
      afterRunEnded: true,
      role: "system",
    });
  }

  #moment(at: string, locale: PushLocale): string {
    return new Intl.DateTimeFormat(locale, {
      timeZone: this.#options.timeZone.current(),
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(at));
  }
}
