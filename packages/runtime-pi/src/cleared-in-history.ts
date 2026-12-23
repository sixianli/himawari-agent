export const CLEARED_IN_HISTORY = "himawariClearedAt";

export function clearedBefore(message: unknown): boolean {
  return (
    typeof message === "object" &&
    message !== null &&
    typeof (message as Record<string, unknown>)[CLEARED_IN_HISTORY] === "number"
  );
}
