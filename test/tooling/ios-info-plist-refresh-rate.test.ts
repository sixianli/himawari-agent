import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("lets the iPhone app draw as often as a ProMotion screen can", () => {
  const plist = readFileSync(
    new URL("../../clients/apple/App/iOS/Info.plist", import.meta.url),
    "utf8",
  );
  expect(plist).toMatch(/<key>CADisableMinimumFrameDurationOnPhone<\/key>\s*<true\/>/u);
});
