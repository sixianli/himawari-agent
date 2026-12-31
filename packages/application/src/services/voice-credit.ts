export function voiceMonth(now: string): { readonly start: string; readonly next: string } {
  const at = new Date(now);
  const month = (offset: number) =>
    new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + offset, 1)).toISOString();
  return { start: month(0), next: month(1) };
}
