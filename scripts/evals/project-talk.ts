import Database from "better-sqlite3";

export interface ProjectTalkSeen {
  readonly words: number;
  readonly wordsPerProject: readonly number[];
  readonly questions: number;
}

const FINISHED = ["completed", "failed", "cancelled"];

function reading<Value>(databasePath: string, read: (database: Database.Database) => Value): Value {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    return read(database);
  } finally {
    database.close();
  }
}

export function nobodyIsTalking(databasePath: string): boolean {
  return reading(databasePath, (database) => {
    const { talking } = database
      .prepare(
        `SELECT
           (SELECT count(*) FROM runs run
            WHERE run.status NOT IN (${FINISHED.map(() => "?").join(", ")})
              AND run.thread_id NOT IN (SELECT thread_id FROM project_lines))
           + (SELECT count(*) FROM inbox_events event
              WHERE event.status NOT IN ('done', 'failed')
                AND coalesce(event.thread_id, '') NOT IN (SELECT thread_id FROM project_lines))
           AS talking`,
      )
      .get(...FINISHED) as { talking: number };
    return talking === 0;
  });
}

export function readProjectTalk(databasePath: string): ProjectTalkSeen {
  return reading(databasePath, (database) => {
    const talk = database
      .prepare(
        `SELECT (SELECT count(*) FROM project_words) AS words,
                (SELECT count(*) FROM project_questions) AS questions`,
      )
      .get() as Omit<ProjectTalkSeen, "wordsPerProject">;
    const wordsPerProject = database
      .prepare(
        `SELECT (SELECT count(*) FROM project_words WHERE project_id = projects.id)
         FROM projects ORDER BY created_at, id`,
      )
      .pluck()
      .all() as number[];
    return { ...talk, wordsPerProject };
  });
}
