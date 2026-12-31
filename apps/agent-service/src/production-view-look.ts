import type { RuntimeToolDescriptor, RuntimeToolInvocation } from "@himawari-agent/application";
import type { RuntimeProjectionImage } from "@himawari-agent/application/runtime-port";
import {
  TOOL_RESULT_VIEW_CLOSED,
  TOOL_RESULT_VIEW_MODEL_CANNOT_SEE,
  TOOL_RESULT_VIEW_NOT_SHOWN,
  TOOL_RESULT_VIEW_SHOWN,
  TOOL_VIEW_CLOSE,
  TOOL_VIEW_LOOK,
} from "@himawari-agent/prompt-catalog";
import type { LiveCalls } from "./live-calls.js";

export const VIEW_LOOK_CAPABILITY_REF = "call.view_look";
export const VIEW_CLOSE_CAPABILITY_REF = "call.view_close";

export function viewLookDescriptor(): RuntimeToolDescriptor {
  return {
    name: "view_look",
    capabilityRef: VIEW_LOOK_CAPABILITY_REF,
    description: TOOL_VIEW_LOOK.text,
    alwaysResident: true,
    parameters: { type: "object", properties: {}, additionalProperties: false },
  };
}

export function viewCloseDescriptor(): RuntimeToolDescriptor {
  return {
    name: "view_close",
    capabilityRef: VIEW_CLOSE_CAPABILITY_REF,
    description: TOOL_VIEW_CLOSE.text,
    alwaysResident: true,
    parameters: { type: "object", properties: {}, additionalProperties: false },
  };
}

export interface ProductionViewLookOptions {
  readonly calls: Pick<LiveCalls, "pictureShownTo" | "stopLooking">;
  readonly acceptsImages: (modelRef: string) => Promise<boolean>;
}

export interface ViewLooked {
  readonly value: { readonly shown: boolean; readonly note: string };
  readonly passingImage?: RuntimeProjectionImage;
}

export interface ViewClosed {
  readonly value: { readonly closed: true; readonly note: string };
}

export class ProductionViewLook {
  readonly #options: ProductionViewLookOptions;

  constructor(options: ProductionViewLookOptions) {
    this.#options = options;
  }

  async look({
    runId,
    context,
  }: Pick<RuntimeToolInvocation, "runId" | "context">): Promise<ViewLooked> {
    const { calls, acceptsImages } = this.#options;
    const passingImage = await calls.pictureShownTo(runId);
    if (!passingImage) return { value: { shown: false, note: TOOL_RESULT_VIEW_NOT_SHOWN.text } };
    if (!(await acceptsImages(context?.modelRef ?? "")))
      return { value: { shown: false, note: TOOL_RESULT_VIEW_MODEL_CANNOT_SEE.text } };
    return { value: { shown: true, note: TOOL_RESULT_VIEW_SHOWN.text }, passingImage };
  }

  async close({ runId }: Pick<RuntimeToolInvocation, "runId">): Promise<ViewClosed> {
    const wasShown = await this.#options.calls.stopLooking(runId);
    const note = wasShown ? TOOL_RESULT_VIEW_CLOSED : TOOL_RESULT_VIEW_NOT_SHOWN;
    return { value: { closed: true, note: note.text } };
  }
}
