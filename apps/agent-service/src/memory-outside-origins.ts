import {
  MAIL_INBOX_SOURCE_KIND,
  type RuntimeQuotedToolResult,
  type ToolActionRegistry,
} from "@himawari-agent/application";
import type { MemoryOriginName } from "@himawari-agent/gateway-contracts";
import {
  BROWSER_EXTERNAL_ORIGIN,
  inboxEventOrigin,
  OWNER_ATTACHMENT_ORIGIN,
  PERCEPTION_EXTERNAL_ORIGIN,
} from "./context-external-content.js";
import { APP_ACTION_EXTERNAL_ORIGIN } from "./production-app-tools.js";

const ORIGIN_OF_TARGET: Readonly<Record<string, MemoryOriginName>> = {
  web: "web",
  "owner-browser": "web",
  "owner-mail": "mail",
  "workspace-file": "document",
};

export function outsideOriginReader(
  registry: Pick<ToolActionRegistry, "forTool">,
): (result: Pick<RuntimeQuotedToolResult, "toolName">) => MemoryOriginName | undefined {
  return ({ toolName }) => {
    const row = registry.forTool(toolName);
    if (!row) return "outside";
    if (row.targetType === "owner-app") return "app";
    if (row.resultOrigin === "owner_data") return undefined;
    return ORIGIN_OF_TARGET[row.targetType] ?? "outside";
  };
}

const ORIGIN_OF_MARK: Readonly<Record<string, MemoryOriginName>> = {
  [OWNER_ATTACHMENT_ORIGIN]: "document",
  [APP_ACTION_EXTERNAL_ORIGIN]: "app",
  [BROWSER_EXTERNAL_ORIGIN]: "web",
  [PERCEPTION_EXTERNAL_ORIGIN]: "perception",
  [inboxEventOrigin(MAIL_INBOX_SOURCE_KIND)]: "mail",
};

export function outsideOriginOfMark(
  registry: Pick<ToolActionRegistry, "forTool">,
): (mark: string) => MemoryOriginName | undefined {
  const ofTool = outsideOriginReader(registry);
  return (mark) => ORIGIN_OF_MARK[mark] ?? ofTool({ toolName: mark });
}
