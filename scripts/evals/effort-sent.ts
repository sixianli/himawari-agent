interface EffortRequest {
  readonly output_config?: { readonly effort?: string };
  readonly reasoning_effort?: string;
  readonly thinking?: { readonly type?: string };
}

export class EffortWatch {
  readonly #sent = new Map<string, number>();

  observe(request: EffortRequest): void {
    const effort =
      request.output_config?.effort ??
      request.reasoning_effort ??
      (request.thinking?.type === "disabled" ? "off" : "unset");
    this.#sent.set(effort, (this.#sent.get(effort) ?? 0) + 1);
  }

  seen(): Readonly<Record<string, number>> {
    return Object.fromEntries(this.#sent);
  }

  requireSent(chosen: string | null): void {
    if (chosen === null || this.#sent.size === 0 || this.#sent.has(chosen)) return;
    throw new Error(
      `EVAL_EFFORT_NOT_SENT 要考 ${chosen}，发给模型的是 ${[...this.#sent.keys()].join("、")}`,
    );
  }
}
