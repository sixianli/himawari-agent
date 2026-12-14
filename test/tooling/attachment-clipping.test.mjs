import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ALLOWLIST_PATH,
  check,
  inScope,
  SCOPES,
} from "../../scripts/check-attachment-clipping.mjs";

const CHAT = "clients/apple/Sources/HimawariCore/ChatAttachments.swift";
const ROUTES = "packages/platform-node/src/device-api-routes.ts";

function run(sources, allowlist = {}) {
  return check(Object.keys(sources), (file) => sources[file], allowlist);
}

describe("附件不许按字符数截断", () => {
  it("[I-261213-bbux] 拦下 iPhone 发 2.5 MB 文件时把内容截到上限、再打上 truncated 标记的那段写法", () => {
    const problems = run({
      [CHAT]: [
        "                let clipped = MessageAttachments.clip(body, characters: limits.textCharacters)",
        "                content = clipped.text",
      ].join("\n"),
    });
    expect(problems).toEqual([`ATTACHMENT_CLIPPING ${CHAT} allowed=0 found=2`]);
  });

  it("[I-261213-bbux] 拦下服务端按 256K 字符上限收附件、超出就截的写法", () => {
    const problems = run({
      [ROUTES]: "    textCharacters: Math.min(CHAT_ATTACHMENT_TEXT_CHARACTERS, room),",
    });
    expect(problems).toEqual([`ATTACHMENT_CLIPPING ${ROUTES} allowed=0 found=2`]);
  });

  it("名单里的旧写法只许减少：删掉一处却没改名单也报出来", () => {
    expect(run({ [ROUTES]: "x" }, { [ROUTES]: 1 })).toEqual([
      `ATTACHMENT_CLIPPING_ALLOWLIST_SHRINK ${ROUTES} allowed=1 found=0`,
    ]);
    expect(run({ [ROUTES]: "textCharacters" }, { [ROUTES]: 1 })).toEqual([]);
  });

  it("反向：测试文件和按字节分块上传的新写法不算", () => {
    expect(
      run({
        "clients/apple/Tests/HimawariCoreTests/ChatAttachmentTests.swift": "textCharacters",
        "apps/agent-service/src/production-chat-files.ts": "const chunkBytes = 786_048;",
      }),
    ).toEqual([]);
  });

  it("仓库现状通过检查", () => {
    const files = execFileSync("git", ["ls-files", ...SCOPES], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    expect(files.filter(inScope).length).toBeGreaterThan(0);
    const allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8"));
    expect(check(files, (file) => readFileSync(file, "utf8"), allowlist)).toEqual([]);
  });
});
