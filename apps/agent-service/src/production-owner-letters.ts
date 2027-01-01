import type {
  ClockPort,
  PayloadProtectorPort,
  PayloadStorePort,
  ThreadCommandService,
  PushOutboxStorePort,
} from "@himawari-agent/application";
import { herWordsPushKey } from "@himawari-agent/application";
import { putPayloadOnce } from "./payload-once.js";
import type { ProductionOwnMailbox } from "./production-own-mailbox.js";

type Post = Parameters<ThreadCommandService["postAgentMessage"]>[0];

const PUSH_WINDOW_MS = 24 * 3_600_000;

export interface ProductionOwnerLettersOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly mailbox: () => Pick<ProductionOwnMailbox, "unopened" | "subject"> | undefined;
  readonly commands: Pick<ThreadCommandService, "postAgentMessage">;
  readonly push: Pick<PushOutboxStorePort, "enqueue">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
}

export class ProductionOwnerLetters {
  readonly #options: ProductionOwnerLettersOptions;

  constructor(options: ProductionOwnerLettersOptions) {
    this.#options = options;
  }

  async unopened(runId: string, mailIds: readonly string[]): Promise<readonly string[]> {
    return (await this.#options.mailbox()?.unopened(runId, mailIds)) ?? [];
  }

  async tellUndone(input: {
    readonly threadId: string;
    readonly runId: string;
    readonly mailId: string;
  }): Promise<void> {
    const { payloads, protector, commands, push, clock } = this.#options;
    const ownerId = this.#options.ownerId as Post["ownerId"];
    const agentId = this.#options.agentId as Post["agentId"];
    const threadId = input.threadId as Post["threadId"];
    const subject = await this.#options.mailbox()?.subject(input.mailId);
    const contentRef = `letter-undone:${input.mailId}`;
    const messageId = `message:letter-undone:${input.mailId}`;
    const now = clock.now();
    await putPayloadOnce(payloads, contentRef, () =>
      protector.protect({
        ownerId,
        agentId,
        ref: contentRef,
        contentType: "text/plain",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(
          `你转来的信${subject ? `“${subject}”` : ""}我没办成，试了几次都没有办完。信还在我的邮箱里，跟我说一声“看看那封信”，我就接着办。`,
        ),
        createdAt: now,
      }),
    );
    await commands.postAgentMessage({
      ownerId,
      agentId,
      threadId,
      runId: input.runId as Post["runId"],
      messageId: messageId as Post["messageId"],
      idempotencyKey: `letter-undone:${input.mailId}`,
      contentRef: contentRef as Post["contentRef"],
      dataClassification: "private",
      resultRef: contentRef as Post["resultRef"],
      afterRunEnded: true,
    });
    await push.enqueue({
      ownerId,
      agentId,
      items: [
        {
          ownerId,
          agentId,
          sourceKey: await herWordsPushKey({ messageId }),
          kind: "reminder",
          sourceRef: messageId,
          threadId,
          createdAt: now,
          expiresAt: new Date(Date.parse(now) + PUSH_WINDOW_MS).toISOString(),
        },
      ],
      cursor: null,
      now,
    });
  }
}
