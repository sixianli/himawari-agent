import { questionSha256 } from "../evals/suites.mjs";

const SHOWN = 3;
const TITLE_LIMIT = 120;
const QUOTED_LIMIT = 60;

function clipped(text) {
  const line = [...text.replace(/\s+/gu, " ").trim()];
  return line.length <= QUOTED_LIMIT ? line.join("") : `${line.slice(0, QUOTED_LIMIT).join("")}…`;
}

function wordsOf(dataset) {
  const texts = new Map([
    ...(dataset.memories ?? []).map(({ id, text }) => [id, text]),
    ...(dataset.turns ?? []).map(({ id, owner }) => [id, owner]),
  ]);
  const quote = (ids) =>
    ids
      .slice(0, SHOWN)
      .map((id) => {
        if (!texts.has(id)) throw new Error(`EVAL_QUESTION_WORDS_MISSING ${id}`);
        return `“${clipped(texts.get(id))}”`;
      })
      .join("、");
  return dataset.turns
    ? {
        needless: "不用翻旧对话，却翻出了那次说的",
        wanted: (ids) => `该翻出那次说的${quote(ids)}`,
        none: "结果什么都没翻出",
        instead: "结果翻出的是",
        nothing: "不用翻旧对话",
        quote,
      }
    : {
        needless: "不用想起什么，却想起了",
        wanted: (ids) => `该想起${quote(ids)}`,
        none: "结果什么都没想起",
        instead: "结果想起的是",
        nothing: "不用想起什么",
        quote,
      };
}

function titleOf(query, words) {
  const last = query.before?.at(-1);
  const text = last ? `${query.text.trim()}（接着：${last.text.trim()}）` : query.text.trim();
  if (!text.includes("\n") && [...text].length <= TITLE_LIMIT) return text;
  const target =
    query.expected.length === 0 ? words.nothing : words.wanted(query.expected.slice(0, 1));
  return `一段 ${[...text].length} 字的长消息，${target}`;
}

function reasonOf(query, returned, words) {
  const got = returned.map((item) => item.id);
  if (query.expected.length === 0) return `${words.needless}${words.quote(got)}`;
  return `${words.wanted(query.expected)}，${got.length === 0 ? words.none : `${words.instead}${words.quote(got)}`}`;
}

export function retrievalQuestions(round, { file, dataset }) {
  const queries = new Map(dataset.queries.map((query) => [query.id, query]));
  const words = wordsOf(dataset);
  return round.questions.map((question) => {
    const query = queries.get(question.id);
    const ok = question.hit === null ? question.returned.length === 0 : question.hit;
    return {
      id: `${file}#${question.id}`,
      sha256: questionSha256(query),
      ok,
      title: titleOf(query, words),
      kind: query.kind,
      ...(ok ? {} : { reason: reasonOf(query, question.returned, words) }),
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
