import { describe, expect, it } from "vitest";
import { matchesMailQuery, type SearchableMail } from "../src/own-mail-query.ts";

const NOW = "2026-12-22T00:00:00.000Z";
const mail: SearchableMail = {
  from: "Tanaka Salon <tanaka@salon.example>",
  to: ["himawari@siyi.win"],
  subject: "Your booking on Saturday",
  text: "Can you come at 3 pm instead?",
  files: ["map.pdf"],
  receivedAt: "2026-12-20T03:00:00.000Z",
  sent: false,
};

describe("searching Himawari's own mailbox the way Gmail is searched", () => {
  it.each([
    ["from:tanaka@salon.example"],
    ["FROM:Tanaka"],
    ["to:himawari@siyi.win booking"],
    ["subject:booking"],
    ['subject:"on saturday"'],
    ["3 pm"],
    ["has:attachment"],
    ["filename:map.pdf"],
    ["in:inbox"],
    ["-from:suzuki"],
    ["suzuki OR booking"],
    ["{from:suzuki from:tanaka} saturday"],
    ["(booking saturday)"],
    [`after:${Date.parse("2026-12-20T03:00:00.000Z") / 1000}`],
    [`before:${Date.parse("2026-12-20T03:00:01.000Z") / 1000}`],
    ["newer_than:3d"],
  ])("[ADR-0382] %s finds the mail", (query) => {
    expect(matchesMailQuery(query, mail, NOW)).toBe(true);
  });

  it.each([
    ["from:suzuki"],
    ["subject:instead"],
    ["booking suzuki"],
    ["-saturday"],
    ["in:sent"],
    ["filename:bill.pdf"],
    ["label:work"],
    ["category:promotions"],
    ["suzuki OR yamada"],
    [`after:${Date.parse("2026-12-20T03:00:01.000Z") / 1000}`],
    [`before:${Date.parse("2026-12-20T03:00:00.000Z") / 1000}`],
    ["newer_than:1d"],
    ["older_than:3d"],
  ])("[ADR-0382] REVERSE: %s does not find it", (query) => {
    expect(matchesMailQuery(query, mail, NOW)).toBe(false);
  });
});
