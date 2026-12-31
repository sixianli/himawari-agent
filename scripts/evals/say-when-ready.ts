export async function sayWhenReady(
  { say, readyWhen }: { readonly say: string; readonly readyWhen?: () => boolean },
  trial: {
    settle(readyWhen: (() => boolean) | undefined): Promise<string>;
    stopped(): boolean;
    send(say: string): Promise<void>;
  },
): Promise<boolean> {
  if ((await trial.settle(readyWhen)) === "timeout" || trial.stopped()) return false;
  await trial.send(say);
  return true;
}
