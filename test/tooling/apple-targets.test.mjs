import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appleScope, pullRequestScope, touchesTarget } from "../../scripts/ci/apple-scope.mjs";
import {
  appleImpact,
  applePathPlan,
  packageClosure,
  parsePackage,
  parsePlist,
  UI_SHARE,
  xcodeTargets,
} from "../../scripts/ci/apple-targets.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const PROJECT = `// !$*UTF8*$!
{
  archiveVersion = 1;
  objects = {
    A1 /* iOS source */ = {isa = PBXFileReference; path = Phone.swift; sourceTree = "<group>"; };
    A2 /* Mac source */ = {isa = PBXFileReference; path = Desktop.swift; sourceTree = "<group>"; };
    B1 = {isa = PBXBuildFile; fileRef = A1; };
    B2 = {isa = PBXBuildFile; fileRef = A2; };
    G1 = {isa = PBXGroup; path = iOS; sourceTree = "<group>"; children = (A1,); };
    G2 = {isa = PBXGroup; path = macOS; sourceTree = "<group>"; children = (A2,); };
    G0 = {isa = PBXGroup; sourceTree = "<group>"; children = (G1, G2,); };
    S1 = {isa = PBXSourcesBuildPhase; files = (B1,); };
    S2 = {isa = PBXSourcesBuildPhase; files = (B2,); };
    P1 = {isa = XCSwiftPackageProductDependency; productName = PhoneProduct; };
    P2 = {isa = XCSwiftPackageProductDependency; productName = DesktopProduct; };
    T1 = {isa = PBXNativeTarget; name = Phone; buildPhases = (S1,); packageProductDependencies = (P1,); dependencies = (); };
    T2 = {isa = PBXNativeTarget; name = Desktop; buildPhases = (S2,); packageProductDependencies = (P2,); dependencies = (); };
    R = {isa = PBXProject; mainGroup = G0; targets = (T1, T2,); };
  };
  rootObject = R;
}
`;

const MANIFEST = `// swift-tools-version: 6.0
import PackageDescription
let package = Package(
  name: "Himawari",
  products: [
    .library(name: "PhoneProduct", targets: ["PhoneScreens"]),
    .library(name: "DesktopProduct", targets: ["DesktopScreens"]),
  ],
  targets: [
    .target(name: "Models"),
    .target(name: "PhoneScreens", dependencies: ["Models", .target(name: "WatchOnly", condition: .when(platforms: [.watchOS]))]),
    .target(name: "DesktopScreens", dependencies: ["Models"]),
    .target(name: "WatchOnly"),
    .target(name: "Network", dependencies: ["Models"]),
    .testTarget(name: "ModelsTests", dependencies: ["Models"]),
  ]
)
`;

const SWIFT_UI = "import SwiftUI\nstruct V: View {}\n";
const SWIFT_PLAIN = "import Foundation\nstruct M {}\n";

const FILES = {
  "clients/apple/App/Himawari.xcodeproj/project.pbxproj": PROJECT,
  "clients/apple/Package.swift": MANIFEST,
  "clients/apple/Sources/Models/A.swift": SWIFT_PLAIN,
  "clients/apple/Sources/PhoneScreens/A.swift": SWIFT_UI,
  "clients/apple/Sources/DesktopScreens/A.swift": SWIFT_UI,
  "clients/apple/Sources/WatchOnly/A.swift": SWIFT_UI,
  "clients/apple/Sources/Network/A.swift": SWIFT_PLAIN,
  "clients/apple/App/iOS/Phone.swift": SWIFT_UI,
  "clients/apple/App/macOS/Desktop.swift": SWIFT_UI,
};

function synthetic(overrides = {}, names = { mac: "Desktop", phone: "Phone" }) {
  const files = { ...FILES, ...overrides };
  return applePathPlan({
    appRoot: "clients/apple/App/",
    packageRoot: "clients/apple/",
    read: (file) => files[file] ?? "",
    tracked: Object.keys(files),
    ...names,
  });
}

describe("Xcode 工程和 Swift 包的清单解析", () => {
  it("读出 pbxproj 里的目标、源文件和用到的包产品", () => {
    const targets = xcodeTargets(PROJECT);
    expect([...targets.keys()]).toEqual(["Phone", "Desktop"]);
    expect([...targets.get("Phone").files]).toEqual(["iOS/Phone.swift"]);
    expect(targets.get("Phone").products).toEqual(["PhoneProduct"]);
    expect(targets.get("Desktop").directories).toEqual(["macOS/"]);
  });
  it("读出包的目标、依赖和只在某些平台生效的依赖条件", () => {
    const { targets, products } = parsePackage(MANIFEST);
    expect(products.get("PhoneProduct")).toEqual(["PhoneScreens"]);
    expect(targets.get("PhoneScreens").dependencies).toEqual([
      { name: "WatchOnly", platforms: ["watchOS"] },
      { name: "Models", platforms: null },
    ]);
    expect(targets.get("ModelsTests").kind).toBe("test");
    expect(targets.get("Models").directory).toBe("Sources/Models");
  });
  it("依赖闭包按平台走：watchOS 才有的依赖不会拖进 iOS 和 macOS", () => {
    const manifest = parsePackage(MANIFEST);
    expect([...packageClosure(manifest, ["PhoneScreens"], "iOS")].sort()).toEqual([
      "Models",
      "PhoneScreens",
    ]);
    expect([...packageClosure(manifest, ["PhoneScreens"], "watchOS")].sort()).toEqual([
      "Models",
      "PhoneScreens",
      "WatchOnly",
    ]);
  });
  it("注释、转义字符串和嵌套对象都读得出；不完整的清单报错而不是静默读空", () => {
    expect(parsePlist('{ a = "x\\ny"; /* c */ b = (1, 2,); // tail\n c = { d = e; }; }')).toEqual({
      a: "x\ny",
      b: ["1", "2"],
      c: { d: "e" },
    });
    expect(() => parsePlist("{ a = ")).toThrow();
    expect(() => parsePlist('{ a = "open')).toThrow("PLIST_STRING_UNTERMINATED");
  });
});

describe("范围从依赖关系里推出来，不靠写死的路径表", () => {
  const plan = synthetic();
  it("只有 Mac 用到的界面包：Mac 要编译，滚动测速不用", () => {
    const file = "clients/apple/Sources/DesktopScreens/A.swift";
    expect(plan.mac(file)).toBe(true);
    expect(plan.scroll(file)).toBe(false);
  });
  it("只有 iPhone 用到的界面包：滚动测速要跑，Mac 不用", () => {
    const file = "clients/apple/Sources/PhoneScreens/A.swift";
    expect(plan.mac(file)).toBe(false);
    expect(plan.scroll(file)).toBe(true);
  });
  it("两边共用的非界面代码：Mac 要编译，滚动测速不用", () => {
    const file = "clients/apple/Sources/Models/A.swift";
    expect(plan.mac(file)).toBe(true);
    expect(plan.scroll(file)).toBe(false);
  });
  it("两边都不用的包和只在手表上才依赖的包：都不占 Mac", () => {
    for (const file of [
      "clients/apple/Sources/Network/A.swift",
      "clients/apple/Sources/WatchOnly/A.swift",
    ]) {
      expect(plan.mac(file)).toBe(false);
      expect(plan.scroll(file)).toBe(false);
    }
  });
  it("App 目录里属于哪个目标就跟哪个目标", () => {
    expect(plan.mac("clients/apple/App/macOS/Desktop.swift")).toBe(true);
    expect(plan.scroll("clients/apple/App/macOS/Desktop.swift")).toBe(false);
    expect(plan.mac("clients/apple/App/iOS/Phone.swift")).toBe(false);
    expect(plan.scroll("clients/apple/App/iOS/Phone.swift")).toBe(true);
  });
  it("不属于任何目标的文件一律当作两边都碰到，宁可多跑", () => {
    const file = "clients/apple/Sources/Brand/New.swift";
    expect(plan.mac(file)).toBe(true);
    expect(plan.scroll(file)).toBe(true);
  });
  it("把依赖关系改一下，范围跟着变：Mac 目标改依赖 Network 后改 Network 就要编 Mac", () => {
    const changed = synthetic({
      "clients/apple/Package.swift": MANIFEST.replace(
        '.target(name: "DesktopScreens", dependencies: ["Models"])',
        '.target(name: "DesktopScreens", dependencies: ["Models", "Network"])',
      ),
    });
    expect(changed.mac("clients/apple/Sources/Network/A.swift")).toBe(true);
    expect(plan.mac("clients/apple/Sources/Network/A.swift")).toBe(false);
  });
  it("界面包的判定看它的源文件是不是多数在引用界面框架，门槛是一个常量", () => {
    expect(UI_SHARE).toBeGreaterThan(0);
    const plain = synthetic({ "clients/apple/Sources/PhoneScreens/A.swift": SWIFT_PLAIN });
    expect(plain.scroll("clients/apple/Sources/PhoneScreens/A.swift")).toBe(false);
    expect(plain.mac("clients/apple/Sources/PhoneScreens/A.swift")).toBe(false);
  });
  it("清单读不出来时整体退回全跑", () => {
    const impact = appleImpact({ tracked: ["clients/apple/Sources/X/A.swift"], read: () => "" });
    expect(impact.mac("clients/apple/Sources/X/A.swift")).toBe(true);
    expect(impact.scroll("clients/apple/Sources/X/A.swift")).toBe(true);
  });
});

describe("真实仓库的范围", () => {
  const impact = appleImpact({
    root: repositoryRoot,
    tracked: walk(path.join(repositoryRoot, "clients/apple")),
  });
  it("聊天界面的代码两道门槛都要过", () => {
    const file = "clients/apple/Sources/HimawariChat/ChatView.swift";
    expect(impact.mac(file)).toBe(true);
    expect(impact.scroll(file)).toBe(true);
  });
  it("手表界面和手表 App 不占 Mac 编译，也不跑滚动测速", () => {
    for (const file of [
      "clients/apple/Sources/HimawariWatchUI/New.swift",
      "clients/apple/App/Watch/New.swift",
    ]) {
      expect(impact.mac(file)).toBe(false);
      expect(impact.scroll(file)).toBe(false);
    }
  });
  it("Mac 界面只占 Mac 编译；iPhone App 只占滚动测速", () => {
    const mac = "clients/apple/Sources/HimawariMacUI/New.swift";
    expect([impact.mac(mac), impact.scroll(mac)]).toEqual([true, false]);
    const phone = "clients/apple/App/iOS/New.swift";
    expect([impact.mac(phone), impact.scroll(phone)]).toEqual([false, true]);
  });
});

describe("工作流把范围接到两个作业步骤上", () => {
  const scope = (files, extra = {}) =>
    appleScope(files, {
      isInput: () => true,
      impact: { mac: () => false, scroll: () => false },
      ...extra,
    });
  it("只改 Mac 才用到的代码：mac=true scroll=false", async () => {
    const result = await scope(["clients/apple/Sources/A.swift"], {
      impact: { mac: () => true, scroll: () => false },
    });
    expect(result).toMatchObject({ client: true, mac: true, scroll: false });
  });
  it("改了工作流或判断脚本本身：两道门槛都跑", async () => {
    for (const file of [".github/workflows/apple.yml", "scripts/ci/apple-targets.mjs"]) {
      expect(touchesTarget([file], () => false)).toBe(true);
    }
  });
  it("说不清改了什么：两道门槛都跑", async () => {
    expect(touchesTarget(null, () => false)).toBe(true);
  });
  it("没碰客户端：两道门槛都不跑", async () => {
    const result = await scope(["docs/a.md"], {
      impact: { mac: () => true, scroll: () => true },
      decide: async () => false,
    });
    expect(result.mac).toBe(false);
    expect(result.scroll).toBe(false);
  });
  it("PR 上次通过之后又只碰了别处：两道门槛按这两次的交集算", async () => {
    const result = await pullRequestScope({
      base: "b",
      head: "h",
      covered: async () => ({ tested: "t", runId: 1 }),
      diff: (from) =>
        from === "b" ? ["clients/apple/Sources/A.swift"] : ["clients/apple/Sources/B.swift"],
      scope: async (files) =>
        files[0].endsWith("A.swift")
          ? { client: true, e2e: true, mac: true, scroll: true }
          : { client: true, e2e: true, mac: false, scroll: true },
    });
    expect(result).toMatchObject({ client: true, mac: false, scroll: true });
  });
});

function walk(directory) {
  const out = [];
  const prefix = repositoryRoot.endsWith("/") ? repositoryRoot : `${repositoryRoot}/`;
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else out.push(full.slice(prefix.length));
    }
  };
  visit(directory);
  return out;
}
