import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkReleaseScripts,
  checkRepository,
  checkSources,
  outsideDebug,
} from "../../clients/apple/scripts/check-virtual-passkeys.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const read = (file) => readFileSync(path.join(repositoryRoot, file), "utf8");

describe("虚拟通行密钥验证器编不进正式版", () => {
  it("仓库现在通过：验证器和它的启动开关都只在 #if DEBUG 里，两个正式版出包脚本都查成品", () => {
    expect(checkRepository()).toEqual([]);
  });

  it("把 App 里接上验证器的那几行挪出 #if DEBUG 就失败", () => {
    const file = "clients/apple/Sources/HimawariShell/AppModel.swift";
    const source = read(file);
    const guarded =
      "        #if DEBUG\n        let given: PasskeyCeremony? = passkeys ?? VirtualPasskeys.launched()\n        #else\n        let given: PasskeyCeremony? = passkeys\n        #endif\n";
    expect(source).toContain(guarded);
    const unguarded = source.replace(
      guarded,
      "        let given: PasskeyCeremony? = passkeys ?? VirtualPasskeys.launched()\n",
    );
    const errors = checkSources([{ file, source: unguarded }]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(
      /^VIRTUAL_PASSKEYS_OUTSIDE_DEBUG clients\/apple\/Sources\/HimawariShell\/AppModel\.swift:\d+ /u,
    );
  });

  it("验证器文件去掉外层 #if DEBUG 就失败", () => {
    const file = "clients/apple/Sources/HimawariCore/VirtualPasskeys.swift";
    const source = read(file);
    expect(source.startsWith("#if DEBUG\n")).toBe(true);
    const unguarded = source.replace(/^#if DEBUG\n/u, "").replace(/#endif\n$/u, "");
    expect(checkSources([{ file, source: unguarded }]).length).toBeGreaterThan(0);
  });

  it("#else 分支、|| 条件、别的条件里出现都算漏进正式版；!DEBUG 的 #else 分支算调试版", () => {
    expect(outsideDebug("#if DEBUG\nlet a = 1\n#else\nVirtualPasskeys()\n#endif\n")).toEqual([4]);
    expect(
      outsideDebug("#if DEBUG || targetEnvironment(simulator)\nVirtualPasskeys()\n#endif\n"),
    ).toEqual([2]);
    expect(outsideDebug("#if os(iOS)\nVirtualPasskeys()\n#endif\n")).toEqual([2]);
    expect(outsideDebug("#if !DEBUG\nlet a = 1\n#else\nVirtualPasskeys()\n#endif\n")).toEqual([]);
    expect(
      outsideDebug(
        '#if os(iOS)\n#if DEBUG\nlet k = "HIMAWARI_VIRTUAL_PASSKEY_ORIGIN"\n#endif\n#endif\n',
      ),
    ).toEqual([]);
    expect(outsideDebug("#if DEBUG && os(iOS)\nVirtualPasskeys()\n#endif\n")).toEqual([]);
  });

  it("摆好的镜头、屏幕和麦克风挪出 #if DEBUG 也失败，真的用户永远看不到录像", () => {
    const file = "clients/apple/Sources/HimawariShell/SightCamera.swift";
    const source = read(file);
    expect(checkSources([{ file, source }])).toEqual([]);
    const bare = source.replace(/^ *#(if DEBUG|endif)\n/gmu, "");
    expect(checkSources([{ file, source: bare }]).length).toBeGreaterThan(0);
  });

  it("只在测试目标里用不受限制，测试目标不进安装包", () => {
    expect(
      checkSources([
        {
          file: "clients/apple/App/UITests/EndToEndSupport.swift",
          source: 'let k = "HIMAWARI_VIRTUAL_PASSKEY_ORIGIN"\n',
        },
        {
          file: "clients/apple/Tests/HimawariCoreTests/X.swift",
          source: 'VirtualPasskeys(origin: "")\n',
        },
      ]),
    ).toEqual([]);
  });

  it("出包脚本不查成品里有没有验证器就失败", () => {
    const errors = checkReleaseScripts((file) =>
      file.endsWith("testflight.sh")
        ? read(file).replace('"$here/check-no-virtual-passkeys.sh" "$app"\n', "")
        : read(file),
    );
    expect(errors).toEqual([
      "VIRTUAL_PASSKEYS_RELEASE_UNCHECKED clients/apple/scripts/testflight.sh must run clients/apple/scripts/check-no-virtual-passkeys.sh on the archived app",
    ]);
  });
});
