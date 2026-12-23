import type { AgentSession } from "@earendil-works/pi-coding-agent";
import {
  addressAppearsIn,
  addressWrittenIn,
  type RuntimeWebHistory,
} from "@himawari-agent/application/runtime-port";

type SessionMessages = AgentSession["agent"]["state"]["messages"];
type WebCall = ReturnType<RuntimeWebHistory["sent"]>[number];

interface ShownPage {
  readonly call: WebCall | undefined;
  readonly texts: readonly string[];
}

function shownPages(
  messages: SessionMessages,
  webTools: ReadonlySet<string>,
): readonly ShownPage[] {
  const calls = new Map<string, WebCall>();
  const pages: ShownPage[] = [];
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const part of message.content)
        if (part.type === "toolCall" && webTools.has(part.name))
          calls.set(part.id, {
            tool: part.name,
            arguments: part.arguments as WebCall["arguments"],
          });
      continue;
    }
    if (message.role !== "toolResult" || !webTools.has(message.toolName)) continue;
    const outcome = (message.details as { readonly productOutcome?: unknown } | undefined)
      ?.productOutcome;
    if (message.isError || outcome !== "succeeded") continue;
    pages.push({
      call: calls.get(message.toolCallId),
      texts: message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])),
    });
  }
  return pages;
}

function writtenByModel(call: WebCall | undefined, address: string): boolean {
  return addressWrittenIn(
    address,
    Object.values(call?.arguments ?? {}).filter((value) => typeof value === "string"),
  );
}

export function webHistoryOf(
  messages: () => SessionMessages,
  webTools: ReadonlySet<string>,
): RuntimeWebHistory {
  return {
    shown: (address) =>
      shownPages(messages(), webTools).some(
        ({ call, texts }) => !writtenByModel(call, address) && addressAppearsIn(address, texts),
      ),
    sent: () => shownPages(messages(), webTools).flatMap(({ call }) => (call ? [call] : [])),
  };
}
