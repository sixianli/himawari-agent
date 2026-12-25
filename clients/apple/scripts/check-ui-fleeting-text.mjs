import { readUiTestFiles } from "./check-ui-long-press.mjs";

export const fleetingTexts = [
  {
    text: "chat.copied",
    argument: "-himawari.chat.copiedSeconds",
    readBy: "HimawariChat/MessageActions.swift",
  },
];

function functionsIn(source) {
  const functions = [];
  source.split("\n").forEach((text, index) => {
    const name = text.match(/^\s*(?:@\w+\s+|private |static )*func (\w+)/)?.[1];
    if (name) functions.push({ name, line: index + 1, lines: [] });
    functions.at(-1)?.lines.push(text);
  });
  return functions.map(({ name, line, lines }) => ({ name, line, body: lines.join("\n") }));
}

export function checkFleetingTexts(files) {
  return files.flatMap(({ name: file, source }) =>
    functionsIn(source).flatMap(({ name, line, body }) =>
      fleetingTexts
        .filter(({ text, argument }) => body.includes(`"${text}"`) && !body.includes(argument))
        .map(
          ({ text, argument }) =>
            `UI_FLEETING_TEXT ${file}:${line} ${name} 等的“${text}”只停一秒多，启动 App 时要带 ${argument}，不然机器慢时会看晚`,
        ),
    ),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const problems = checkFleetingTexts(readUiTestFiles());
  for (const problem of problems) console.error(problem);
  process.exit(problems.length ? 1 : 0);
}
