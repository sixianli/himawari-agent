import {
  array,
  ContractValidationError,
  enumeration,
  type InferSchema,
  object,
  type Schema,
} from "./validation.ts";

const entry = object({
  schemaVersion: enumeration(["sandbox-execution.v1", "sandbox-execution.v2"]),
  mode: enumeration(["foreground", "background", "service"]),
});
const entries = array(entry);
export type SandboxExecutionSupport = InferSchema<typeof entries>;
export const sandboxExecutionSupportSchema: Schema<SandboxExecutionSupport> = {
  parse(value, path = "$") {
    const parsed = entries.parse(value, path);
    if (
      parsed.length === 0 ||
      parsed.length > 6 ||
      new Set(parsed.map((item) => `${item.schemaVersion}:${item.mode}`)).size !== parsed.length ||
      parsed.some(
        (item) => item.schemaVersion === "sandbox-execution.v1" && item.mode !== "foreground",
      )
    )
      throw new ContractValidationError(path, "invalid or duplicate sandbox execution support");
    return parsed;
  },
};

export function withSandboxExecutionSupport<T extends object>(
  base: Schema<T>,
): Schema<T & { readonly supportedExecutions?: SandboxExecutionSupport }> {
  return {
    parse(value, path = "$") {
      if (
        value === null ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        !("supportedExecutions" in value)
      )
        return base.parse(value, path);
      const { supportedExecutions, ...rest } = value;
      return Object.freeze({
        ...base.parse(rest, path),
        supportedExecutions: sandboxExecutionSupportSchema.parse(
          supportedExecutions,
          `${path}.supportedExecutions`,
        ),
      });
    },
  };
}
