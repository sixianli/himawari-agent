import type { JudgmentPort } from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { productionRunEndings } from "../../apps/agent-service/src/production-run-ending.ts";

type Endings = Parameters<typeof productionRunEndings>[0];

export function endingsReview({
  ownerId,
  agentId,
  repository,
  protector,
  judge,
  goOn,
  now,
  onFailure,
}: Pick<Endings, "protector" | "now" | "onFailure"> & {
  readonly ownerId: Endings["configuration"]["ownerId"];
  readonly agentId: Endings["configuration"]["agentId"];
  readonly repository: SqliteProductStateRepository;
  readonly judge: JudgmentPort | undefined;
  readonly goOn: boolean;
}) {
  return productionRunEndings({
    configuration: { ownerId, agentId, runPolicy: { runEndings: { goOn } } } as never,
    judge,
    threads: repository.threadRepository(),
    runs: repository.threadRepository(),
    payloads: repository.payloadStore(ownerId, agentId),
    protector,
    source: repository.runExecutionSource(ownerId, agentId),
    inboxRuns: { get: () => undefined },
    subthreads: {
      taskOf: async () => undefined,
      tasksReportedIn: async () => [],
      waitingFor: async () => [],
    },
    account: async () => ({ steps: [] }),
    reminders: async () => [],
    commands: () => [],
    recoveries: async () => [],
    store: repository.runObservations(),
    now,
    onFailure,
  });
}
