import { describe, expect, it } from "vitest";
import { fileOwnTitle } from "../src/file-own-title.ts";
import { parseFileLabels } from "../src/production-file-labels.ts";

const web = { path: "trip.html", kind: "web" } as const;
const markdown = { path: "notes/trip.md", kind: "document" } as const;

describe("the title a file gives itself", () => {
  it("[ADR-0385] reads the title of a web page and decodes its characters", () => {
    expect(
      fileOwnTitle(web, "<html><head><title>\n 京都 &amp; 大阪&#x20;三日 </title></head>"),
    ).toBe("京都 & 大阪 三日");
    expect(fileOwnTitle(web, "<TITLE lang='zh'>数独</TITLE><body>")).toBe("数独");
  });

  it("[ADR-0385] does not take a drawing's title for the title of the page", () => {
    expect(
      fileOwnTitle(web, "<html><body><svg><title>closing icon</title></svg></body></html>"),
    ).toBeNull();
    expect(fileOwnTitle(web, "<title>  </title>")).toBeNull();
  });

  it("[ADR-0385] reads the front matter or the first top heading of a note", () => {
    expect(fileOwnTitle(markdown, '---\ntitle: "大阪行程"\n---\n# 别的')).toBe("大阪行程");
    expect(fileOwnTitle(markdown, "先说一句\n\n# **租房**清单 [v2](x) #\n")).toBe("租房清单 v2");
  });

  it("[ADR-0385] does not take a comment inside a code block for a heading", () => {
    expect(
      fileOwnTitle(markdown, "```sh\n# install everything\nnpm ci\n```\n## 小节\n"),
    ).toBeNull();
    expect(fileOwnTitle({ path: "run.py", kind: "code" }, "# 生成报告")).toBeNull();
  });
});

describe("what the model says about the files", () => {
  it("[ADR-0385] keeps only the files that were asked about and leaves out what it cannot read", () => {
    const labels = parseFileLabels(
      '```json\n{"files":[{"id":"a","title":" 大阪 行程 ","role":"result"},{"id":"b","title":null,"role":"working"},{"id":"c","title":"x","role":"maybe"},{"id":"other","title":"y","role":"result"}]}\n```',
      ["a", "b", "c"],
    );
    expect([...labels]).toEqual([
      ["a", { title: "大阪 行程", role: "result" }],
      ["b", { title: null, role: "working" }],
    ]);
  });

  it("[ADR-0385] refuses an answer that names none of the files", () => {
    for (const answer of ["好的", "{}", '{"files":[]}', '{"files":[{"id":"z","role":"result"}]}'])
      expect(() => parseFileLabels(answer, ["a"])).toThrow("FILE_LABELS_RESPONSE_INVALID");
  });
});
