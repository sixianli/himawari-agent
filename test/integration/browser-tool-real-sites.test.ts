import { readdir } from "node:fs/promises";
import path from "node:path";
import { createRunId } from "@himawari-agent/domain";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { ANY_PUBLIC_SITE } from "@himawari-agent/runtime-sandbox/computers";
import { afterEach, describe, expect, it } from "vitest";
import {
  approveThenUse,
  CALL_MS,
  call,
  computer,
  externalContent,
  home,
  installBrowserToolHarness,
  pendingCount,
  refOf,
  stepFinding,
  use,
} from "../fixtures/browser-tool-harness.ts";
import { RUN_ID } from "../fixtures/sqlite-capability-invocation-fixture.js";

installBrowserToolHarness();

const NOT_JUDGED = stepFinding.of;
const HARMLESS: typeof stepFinding.of = () => ({ confirmed: false, outsideEffect: "none" });

afterEach(() => {
  stepFinding.of = NOT_JUDGED;
});

describe("browser tool on real sites in the owner's own computer", () => {
  it(
    "searches a real site and keeps the site's cookies on the owner's disk across a restart",
    async () => {
      stepFinding.of = HARMLESS;
      const opened = await use(
        call("call:wiki-open", {
          action: "open",
          url: "https://en.wikipedia.org/wiki/Main_Page",
        }),
      );
      const page = opened.value as { page: { url: string }; text: string; blockedHosts: string[] };
      expect(page.page.url).toBe("https://en.wikipedia.org/wiki/Main_Page");
      expect(computer.calls.at(-1)?.allowedDomains).toEqual([ANY_PUBLIC_SITE]);
      expect(page.blockedHosts).not.toContain("en.wikipedia.org");
      const search = refOf(page.text, /^(searchbox|textbox) .*search/iu);
      const typed = await use(
        call("call:wiki-type", {
          action: "type",
          ref: search,
          text: "Helianthus annuus",
          submit: true,
        }),
      );
      expect(await pendingCount()).toBe(0);
      const article = typed.value as { page: { url: string; title: string }; text: string };
      expect(article.page.url).toMatch(/^https:\/\/en\.wikipedia\.org\//u);
      expect(article.text).toMatch(/sunflower/iu);
      expect((await externalContent.read(RUN_ID)).map(({ origin }) => origin)).toContain(
        "browser_page",
      );
      const read = await use(call("call:wiki-read", { action: "read" }));
      expect((read.value as { text: string }).text).toMatch(/sunflower/iu);
      await computer.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
      const cookies = openQualifiedDatabase(
        path.join(home, ".himawari/browser/profile/Default/Cookies"),
      );
      const hosts = cookies.prepare("SELECT DISTINCT host_key FROM cookies").pluck().all();
      cookies.close();
      expect(hosts).toEqual(expect.arrayContaining([".wikipedia.org"]));
      const again = await use(call("call:wiki-after-restart", { action: "read" }));
      expect((again.value as { page: { url: string } }).page.url).toMatch(
        /^https:\/\/en\.wikipedia\.org\//u,
      );
      expect(await readdir(path.join(home, ".himawari/browser/profile"))).toContain("Default");
    },
    CALL_MS * 6,
  );

  it(
    "[ADR-0350] loads the pictures a real page takes from another site",
    async () => {
      const opened = await use(
        call("call:public-wiki-open", {
          action: "open",
          url: "https://en.wikipedia.org/wiki/Sunflower",
        }),
      );
      const page = opened.value as { page: { url: string }; blockedHosts: string[] };
      expect(new URL(page.page.url).hostname).toBe("en.wikipedia.org");
      expect(page.blockedHosts).toEqual([]);
      expect(computer.calls.at(-1)?.allowedDomains).toEqual([ANY_PUBLIC_SITE]);
    },
    CALL_MS * 2,
  );

  it(
    "[ADR-0350] reads a real site and follows its link to another site without asking the owner, even after outside pages were read",
    async () => {
      await externalContent.mark(createRunId(RUN_ID), "browser_page");
      const opened = await use(
        call("call:public-example-open", { action: "open", url: "https://example.com/" }),
      );
      const page = opened.value as { page: { url: string }; text: string };
      expect(page.page.url).toBe("https://example.com/");
      const link = refOf(page.text, /^link /u);
      const clicked = await use(call("call:public-example-click", { action: "click", ref: link }));
      expect(new URL((clicked.value as { page: { url: string } }).page.url).hostname).toMatch(
        /(^|\.)iana\.org$/u,
      );
      expect(computer.calls.at(-1)?.allowedDomains).toEqual([ANY_PUBLIC_SITE]);
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS * 3,
  );

  it(
    "[ADR-0350] after outside pages were read, still asks before the browser presses a button the owner's words do not cover",
    async () => {
      const opened = await use(
        call("call:public-button-open", {
          action: "open",
          url: "https://the-internet.herokuapp.com/add_remove_elements/",
        }),
      );
      const button = refOf((opened.value as { text: string }).text, /^button .*add element/iu);
      const before = computer.calls.length;
      const clicked = await approveThenUse(
        call("call:public-button-click", { action: "click", ref: button }),
      );
      expect(computer.calls.length).toBeGreaterThan(before);
      expect((clicked.value as { text?: string }).text ?? "").toMatch(/delete/iu);
    },
    CALL_MS * 3,
  );
});
