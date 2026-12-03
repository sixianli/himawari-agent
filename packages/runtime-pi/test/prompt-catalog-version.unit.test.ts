import { promptCatalogEntries } from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { promptCatalogVersion, promptCatalogVersionOf } from "../src/prompt-catalog-version.js";

describe("[ADR-0321] prompt catalog version", () => {
  it("is a stable digest of every entry's id and text", () => {
    const entries = promptCatalogEntries();
    expect(entries.length).toBeGreaterThan(40);
    expect(promptCatalogVersion()).toMatch(/^[0-9a-f]{64}$/);
    expect(promptCatalogVersion()).toBe(promptCatalogVersionOf(entries));
  });

  it("REVERSE: changes when one entry's text changes, when an entry is removed and when one is renamed", () => {
    const entries = promptCatalogEntries();
    const base = promptCatalogVersionOf(entries);
    const [first, ...rest] = entries;
    if (!first) throw new Error("catalog is empty");
    const edited = { ...first, segments: [{ kind: "text" as const, text: "改过的文字" }] };
    expect(promptCatalogVersionOf([edited, ...rest])).not.toBe(base);
    expect(promptCatalogVersionOf(rest)).not.toBe(base);
    expect(promptCatalogVersionOf([{ ...first, id: `${first.id}.renamed` }, ...rest])).not.toBe(
      base,
    );
  });

  it("does not change between two reads of the same catalog", () => {
    expect(promptCatalogVersionOf(promptCatalogEntries())).toBe(
      promptCatalogVersionOf(promptCatalogEntries()),
    );
  });
});
