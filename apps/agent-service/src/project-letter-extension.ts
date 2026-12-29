export const PROJECT_LETTER_TOOL = "project_tell";

export const PROJECT_LETTER_KINDS = ["ask", "change", "settle", "plan"] as const;

export interface ProjectLetter {
  readonly to: string;
  readonly kind: (typeof PROJECT_LETTER_KINDS)[number];
  readonly about: string;
  readonly text: string;
  readonly answers?: string;
}

export function projectLetterExtension(wording: {
  readonly description: string;
  readonly sent: string;
}): string {
  return `import { Type } from "typebox";

const WORDS = ${JSON.stringify(wording)};

export default function letters(pi) {
  pi.registerTool({
    name: ${JSON.stringify(PROJECT_LETTER_TOOL)},
    label: "带话",
    description: WORDS.description,
    promptSnippet: WORDS.description,
    parameters: Type.Object({
      to: Type.String({ minLength: 1, maxLength: 200 }),
      kind: Type.Union(${JSON.stringify(PROJECT_LETTER_KINDS)}.map((kind) => Type.Literal(kind))),
      about: Type.String({ minLength: 1, maxLength: 400 }),
      text: Type.String({ minLength: 1 }),
      answers: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    }),
    async execute(_toolCallId, params) {
      return { content: [{ type: "text", text: WORDS.sent }], details: params };
    },
  });
}
`;
}
