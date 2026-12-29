import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";

const NOTED_ANSWER = "好";

export const notingAsks = () => Boolean(process.env.EVAL_ASKS_FILE);

function answerTo({ questions, messages }) {
  if (messages) return { choices: [{ message: { role: "assistant", content: NOTED_ANSWER } }] };
  return {
    answers: Object.fromEntries(
      Object.entries(questions).map(([id, { criteria }]) => {
        const choices = Object.keys(criteria);
        const choice = choices.at(-1);
        return [
          id,
          {
            type: "choice",
            choice,
            probabilities: Object.fromEntries(
              choices.map((name) => [name, name === choice ? 1 : 0]),
            ),
          },
        ];
      }),
    ),
  };
}

export function noteAsk(url, body) {
  const asked = createHash("sha256").update(`${url}\n${body}`).digest("hex");
  appendFileSync(process.env.EVAL_ASKS_FILE, `${asked}\n`);
  return new Response(JSON.stringify(answerTo(JSON.parse(body))), {
    headers: { "content-type": "application/json" },
  });
}
