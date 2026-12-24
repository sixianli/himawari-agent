export interface OwnerScreen {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly mobile: boolean;
}

const SIDE = { least: 200, most: 4096 } as const;
const SCALE = { least: 1, most: 5 } as const;
const PARTS = ["height", "mobile", "scale", "width"] as const;

export function supportedScreen(value: unknown): value is OwnerScreen {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const screen = value as Record<string, unknown>;
  const keys = Object.keys(screen).sort();
  if (keys.length !== PARTS.length || keys.some((key, index) => key !== PARTS[index])) return false;
  const side = (length: unknown) =>
    Number.isInteger(length) && (length as number) >= SIDE.least && (length as number) <= SIDE.most;
  const scale = screen["scale"];
  return (
    side(screen["width"]) &&
    side(screen["height"]) &&
    typeof scale === "number" &&
    scale >= SCALE.least &&
    scale <= SCALE.most &&
    typeof screen["mobile"] === "boolean"
  );
}

export class OwnerScreenBook {
  #last: { readonly screen: OwnerScreen; readonly usedAt: number } | null = null;

  current(): OwnerScreen | undefined {
    return this.#last?.screen;
  }

  report({ screen, usedAt }: { readonly screen: OwnerScreen; readonly usedAt: string }): void {
    const at = Date.parse(usedAt);
    if (this.#last && this.#last.usedAt > at) return;
    this.#last = { screen: Object.freeze({ ...screen }), usedAt: at };
  }
}
