import { randomUUID } from "node:crypto";
import type {
  PayloadProtectorPort,
  PayloadStorePort,
  ThreadCommandService,
  ThreadRepositoryPort,
} from "@himawari-agent/application";
import type { DevicePasswordOutcome, DevicePasswordsPort } from "@himawari-agent/platform-node";
import type { BrowserLocale } from "./production-browser-tools.js";

type Post = Parameters<ThreadCommandService["postAgentMessage"]>[0];

const WORDING: Readonly<Record<BrowserLocale, Readonly<Record<DevicePasswordOutcome, string>>>> =
  Object.freeze({
    "zh-CN": {
      filled: "已经填好，没有保存",
      filled_and_saved: "已经填好，也存进了保险箱",
      saved: "已经存进保险箱",
      opened: "已经打开，密码没有保存",
      opened_and_saved: "已经打开，密码存进了保险箱",
      opened_with_saved: "已经用存过的密码打开",
    },
    en: {
      filled: "Filled in, not saved",
      filled_and_saved: "Filled in and saved in the vault",
      saved: "Saved in the vault",
      opened: "Opened. The password wasn't saved",
      opened_and_saved: "Opened, and the password is in the vault",
      opened_with_saved: "Opened with a saved password",
    },
    ja: {
      filled: "入力しました。保存はしていません",
      filled_and_saved: "入力して、金庫にも保存しました",
      saved: "金庫に保存しました",
      opened: "開きました。パスワードは保存していません",
      opened_and_saved: "開いて、パスワードを金庫に保存しました",
      opened_with_saved: "保存したパスワードで開きました",
    },
  });

export function passwordLines(options: {
  readonly ownerId: string;
  readonly agentId: string;
  readonly threads: {
    threadVisible(input: { ownerId: string; agentId: string; threadId: string }): Promise<boolean>;
  } & Pick<ThreadRepositoryPort, "listRuns">;
  readonly commands: Pick<ThreadCommandService, "postAgentMessage">;
  readonly payloads: Pick<PayloadStorePort, "put">;
  readonly protector: Pick<PayloadProtectorPort, "protect">;
  readonly locale: () => Promise<BrowserLocale>;
  readonly now: () => string;
}): Pick<DevicePasswordsPort, "say"> {
  const ownerId = options.ownerId as Post["ownerId"];
  const agentId = options.agentId as Post["agentId"];
  return {
    say: async ({ threadId, outcome }) => {
      if (!(await options.threads.threadVisible({ ownerId, agentId, threadId }))) return false;
      const runs = await options.threads.listRuns(ownerId, agentId, threadId as Post["threadId"]);
      const latest = [...runs].sort((left, right) => left.createdAt.localeCompare(right.createdAt))[
        runs.length - 1
      ];
      if (!latest) return false;
      const messageId = `message:password-card:${randomUUID()}`;
      const contentRef = messageId.replace("message:", "");
      await options.payloads.put(
        await options.protector.protect({
          ownerId,
          agentId,
          ref: contentRef,
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(WORDING[await options.locale()][outcome]),
          createdAt: options.now(),
        }),
      );
      await options.commands.postAgentMessage({
        ownerId,
        agentId,
        threadId: threadId as Post["threadId"],
        runId: latest.runId,
        messageId: messageId as Post["messageId"],
        idempotencyKey: contentRef,
        contentRef: contentRef as Post["contentRef"],
        dataClassification: "private",
        resultRef: contentRef as Post["resultRef"],
        afterRunEnded: true,
        role: "system",
      });
      return true;
    },
  };
}
