import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

const sources = "clients/apple/Sources";

function repeatedDemoFileIds(files) {
  const places = new Map();
  for (const { name, text } of files)
    for (const [, id] of text.matchAll(/"(f-[a-z0-9-]+)":\s*(?:Data\(|[A-Za-z.]+\()/gu))
      places.set(id, [...(places.get(id) ?? []), name]);
  return [...places].filter(([, names]) => names.length > 1);
}

const demoFiles = readdirSync(sources, { recursive: true })
  .filter((name) => name.endsWith("Demo.swift"))
  .map((name) => ({ name, text: readFileSync(path.join(sources, name), "utf8") }));

test("演示里两份内容不同的文件不共用一个编号：打开过的文件按编号留在手机上，共用就会打开成另一份", () => {
  expect(demoFiles.some(({ text }) => text.includes('"f-notes-1": Data('))).toBe(true);
  expect(repeatedDemoFileIds(demoFiles)).toEqual([]);
});

test("12-30 那次：项目演示和文件演示都用 f-notes-1，查得出来", () => {
  const files = [
    { name: "ManageDemo.swift", text: '"f-notes-1": Data("去北海带的东西".utf8),' },
    { name: "ProjectsDemo.swift", text: 'contents: ["f-notes-1": Data("把链接发给同事。".utf8)]' },
  ];
  expect(repeatedDemoFileIds(files)).toEqual([
    ["f-notes-1", ["ManageDemo.swift", "ProjectsDemo.swift"]],
  ]);
});
