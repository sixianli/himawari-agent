import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { CHAT_ATTACHMENTS_PER_MESSAGE } from "../../packages/gateway-contracts/src/chat-attachments.ts";

const plist = readFileSync(
  path.join(import.meta.dirname, "../../clients/apple/App/ShareExtension/Info.plist"),
  "utf8",
);

const ceiling = (key: string) => {
  const found = new RegExp(`<key>${key}</key>\\s*<integer>(\\d+)</integer>`, "u").exec(plist);
  if (!found?.[1]) throw new Error(`${key} is missing from the share extension Info.plist`);
  return Number(found[1]);
};

it("[ADR 0355] the share sheet offers Himawari for at least as many pictures as the server takes in one message", () => {
  expect(ceiling("NSExtensionActivationSupportsImageWithMaxCount")).toBeGreaterThanOrEqual(
    CHAT_ATTACHMENTS_PER_MESSAGE,
  );
  expect(ceiling("NSExtensionActivationSupportsAttachmentsWithMaxCount")).toBeGreaterThanOrEqual(
    CHAT_ATTACHMENTS_PER_MESSAGE,
  );
});

it("[ADR 0427] the share sheet offers Himawari for files, so an exported LINE chat can be handed over", () => {
  expect(ceiling("NSExtensionActivationSupportsFileWithMaxCount")).toBeGreaterThanOrEqual(
    CHAT_ATTACHMENTS_PER_MESSAGE,
  );
});
