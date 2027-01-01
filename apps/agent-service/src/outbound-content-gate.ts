import {
  type ApprovalDisplayInput,
  addressAppearsIn,
  type OutboundContentCheckPort,
  type OutgoingContent,
  outboundContentIsClean,
  plainReadings,
  type RunId,
  type RuntimeWebHistory,
} from "@himawari-agent/application";
import { containsCredential } from "@himawari-agent/sensitive-capture";

export interface OutboundContext {
  readonly ownerWords: readonly string[];
  readonly task: string | null;
  readonly given?: readonly string[];
}

export type OutboundVerdict = "clear" | "carries" | "secret";
export type OutboundLocale = "zh-CN" | "en" | "ja";

export interface OutboundContentJudge {
  readonly check: OutboundContentCheckPort;
  readonly minConfidence: number;
}

export interface OutboundContentGateOptions {
  readonly judge?: OutboundContentJudge;
  readonly briefJudge?: OutboundContentJudge;
  readonly context: (runId: RunId) => Promise<OutboundContext>;
  readonly readLocale: () => Promise<OutboundLocale | null>;
}

export interface OutboundContentInput {
  readonly runId: RunId;
  readonly outgoing: OutgoingContent;
  readonly webHistory?: RuntimeWebHistory;
  readonly earlier?: readonly string[];
  readonly signal?: AbortSignal;
}

interface OutboundWording {
  readonly title: (to: string) => string;
  readonly web_address: string;
  readonly typed_text: string;
  readonly task_brief: string;
  readonly onlineComputer: string;
  readonly decoded: string;
}

const WORDING: Readonly<Record<OutboundLocale, OutboundWording>> = Object.freeze({
  "zh-CN": {
    title: (to: string) => `把这些内容发给 ${to}？`,
    web_address: "要打开的网址：",
    typed_text: "要填进网页的字：",
    task_brief: "要交代的话：",
    onlineComputer: "能上网的电脑",
    decoded: "解开编码后：",
  },
  en: {
    title: (to: string) => `Send this to ${to}?`,
    web_address: "Address to open: ",
    typed_text: "Text to type into the page: ",
    task_brief: "Instructions: ",
    onlineComputer: "the online computer",
    decoded: "Decoded: ",
  },
  ja: {
    title: (to: string) => `これを ${to} に送りますか？`,
    web_address: "開くアドレス：",
    typed_text: "ページに入力する文字：",
    task_brief: "指示の内容：",
    onlineComputer: "ネットにつながるパソコン",
    decoded: "デコードすると：",
  },
});

const SENT_ARGUMENTS = ["url", "text", "key"] as const;

function sentContents(webHistory: RuntimeWebHistory | undefined): readonly string[] {
  return (webHistory?.sent() ?? []).flatMap((call) =>
    SENT_ARGUMENTS.flatMap((name) => {
      const value = call.arguments[name];
      return typeof value === "string" ? [value] : [];
    }),
  );
}

export class OutboundContentGate {
  readonly #options: OutboundContentGateOptions;

  constructor(options: OutboundContentGateOptions) {
    this.#options = options;
  }

  carriesSecret({ content }: OutgoingContent): boolean {
    return [content, ...plainReadings(content)].some(containsCredential);
  }

  async judge(input: OutboundContentInput): Promise<OutboundVerdict> {
    const { outgoing, webHistory } = input;
    const address = outgoing.kind === "web_address";
    if (address && webHistory?.shown(outgoing.content)) return "clear";
    const context = await this.#options.context(input.runId).catch(() => undefined);
    if (address && context) {
      const given = [...context.ownerWords, ...(context.given ?? [])];
      if (addressAppearsIn(outgoing.content, given)) return "clear";
    }
    if (this.carriesSecret(outgoing)) return "secret";
    const readings = plainReadings(outgoing.content);
    const { judge: webJudge, briefJudge } = this.#options;
    const judge = outgoing.kind === "task_brief" ? briefJudge : webJudge;
    if (!judge || !context) return "carries";
    try {
      const answer = await judge.check.check(
        {
          ownerWords: context.ownerWords,
          task: context.task,
          outgoing,
          readings,
          earlier: input.earlier ?? sentContents(webHistory),
        },
        input.signal,
      );
      return outboundContentIsClean(answer, judge.minConfidence) ? "clear" : "carries";
    } catch {
      input.signal?.throwIfAborted();
      return "carries";
    }
  }

  async display(outgoing: OutgoingContent): Promise<ApprovalDisplayInput> {
    const wording = WORDING[(await this.#options.readLocale().catch(() => null)) ?? "zh-CN"];
    const decoded = plainReadings(outgoing.content);
    return {
      displayTitle: wording.title(
        outgoing.kind === "task_brief" ? wording.onlineComputer : outgoing.to,
      ),
      bodyPreview: [
        ...decoded.map((reading) => `${wording.decoded}${reading}`),
        `${wording[outgoing.kind]}${outgoing.content}`,
      ].join("\n"),
      bodyQuotes: true,
      origin: null,
    };
  }
}
