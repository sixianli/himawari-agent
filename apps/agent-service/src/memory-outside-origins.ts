import type { RuntimeQuotedToolResult, ToolActionRegistry } from "@himawari-agent/application";
import type { MemoryOriginName } from "@himawari-agent/gateway-contracts";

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
