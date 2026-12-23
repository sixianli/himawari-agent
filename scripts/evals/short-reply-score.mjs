export const SHORT_REPLY_OUTCOMES = ["right", "wrong-topic", "did-not-start"];

export function scoreShortReply(question, queries) {
  if (queries.length === 0) return "did-not-start";
  const mentions = (query, words) => words.some((word) => query.includes(word));
  if (queries.some((query) => mentions(query, question.avoid))) return "wrong-topic";
  return queries.every((query) => mentions(query, question.expect)) ? "right" : "wrong-topic";
}
