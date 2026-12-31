export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: object;
}

export function toolDefinition(tool: { readonly name: string }): ToolDefinition {
  const { description, parameters } = tool as Partial<ToolDefinition>;
  if (!description || !parameters) throw new Error(`EVAL_TOOL_WITHOUT_DEFINITION ${tool.name}`);
  return { name: tool.name, description, parameters };
}
