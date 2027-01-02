import type { ApprovalRequest } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { ProductionApprovalAnswers } from "../src/production-approval-answers.js";
import {
  appToConnect,
  connectDisplay,
  ProductionConnectAsks,
} from "../src/production-connect-asks.js";

const DRIVE = { name: "drive", title: "Drive" };

function asks(wanted: boolean, access: readonly ([] | null | undefined)[]) {
  return new ProductionConnectAsks({
    wanted: async () => wanted,
    devices: async () => access.map((each) => (each === undefined ? {} : { access: each })),
    locale: async () => "zh-CN",
    gmailStatus: async () => "needs_reconnect",
  });
}

describe("asking to connect an app in the chat", () => {
  it("[ADR-0449] asks when the owner wants it and one of the devices can draw the card", async () => {
    expect(await asks(true, [null, []]).stance("run:1")).toBe("may_ask");
  });

  it("[ADR-0449][reverse] never asks for his own idea, nor when no device can draw the card", async () => {
    expect(await asks(false, [[]]).stance("run:1")).toBe("own_idea");
    expect(await asks(true, [null, undefined]).stance("run:1")).toBe("old_app");
    expect(await asks(true, []).stance("run:1")).toBe("old_app");
  });

  it("[ADR-0449] says whether it is the first time or a sign-in that ran out, in the owner's language", async () => {
    const title = (locale: "zh-CN" | "en" | "ja", missing: "never" | "expired") =>
      connectDisplay(locale, appToConnect(DRIVE, missing)).displayTitle;
    expect(title("zh-CN", "never")).toBe("要先连接 Drive");
    expect(title("zh-CN", "expired")).toBe("要重新登录 Drive");
    expect(title("en", "never")).toBe("Drive needs to be connected first");
    expect(title("ja", "expired")).toBe("Drive にもう一度ログインが必要です");
    const gmail = await asks(true, []).gmail("not_connected", { kind: "read_mail" });
    expect(connectDisplay("zh-CN", gmail)).toMatchObject({
      displayTitle: "要重新登录 Gmail",
      bodyPreview: "用来：看你的邮件。登录在 Google 自己的页面上做。",
    });
  });

  it("[ADR-0449] the answer to a connect card wakes the round that waits; the answer to a device's card does not", async () => {
    const woken: string[] = [];
    const answers = new ProductionApprovalAnswers({
      threadOf: async () => "thread:main",
      mainThread: { read: async () => "thread:main" },
    });
    answers.attach({
      submit: async ({ sourceRef }: { readonly sourceRef: string }) => {
        woken.push(sourceRef);
      },
    } as never);
    const card = (runId: string, answerGoesTo?: "program") =>
      ({
        id: `approval:${runId}`,
        runId,
        status: "approved",
        display: connectDisplay("zh-CN", appToConnect(DRIVE, "never")),
        ...(answerGoesTo ? { answerGoesTo } : {}),
      }) as unknown as ApprovalRequest;
    await answers.answered(card("run:connect"));
    await answers.answered(card("run:device", "program"));
    expect(woken).toEqual(["run:connect"]);
  });
});
