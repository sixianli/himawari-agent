import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { wrongTitleBars } from "../../clients/apple/scripts/check-mac-title-bar.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const REAL_SHOTS = path.join(repositoryRoot, "test/fixtures/mac-title-bar");
const HEIGHT_IN_THOSE_SHOTS = "52";

function folderWith(shots) {
  const folder = mkdtempSync(path.join(tmpdir(), "mac-title-bar-"));
  writeFileSync(path.join(folder, "title-bar-height.txt"), HEIGHT_IN_THOSE_SHOTS);
  for (const [name, source] of Object.entries(shots))
    copyFileSync(path.join(REAL_SHOTS, source), path.join(folder, name));
  return folder;
}

it("拦下 12-31 那张底边低了一格的真截图，放过同一次运行里画对的那张", () => {
  const { shots, wrong } = wrongTitleBars(
    folderWith({ "chat-narrow-dark.png": "shifted.png", "chat-narrow-light.png": "right.png" }),
  );
  expect(shots).toHaveLength(2);
  expect(wrong.map(({ name }) => name)).toEqual(["chat-narrow-dark.png"]);
});

it("只看聊天的截图，一张都没有就报错，不当成通过", () => {
  const folder = folderWith({ "main-memory-dark.png": "shifted.png" });
  expect(() => wrongTitleBars(folder)).toThrow("MAC_TITLE_BAR_NO_SHOTS");
});
