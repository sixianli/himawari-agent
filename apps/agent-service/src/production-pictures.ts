import type { OwnerId, RuntimeProjectionImage } from "@himawari-agent/application";
import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";
import {
  PICTURE_BROKEN,
  PICTURE_COMPUTER_UNAVAILABLE,
  PICTURE_MISSING,
  PICTURE_MODEL_CANNOT_SEE,
  PICTURE_NOT_A_PICTURE,
  PICTURE_OUT_OF_MEMORY,
  PICTURE_PART_INVALID,
  PICTURE_SHOWN,
  PICTURE_TOO_MANY_PIXELS,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { BroughtFile, ProductionBrowserFiles } from "./production-browser-files.js";
import { displayedPath } from "./production-chat-files.js";
import type {
  ComputerRoot,
  PictureLimits,
  PicturePart,
  ProductionComputerLook,
  ProductionComputerTools,
} from "./production-computer-tools.js";

const PART_KEYS = ["left", "top", "right", "bottom", "turn"] as const;

export interface PictureLookInput {
  readonly runId: string;
  readonly modelRef: string;
  readonly root?: ComputerRoot;
  readonly relativePath: string;
  readonly shownPath: string;
  readonly part?: PicturePart;
  readonly deadlineAt: string;
  readonly signal?: AbortSignal;
}

export interface SeenPicture {
  readonly code: ToolFailureCode | null;
  readonly note: string;
  readonly image?: RuntimeProjectionImage;
}

export function picturePart(value: unknown): PicturePart | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const part = value as Record<string, unknown>;
  if (Object.keys(part).some((key) => !(PART_KEYS as readonly string[]).includes(key))) return null;
  if (PART_KEYS.some((key) => typeof part[key] !== "number" || !Number.isFinite(part[key])))
    return null;
  return part as unknown as PicturePart;
}

export const invalidPicturePart: SeenPicture = Object.freeze({
  code: "PICTURE_PART_INVALID",
  note: PICTURE_PART_INVALID.text,
});

function problem(look: Extract<ProductionComputerLook, { readonly problem: string }>): SeenPicture {
  switch (look.problem) {
    case "empty_area":
      return invalidPicturePart;
    case "missing":
    case "outside":
      return { code: "FILE_NOT_FOUND", note: PICTURE_MISSING.text };
    case "not_picture":
      return { code: "PICTURE_UNREADABLE", note: PICTURE_NOT_A_PICTURE.text };
    case "too_many_pixels":
      return {
        code: "PICTURE_TOO_LARGE",
        note:
          look.width && look.height
            ? renderPrompt(PICTURE_TOO_MANY_PIXELS, {
                width: String(look.width),
                height: String(look.height),
              })
            : PICTURE_OUT_OF_MEMORY.text,
      };
    case "unavailable":
      return { code: "COMPUTER_UNAVAILABLE", note: PICTURE_COMPUTER_UNAVAILABLE.text };
    default:
      return { code: "PICTURE_UNREADABLE", note: PICTURE_BROKEN.text };
  }
}

export interface ProductionPicturesOptions {
  readonly ownerId: OwnerId;
  readonly computer: Pick<ProductionComputerTools, "lookAtPicture">;
  readonly files: Pick<ProductionBrowserFiles, "bring">;
  readonly limits: (modelRef: string) => Promise<PictureLimits | null>;
  readonly maximumBytes: () => number;
}

export class ProductionPictures {
  readonly #options: ProductionPicturesOptions;

  constructor(options: ProductionPicturesOptions) {
    this.#options = options;
  }

  maximumBytes(): number {
    return this.#options.maximumBytes();
  }

  async keep(
    file: Omit<BroughtFile, "inlineTokens" | "lookedAtOnly">,
  ): Promise<{ readonly relativePath: string; readonly shownPath: string }> {
    const { grant, placed } = await this.#options.files.bring({
      ...file,
      inlineTokens: 0,
      lookedAtOnly: true,
    });
    return { relativePath: placed.path, shownPath: displayedPath(grant, placed.path) };
  }

  async look(input: PictureLookInput): Promise<SeenPicture> {
    const { ownerId, computer, limits } = this.#options;
    const accepted = await limits(input.modelRef);
    if (!accepted)
      return {
        code: "PICTURE_MODEL_CANNOT_SEE",
        note: renderPrompt(PICTURE_MODEL_CANNOT_SEE, { path: input.shownPath }),
      };
    const look: ProductionComputerLook = (await computer.lookAtPicture?.({
      ownerId,
      runId: input.runId,
      ...(input.root ? { root: input.root } : {}),
      relativePath: input.relativePath,
      limits: accepted,
      ...(input.part ? { part: input.part } : {}),
      deadlineAt: input.deadlineAt,
      ...(input.signal ? { signal: input.signal } : {}),
    })) ?? { problem: "unavailable" };
    if ("problem" in look) return problem(look);
    return {
      code: null,
      note: renderPrompt(PICTURE_SHOWN, {
        path: input.shownPath,
        width: String(look.width),
        height: String(look.height),
        shownWidth: String(look.shownWidth),
        shownHeight: String(look.shownHeight),
      }),
      image: { mimeType: look.mediaType, data: look.data },
    };
  }
}
