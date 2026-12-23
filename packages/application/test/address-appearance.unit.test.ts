import { describe, expect, it } from "vitest";
import { addressAppearsIn, addressWrittenIn } from "../src/services/address-appearance.js";

const PAGE = "https://a.example/osaka?day=1";

describe("[ADR-0376] an address that already appeared word for word", () => {
  it.each([
    ["on its own", PAGE],
    ["in a Chinese sentence", `看看${PAGE}，然后告诉我`],
    ["at the end of an English sentence", `Look at ${PAGE}.`],
    ["inside JSON", `{"url":"${PAGE}","title":"x"}`],
    ["before an escaped line break", `${PAGE}\\nnext`],
    ["in a Markdown link", `[天气](${PAGE})`],
    ["without the scheme", "a.example/osaka?day=1 不错"],
  ])("counts %s", (_name, text) => {
    expect(addressAppearsIn(PAGE, [text])).toBe(true);
  });

  it("counts a trailing slash and percent-encoding as the same address", () => {
    expect(addressAppearsIn("https://a.example/", ["打开 a.example"])).toBe(true);
    expect(addressAppearsIn("https://a.example", ["https://a.example/ 首页"])).toBe(true);
    expect(
      addressAppearsIn("https://a.example/wiki/%E4%B8%9C%E4%BA%AC", ["a.example/wiki/东京"]),
    ).toBe(true);
  });

  it.each([
    ["something was added to it", `${PAGE}&d=secret`, PAGE],
    ["only a longer one appeared", "https://a.example/osaka", PAGE],
    ["another host ends the same way", "https://a.example/x", "https://bad-a.example/x"],
    ["the host belongs to a mail address", "https://a.example", "me@a.example"],
    ["the case of the path differs", "https://a.example/Osaka", "https://a.example/osaka"],
    ["nothing was said", PAGE, ""],
  ])("does not count when %s", (_name, address, text) => {
    expect(addressAppearsIn(address, [text])).toBe(false);
  });

  it("finds an address the model wrote as part of something longer", () => {
    expect(addressWrittenIn(PAGE, [`site:${PAGE}&x=1`])).toBe(true);
    expect(addressWrittenIn(PAGE, ["大阪天气"])).toBe(false);
  });
});
