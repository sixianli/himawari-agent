import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { createRunId } from "@himawari-agent/domain";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { ANY_PUBLIC_SITE } from "@himawari-agent/runtime-sandbox/computers";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserToolError } from "../../apps/agent-service/src/production-browser-tools.js";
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
    "searches a real site after the owner allows it, and keeps the site's cookies on the owner's disk across a restart",
    async () => {
      stepFinding.of = HARMLESS;
      const opened = await approveThenUse(
        call("call:wiki-open", {
          action: "open",
          browser: "owner",
          url: "https://en.wikipedia.org/wiki/Main_Page",
        }),
        "always",
      );
      const page = opened.value as { page: { url: string }; text: string; blockedHosts: string[] };
      expect(page.page.url).toBe("https://en.wikipedia.org/wiki/Main_Page");
      expect(computer.calls.at(-1)?.allowedDomains).toEqual([
        "en.wikipedia.org:443",
        "en.wikipedia.org:80",
      ]);
      expect(page.blockedHosts).not.toContain("en.wikipedia.org");
      const search = refOf(page.text, /^(searchbox|textbox) .*search/iu);
      const typed = await approveThenUse(
        call("call:wiki-type", {
          action: "type",
          browser: "owner",
          ref: search,
          text: "Helianthus annuus",
          submit: true,
        }),
        "this_task",
      );
      const article = typed.value as { page: { url: string; title: string }; text: string };
      expect(article.page.url).toMatch(/^https:\/\/en\.wikipedia\.org\//u);
      expect(article.text).toMatch(/sunflower/iu);
      expect((await externalContent.read(RUN_ID)).map(({ origin }) => origin)).toContain(
        "browser_page",
      );
      const read = await use(call("call:wiki-read", { action: "read", browser: "owner" }));
      expect(computer.calls.at(-1)?.allowedDomains).toEqual([]);
      expect((read.value as { text: string }).text).toMatch(/sunflower/iu);
      await computer.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
      const cookies = openQualifiedDatabase(
        path.join(home, ".himawari/browser/profile/Default/Cookies"),
      );
      const hosts = cookies.prepare("SELECT DISTINCT host_key FROM cookies").pluck().all();
      cookies.close();
      expect(hosts).toEqual(expect.arrayContaining([".wikipedia.org"]));
      const again = await use(
        call("call:wiki-after-restart", { action: "read", browser: "owner" }),
      );
      expect((again.value as { page: { url: string } }).page.url).toBe("about:blank");
      expect(await readdir(path.join(home, ".himawari/browser/profile"))).toContain("Default");
    },
    CALL_MS * 6,
  );

  it(
    "refuses a link to a site the owner has not allowed: the proxy blocks it and the tool says which site",
    async () => {
      stepFinding.of = HARMLESS;
      await approveThenUse(
        call("call:example-open", {
          action: "open",
          browser: "owner",
          url: "https://example.com/",
        }),
        "this_task",
      );
      const read = await use(call("call:example-read", { action: "read", browser: "owner" }));
      const link = refOf((read.value as { text: string }).text, /^link /u);
      const clicked = use(
        call("call:example-click", { action: "click", browser: "owner", ref: link }),
      );
      await expect(clicked).rejects.toBeInstanceOf(BrowserToolError);
      await clicked.catch((error: BrowserToolError) => {
        expect(error.code).toBe("BROWSER_SITE_NOT_ALLOWED");
        expect(error.note).toMatch(/iana\.org/u);
      });
      expect(computer.calls.at(-1)?.allowedDomains).toEqual(["example.com:443", "example.com:80"]);
    },
    CALL_MS * 4,
  );

  it(
    "[ADR-0350] loads the pictures a real page takes from another site in the no-login public browser",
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
    "[ADR-0350] reads a real site in the no-login public browser and follows its link to another site without asking the owner, even after outside pages were read",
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
      const cookies = path.join(home, ".himawari/browser/profile/Default/Cookies");
      if (existsSync(cookies)) {
        const database = openQualifiedDatabase(cookies);
        const hosts = database.prepare("SELECT DISTINCT host_key FROM cookies").pluck().all();
        database.close();
        expect(hosts).not.toContain("example.com");
      }
    },
    CALL_MS * 3,
  );

  it(
    "[ADR-0350] after outside pages were read, still asks before the public browser presses a button the owner's words do not cover",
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
