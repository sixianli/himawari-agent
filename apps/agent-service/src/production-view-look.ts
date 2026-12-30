import type {
  PictureGlancePort,
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import {
  TOOL_RESULT_VIEW_NOT_SHOWN,
  TOOL_VIEW_LOOK,
  TOOL_VIEW_LOOK_QUESTION,
} from "@himawari-agent/prompt-catalog";
import type { LiveCalls } from "./live-calls.js";

export const VIEW_LOOK_CAPABILITY_REF = "call.view_look";
const LONGEST_QUESTION = 500;

export class ViewLookInputError extends Error {
  constructor() {
    super("VIEW_LOOK_INPUT_INVALID");
  }
}

export function viewLookDescriptor(): RuntimeToolDescriptor {
  return {
    name: "view_look",
    capabilityRef: VIEW_LOOK_CAPABILITY_REF,
    description: TOOL_VIEW_LOOK.text,
    alwaysResident: true,
    parameters: {
      type: "object",
      properties: {
        question: {
          type: "string",
          minLength: 1,
          maxLength: LONGEST_QUESTION,
          description: TOOL_VIEW_LOOK_QUESTION.text,
        },
      },
      required: ["question"],
      additionalProperties: false,
    },
  };
}

export interface ProductionViewLookOptions {
  readonly calls: Pick<LiveCalls, "picturesShownTo">;
  readonly eye: PictureGlancePort;
  readonly pictures: number;
}

export type ViewLooked =
  | { readonly shown: true; readonly seen: string; readonly cutShort?: true }
  | { readonly shown: false; readonly note: string };

function questionOf({ arguments: args }: Pick<RuntimeToolInvocation, "arguments">): string {
  const { question } = args;
  if (typeof question !== "string" || question.trim() === "" || question.length > LONGEST_QUESTION)
    throw new ViewLookInputError();
  return question.trim();
}

export class ProductionViewLook {
  readonly #options: ProductionViewLookOptions;

  constructor(options: ProductionViewLookOptions) {
    this.#options = options;
  }

  async look(
    invocation: Pick<RuntimeToolInvocation, "runId" | "arguments">,
    signal: AbortSignal,
  ): Promise<ViewLooked> {
    const { calls, eye, pictures: count } = this.#options;
    const asked = questionOf(invocation);
    const pictures = await calls.picturesShownTo(invocation.runId, count);
    if (pictures.length === 0) return { shown: false, note: TOOL_RESULT_VIEW_NOT_SHOWN.text };
    const { text, cut } = await eye.look({ asked, before: [], known: [], pictures }, signal);
    return { shown: true, seen: text, ...(cut ? { cutShort: true as const } : {}) };
  }
}
