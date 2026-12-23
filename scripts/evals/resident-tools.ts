import Database from "better-sqlite3";

const PAST_RUNS = 500;
const CALLS_PER_RUN = 2;
const INPUT_TOKENS_PER_CALL = 100_000;

export function seedResidentTools(databasePath: string, tools: readonly string[], now: Date): void {
  const database = new Database(databasePath, { fileMustExist: true });
  try {
    const agent = database.prepare("SELECT id, owner_id AS ownerId FROM agents").get() as {
      id: string;
      ownerId: string;
    };
    const model = database.prepare(
      `INSERT INTO model_usage_observations (
         owner_id, agent_id, run_id, invocation_id, purpose, source, provider, model,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cache_reported,
         occurred_at
       ) VALUES (?, ?, ?, ?, 'chat', 'agent-stream', 'eval-seed', 'eval-seed', ?, 0, 0, 0, 0, ?)`,
    );
    const tool = database.prepare(
      `INSERT INTO tool_call_observations (
         owner_id, agent_id, run_id, tool_call_id, tool, outcome, duration_ms, occurred_at
       ) VALUES (?, ?, ?, ?, ?, 'succeeded', 0, ?)`,
    );
    const occurredAt = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    database.transaction(() => {
      for (let index = 0; index < PAST_RUNS; index += 1) {
        const run = `eval-seed-run-${index}`;
        for (let call = 0; call < CALLS_PER_RUN; call += 1)
          model.run(
            agent.ownerId,
            agent.id,
            run,
            `${run}-${call}`,
            INPUT_TOKENS_PER_CALL,
            occurredAt,
          );
        for (const name of tools)
          tool.run(agent.ownerId, agent.id, run, `${run}-${name}`, name, occurredAt);
      }
    })();
  } finally {
    database.close();
  }
}
