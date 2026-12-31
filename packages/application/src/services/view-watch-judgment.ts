import {
  VIEW_DANGER_QUESTION,
  VIEW_WATCH_DOING_QUESTION,
  VIEW_WATCH_WAITING_QUESTION,
} from "@himawari-agent/prompt-catalog";
import type {
  JudgmentAnswer,
  JudgmentAsk,
  JudgmentPicture,
  JudgmentPort,
} from "../ports/judgment.js";

export interface ViewWatch {
  readonly kind: "doing" | "waiting";
  readonly step: string;
  readonly right: string;
  readonly wrong: string;
  readonly often: string;
}

export interface ViewWatchSeen {
  readonly toSpeakAbout: JudgmentAnswer | null;
  readonly danger: JudgmentAnswer;
}

const DANGER: JudgmentAsk<"danger_now" | "no_danger"> = {
  instructions: VIEW_DANGER_QUESTION.text,
  choices: ["danger_now", "no_danger"],
};

const WATCHED: Readonly<Record<ViewWatch["kind"], JudgmentAsk & { readonly speakOn: string }>> = {
  doing: {
    instructions: VIEW_WATCH_DOING_QUESTION.text,
    choices: ["wrong", "not_wrong", "cannot_tell"],
    speakOn: "wrong",
  },
  waiting: {
    instructions: VIEW_WATCH_WAITING_QUESTION.text,
    choices: ["happened", "not_yet", "cannot_tell"],
    speakOn: "happened",
  },
};

function sureOf(chances: Readonly<Record<string, number>>, choice: string): JudgmentAnswer {
  return { choice, confidence: chances[choice] ?? 0 };
}

export async function judgeWatchedView(
  judge: Pick<JudgmentPort, "judgeTogether">,
  watch: ViewWatch | null,
  pictures: readonly JudgmentPicture[],
  signal?: AbortSignal,
): Promise<ViewWatchSeen> {
  if (watch === null) {
    const { danger } = await judge.judgeTogether(
      { kind: "viewWatch", asks: { danger: DANGER }, data: {}, pictures },
      signal,
    );
    return { toSpeakAbout: null, danger: sureOf(danger.chances, "danger_now") };
  }
  const { kind, ...told } = watch;
  const { speakOn, ...watched } = WATCHED[kind];
  const answers = await judge.judgeTogether(
    { kind: "viewWatch", asks: { watched, danger: DANGER }, data: { watch: told }, pictures },
    signal,
  );
  return {
    toSpeakAbout: sureOf(answers.watched.chances, speakOn),
    danger: sureOf(answers.danger.chances, "danger_now"),
  };
}
