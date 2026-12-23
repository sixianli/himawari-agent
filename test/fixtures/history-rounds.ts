import type { RuntimeHistoryService } from "@himawari-agent/application";
import type { RunId } from "@himawari-agent/domain";
import { expect } from "vitest";

type Message = Record<string, unknown> & { readonly timestamp: number };
type Head = Awaited<ReturnType<RuntimeHistoryService["save"]>>;

function seeded(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return Math.floor((state / 0x80000000) * below);
  };
}

export async function clearEarlierThanTheLastBranch(
  service: () => RuntimeHistoryService,
  runIds: readonly [RunId, RunId],
): Promise<void> {
  const said = (timestamp: number): Message => ({
    role: "user",
    content: `第 ${timestamp} 句`,
    timestamp,
  });
  const first = [said(1), said(2), said(3), said(4)];
  const base = await service().save({
    runId: runIds[0],
    dataClassification: "private",
    messages: first,
  });
  const second = [...first, said(5), said(6)];
  const next = await service().save({
    runId: runIds[1],
    dataClassification: "private",
    messages: second,
    base,
  });
  const cleared = [said(1), { ...said(2), himawariClearedAt: 9 }, ...second.slice(2), said(7)];
  const head = await service().save({
    runId: runIds[0],
    dataClassification: "private",
    messages: cleared,
    base: next,
  });
  expect((await service().load(head, "private")).messages).toEqual(cleared);
  expect((await service().load(next, "private")).messages).toEqual(second);
}

export async function replayRandomRounds(
  service: () => RuntimeHistoryService,
  runIds: readonly [RunId, RunId],
  seed: number,
  rounds: number,
): Promise<void> {
  const pick = seeded(seed);
  let clock = 0;
  let messages: Message[] = [];
  let base: Head | undefined;
  for (let round = 0; round < rounds; round += 1) {
    const running = service();
    const runId = runIds[round % runIds.length] as RunId;
    const steps = 1 + pick(3);
    for (let step = 0; step < steps; step += 1) {
      clock += 1;
      messages = [...messages, { role: "user", content: `第 ${clock} 句`, timestamp: clock }];
      if (pick(3) === 0) {
        const at = pick(messages.length);
        messages = messages.map((message, index) =>
          index === at ? { ...message, himawariClearedAt: clock } : message,
        );
      }
      if (pick(12) === 0)
        messages = [
          { role: "compactionSummary", summary: `到第 ${clock} 句`, timestamp: clock },
          ...messages.slice(pick(messages.length)),
        ];
      const head: Head = await running.save({
        runId,
        dataClassification: "private",
        messages,
        ...(base ? { base } : {}),
      });
      const loaded = await service()
        .load(head, "private")
        .catch((error: unknown) => error);
      expect(loaded, `种子 ${seed}，第 ${round} 轮第 ${step} 步`).toMatchObject({ messages });
      if (step === steps - 1) base = head;
    }
  }
}
