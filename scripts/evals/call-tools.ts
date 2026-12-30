import type { RuntimeToolDescriptor } from "@himawari-agent/application/runtime-port";
import { TOOL_WEB_FETCH, TOOL_WEB_SEARCH } from "@himawari-agent/prompt-catalog";
import { conversationToolDescriptors } from "../../apps/agent-service/src/production-conversation-tools.ts";
import { mailReadDescriptor } from "../../apps/agent-service/src/production-mail-read.ts";
import { mailSendDescriptor } from "../../apps/agent-service/src/production-mail-send.ts";
import { memoryRecallDescriptor } from "../../apps/agent-service/src/production-memory-recall.ts";
import { memoryWriteToolDescriptors } from "../../apps/agent-service/src/production-memory-write.ts";
import { perceptionToolDescriptors } from "../../apps/agent-service/src/production-perception-tools.ts";
import { reminderToolDescriptors } from "../../apps/agent-service/src/production-reminder-writer.ts";
import { mainSubthreadDescriptors } from "../../apps/agent-service/src/production-subthreads.ts";

const oneField = (name: string) => ({
  type: "object",
  properties: { [name]: { type: "string" } },
  required: [name],
});

export const CALL_TOOLS: readonly RuntimeToolDescriptor[] = [
  {
    name: "web_search",
    capabilityRef: "eval.web_search",
    description: TOOL_WEB_SEARCH.text,
    parameters: oneField("query"),
  },
  {
    name: "web_fetch",
    capabilityRef: "eval.web_fetch",
    description: TOOL_WEB_FETCH.text,
    parameters: oneField("url"),
  },
  memoryRecallDescriptor(),
  ...memoryWriteToolDescriptors({ maximumCharacters: 300, maximumWritesPerRun: 50 }),
  ...conversationToolDescriptors(),
  ...reminderToolDescriptors(),
  mailReadDescriptor(),
  mailSendDescriptor(),
  ...perceptionToolDescriptors(),
  ...mainSubthreadDescriptors(),
];
