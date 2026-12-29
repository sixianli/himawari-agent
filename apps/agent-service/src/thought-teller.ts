import type { PhoneTalkModelPort } from "@himawari-agent/application/runtime-port";
import { THOUGHT_TOLD } from "@himawari-agent/prompt-catalog";
import type { AnswersInTime } from "@himawari-agent/runtime-pi";

const QUESTION_CHARACTERS = 2_000;
const THOUGHT_CHARACTERS = 6_000;
const SHOWN_CHARACTERS = 60;

export function shownThought(written: string): string | null {
  const words = written.replace(/\s+/gu, " ").trim();
  return words === "" || [...words].length > SHOWN_CHARACTERS ? null : words;
}

export function thoughtTeller(options: {
  readonly talk: (modelRef: string) => PhoneTalkModelPort;
  readonly modelRefFor: (modelRef: string) => string;
}): NonNullable<AnswersInTime["tellThought"]> {
  return async ({ question, thought, modelRef }, signal) => {
    const written = await options.talk(options.modelRefFor(modelRef)).next(
      {
        system: THOUGHT_TOLD.text,
        messages: [
          {
            role: "user",
            content: JSON.stringify({
              question: question.slice(0, QUESTION_CHARACTERS),
              thought: thought.slice(-THOUGHT_CHARACTERS),
            }),
          },
        ],
      },
      signal,
      () => undefined,
    );
    return shownThought(written);
  };
}
