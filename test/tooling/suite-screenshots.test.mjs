import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const made = [];
afterEach(() => {
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const id = (digit) => `${String(digit).repeat(8)}-1111-2222-3333-444444444444`;

const attachment = (digit, name, extension = "png") => ({
  configurationName: "Test Scheme Action",
  deviceName: "iPhone 17",
  exportedFileName: `${id(digit)}.${extension}`,
  isAssociatedWithFailure: false,
  suggestedHumanReadableName: `${name}_0_${id(digit)}.${extension}`,
  timestamp: 1797979797 + digit,
});

const share = "EndToEndTests/testASharedScreenshotLandsInTheMainChat()";
const manifests = {
  "ui.xcresult": [
    {
      testIdentifier: "AccessibilityTests/testReport()",
      attachments: [attachment(3, "report", "json")],
    },
  ],
  "EndToEnd.xcresult": [
    {
      testIdentifier: share,
      attachments: [
        attachment(2, "main chat after cancelling a share: 没有新消息"),
        attachment(1, "shared picture in the main chat"),
      ],
    },
  ],
};

const XCRUN = `#!/usr/bin/env node
const { copyFileSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.slice(0, 3).join(" ") !== "xcresulttool export attachments") process.exit(64);
const bundle = args[args.indexOf("--path") + 1];
const out = args[args.indexOf("--output-path") + 1];
const manifest = path.join(bundle, "manifest.json");
let listed;
try {
  listed = JSON.parse(readFileSync(manifest, "utf8"));
} catch {
  process.stderr.write("Error: result bundle is damaged\\n");
  process.exit(1);
}
mkdirSync(out, { recursive: true });
for (const test of listed)
  for (const each of test.attachments)
    writeFileSync(path.join(out, each.exportedFileName), each.suggestedHumanReadableName);
copyFileSync(manifest, path.join(out, "manifest.json"));
`;

function machine() {
  const directory = mkdtempSync(path.join(tmpdir(), "suite-screenshots-test-"));
  made.push(directory);
  const bin = path.join(directory, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "xcrun"), XCRUN);
  chmodSync(path.join(bin, "xcrun"), 0o755);
  const suite = path.join(directory, "suite");
  const bundle = (at, manifest) => {
    mkdirSync(path.join(suite, at), { recursive: true });
    writeFileSync(path.join(suite, at, "manifest.json"), manifest);
  };
  const out = path.join(directory, "screenshots");
  const run = () =>
    spawnSync(process.execPath, [path.join(root, "scripts/ci/suite-screenshots.mjs"), suite, out], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}` },
    });
  return { suite, out, bundle, run };
}

describe("整套 iPhone 测试留下验收截图", () => {
  it("绿了也把用例拍的截图按用例和名字存下来，按拍的先后编号，不是图片的附件不要", () => {
    const { out, bundle, run } = machine();
    bundle("ui.xcresult", JSON.stringify(manifests["ui.xcresult"]));
    bundle("ios-e2e/EndToEnd.xcresult", JSON.stringify(manifests["EndToEnd.xcresult"]));

    const { status, stdout } = run();

    expect(status).toBe(0);
    expect(stdout).toContain("SUITE_SCREENSHOTS kept=2 unreadable=0");
    const folder = "ios-e2e.EndToEnd/EndToEndTests.testASharedScreenshotLandsInTheMainChat";
    expect(readdirSync(out)).toEqual(["ios-e2e.EndToEnd"]);
    expect(readdirSync(path.join(out, folder)).sort()).toEqual([
      "01 shared picture in the main chat.png",
      "02 main chat after cancelling a share- 没有新消息.png",
    ]);
    expect(
      readFileSync(path.join(out, folder, "01 shared picture in the main chat.png"), "utf8"),
    ).toContain("shared picture in the main chat");
  });

  it("单条重跑另出的结果包也取，两份里同名的截图都留着", () => {
    const { out, bundle, run } = machine();
    const manifest = JSON.stringify(manifests["EndToEnd.xcresult"]);
    bundle("ios-e2e/EndToEnd.xcresult", manifest);
    bundle("ios-e2e/EndToEnd-rerun.xcresult", manifest);

    expect(run().stdout).toContain("SUITE_SCREENSHOTS kept=4 unreadable=0");
    expect(readdirSync(out).sort()).toEqual(["ios-e2e.EndToEnd", "ios-e2e.EndToEnd-rerun"]);
  });

  it("有一个结果包读不出来时照实报错，别的结果包里的截图照样留下", () => {
    const { out, suite, bundle, run } = machine();
    bundle("App.xcresult", "不是 JSON");
    bundle("ios-e2e/EndToEnd.xcresult", JSON.stringify(manifests["EndToEnd.xcresult"]));

    const { status, stdout } = run();

    expect(status).toBe(1);
    expect(stdout).toContain("SUITE_SCREENSHOTS_UNREADABLE App Error: result bundle is damaged");
    expect(stdout).toContain("SUITE_SCREENSHOTS kept=2 unreadable=1");
    expect(readdirSync(out)).toEqual(["ios-e2e.EndToEnd"]);
    expect(readdirSync(suite).sort()).toEqual(["App.xcresult", "ios-e2e"]);
  });

  it("端到端测试的后台日志一起留下，结果包里的同名文件不要", () => {
    const { out, suite, bundle, run } = machine();
    bundle("ios-e2e/EndToEnd.xcresult", JSON.stringify(manifests["EndToEnd.xcresult"]));
    writeFileSync(path.join(suite, "ios-e2e/backend.log"), "REQUEST POST /browser/sign-in 200");
    writeFileSync(path.join(suite, "ios-e2e/EndToEnd.xcresult/backend.log"), "别的");

    const { status, stdout } = run();

    expect(status).toBe(0);
    expect(stdout.match(/SUITE_BACKEND_LOG .*/gu)).toEqual([
      "SUITE_BACKEND_LOG ios-e2e/backend.log",
    ]);
    expect(readFileSync(path.join(out, "ios-e2e/backend.log"), "utf8")).toContain("sign-in 200");
  });

  it("测试没跑起来、没有结果目录时是零张，不报错", () => {
    const { status, stdout } = machine().run();
    expect(status).toBe(0);
    expect(stdout).toContain("SUITE_SCREENSHOTS kept=0 unreadable=0");
  });
});
