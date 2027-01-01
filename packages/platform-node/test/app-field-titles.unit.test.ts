import { describe, expect, it } from "vitest";
import { appToolTitle, schemaTitles } from "../src/app-connections.js";

describe("[ADR-0385] titles a connected app gives its own fields", () => {
  it("collects titles at every level of what a tool takes and returns, the first one winning", () => {
    expect(
      schemaTitles([
        {
          type: "object",
          properties: {
            issue: {
              type: "object",
              title: "Issue",
              properties: { id: { type: "string", title: "Issue ID" } },
            },
            labels: {
              type: "array",
              items: { anyOf: [{ properties: { color: { title: " Color " } } }] },
            },
          },
        },
        { properties: { id: { title: "Something else" }, url: { title: "Link" } } },
      ]),
    ).toEqual({ issue: "Issue", id: "Issue ID", color: "Color", url: "Link" });
  });

  it("[reverse] ignores fields without a title, titles that are not text, and a field called title", () => {
    expect(
      schemaTitles([
        undefined,
        "schema",
        { properties: { title: { type: "string" }, state: { title: 3 }, note: { title: " " } } },
      ]),
    ).toEqual({});
  });
});

describe("[ADR-0421] what a connected app's own tool is called in front of the owner", () => {
  it("takes the name the app gives it, wherever the app wrote it", () => {
    expect(appToolTitle({ name: "create_issue", title: " New issue " })).toBe("New issue");
    expect(appToolTitle({ name: "create_issue", annotations: { title: "Open an issue" } })).toBe(
      "Open an issue",
    );
  });

  it("[reverse] spells out a bare program name instead of showing it", () => {
    expect(appToolTitle({ name: "create_pull_request" })).toBe("Create pull request");
    expect(appToolTitle({ name: "search-files", title: "  " })).toBe("Search files");
    expect(appToolTitle({ name: "listEvents" })).toBe("List events");
  });
});
