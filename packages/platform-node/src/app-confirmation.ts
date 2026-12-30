import type { InputRequiredResult, InputResponses } from "@modelcontextprotocol/client";

export interface AppConfirmation {
  readonly message: string;
  readonly question: string;
}

export interface AppConfirmationRequest extends AppConfirmation {
  readonly allowed: InputResponses;
}

const ALLOW_ONCE = "ALLOW_ONCE";

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function values(property: Record<string, unknown>): readonly unknown[] {
  if (Array.isArray(property["enum"])) return property["enum"];
  const choices = property["oneOf"];
  return Array.isArray(choices)
    ? choices.map((choice) => (choice as { const?: unknown } | null)?.const)
    : [];
}

export function appConfirmationRequest(
  required: Pick<InputRequiredResult, "inputRequests">,
): AppConfirmationRequest | undefined {
  const requests = Object.entries(required.inputRequests ?? {});
  const [first] = requests;
  if (!first || requests.length !== 1) return undefined;
  const [key, request] = first;
  if (request.method !== "elicitation/create") return undefined;
  const params = request.params as Readonly<Record<string, unknown>>;
  if ((params["mode"] ?? "form") !== "form") return undefined;
  const schema = params["requestedSchema"] as { readonly properties?: object } | undefined;
  const fields = Object.entries(schema?.properties ?? {}) as [string, Record<string, unknown>][];
  const [field] = fields;
  if (!field || fields.length !== 1 || !values(field[1]).includes(ALLOW_ONCE)) return undefined;
  const message = text(params["message"]);
  const question = text(field[1]["title"]);
  if (message === "" && question === "") return undefined;
  return {
    message,
    question,
    allowed: { [key]: { action: "accept", content: { [field[0]]: ALLOW_ONCE } } },
  };
}

export function sameConfirmation(left: AppConfirmation, right: AppConfirmation): boolean {
  return left.message === right.message && left.question === right.question;
}
