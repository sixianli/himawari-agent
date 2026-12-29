export const PROJECT_LETTER_TOOL = "project_tell";

export const PROJECT_LETTER_KINDS = ["ask", "change", "settle", "plan"] as const;

export interface ProjectLetter {
  readonly to: string;
  readonly kind: (typeof PROJECT_LETTER_KINDS)[number];
  readonly about: string;
  readonly text: string;
  readonly answers?: string;
}

export const PROJECT_STEPS_TOOL = "project_steps";

const STEPS_LIMIT = 40;
const STEP_LENGTH = 200;

export interface ProjectStep {
  readonly text: string;
  readonly done: boolean;
}

interface ToolWording {
  readonly description: string;
  readonly sent: string;
}

export function projectLetterExtension(wording: {
  readonly letters: ToolWording;
  readonly steps: ToolWording;
}): string {
  return `import { Type } from "typebox";

const WORDS = ${JSON.stringify(wording)};

export default function letters(pi) {
  pi.registerTool({
    name: ${JSON.stringify(PROJECT_LETTER_TOOL)},
    label: "带话",
    description: WORDS.letters.description,
    promptSnippet: WORDS.letters.description,
    parameters: Type.Object({
      to: Type.String({ minLength: 1, maxLength: 200 }),
      kind: Type.Union(${JSON.stringify(PROJECT_LETTER_KINDS)}.map((kind) => Type.Literal(kind))),
      about: Type.String({ minLength: 1, maxLength: 400 }),
      text: Type.String({ minLength: 1 }),
      answers: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    }),
    async execute(_toolCallId, params) {
      return { content: [{ type: "text", text: WORDS.letters.sent }], details: params };
    },
  });
  pi.registerTool({
    name: ${JSON.stringify(PROJECT_STEPS_TOOL)},
    label: "步骤",
    description: WORDS.steps.description,
    promptSnippet: WORDS.steps.description,
    parameters: Type.Object({
      steps: Type.Array(
        Type.Object({
          text: Type.String({ minLength: 1, maxLength: ${STEP_LENGTH} }),
          done: Type.Boolean(),
        }),
        { minItems: 1, maxItems: ${STEPS_LIMIT} },
      ),
    }),
    async execute(_toolCallId, params) {
      return { content: [{ type: "text", text: WORDS.steps.sent }], details: params };
    },
  });
}
`;
}
