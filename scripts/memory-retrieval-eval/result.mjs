import { questionSha256 } from "../evals/suites.mjs";

const SHOWN = 3;
const TITLE_LIMIT = 120;

function titleOf(query) {
  const last = query.before?.at(-1);
  const text = last ? `${query.text.trim()}（接着：${last.text.trim()}）` : query.text.trim();
  if (!text.includes("\n") && [...text].length <= TITLE_LIMIT) return text;
  const target =
    query.expected.length === 0 ? "不该找回任何记忆" : `应找回 ${query.expected.join("、")}`;
  return `一段 ${[...text].length} 字的长消息，${target}`;
}

function reasonOf(query, returned) {
  const got =
    returned.length === 0
      ? "实际什么都没找回"
      : `实际找回 ${returned
          .slice(0, SHOWN)
          .map((item) => item.id)
          .join("、")}`;
  return query.expected.length === 0
    ? `不该找回任何记忆，${got}`
    : `该找回 ${query.expected.join("、")}，${got}`;
}

export function retrievalQuestions(round, { file, dataset }) {
  const queries = new Map(dataset.queries.map((query) => [query.id, query]));
  return round.questions.map((question) => {
    const query = queries.get(question.id);
    const ok = question.hit === null ? question.returned.length === 0 : question.hit;
    return {
      id: `${file}#${question.id}`,
      sha256: questionSha256(query),
      ok,
      title: titleOf(query),
      kind: query.kind,
      ...(ok ? {} : { reason: reasonOf(query, question.returned) }),
    };
  });
}

export function questionsOverRuns(outcomes, sources) {
  const byQuestion = new Map();
  for (const outcome of outcomes) {
    const key = `${outcome.set}#${outcome.id}`;
    byQuestion.set(key, [...(byQuestion.get(key) ?? []), outcome]);
  }
  return [...byQuestion.values()].flatMap((runs) => {
    const { set, id, ok, expected, picked } = runs.find((run) => !run.ok) ?? runs[0];
    return retrievalQuestions(
      {
        questions: [
          {
            id,
            hit: expected.length === 0 ? null : ok,
            returned: picked.map((one) => ({ id: one })),
          },
        ],
      },
      sources[set],
    ).map((question) => ({
      ...question,
      trials: runs.length,
      passes: runs.filter((run) => run.ok).length,
    }));
  });
}
