import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCES = "clients/apple/Sources";
const SCREEN_SCALE = 3;
const GENERIC = [
  "world",
  "worldSearch",
  "affiliate",
  "apps",
  "appWindow",
  "brandSafari",
  "brandSafariLarge",
  "puzzle",
  "cloud",
  "message",
  "message2",
  "mail",
];
const GENERIC_USE = new RegExp(`(?<![\\w)\\]?!])\\.(${GENERIC.join("|")})\\b(?!\\()`, "gu");
const NOT_A_ROW =
  /(?:^|\/)(?:Generated\/|HimawariDesign\/|[A-Za-z]*Demo[A-Za-z]*\.swift$|[A-Za-z]*Strings\.swift$)/u;
const LOGO_PARTS = new Set(["HimawariManage/Connections/ConnectionLogo.swift"]);

export const GENERIC_ON_PURPOSE = [
  ["HimawariManage/HerEntry.swift", "case .mailbox: .mail", "Himawari 自己的邮箱"],
  [
    "HimawariManage/HerEntry.swift",
    "case .dataAndApps: .apps",
    "“数据和应用”这个入口，不是某一个应用",
  ],
  [
    "HimawariManage/Mac/HerSections.swift",
    "case .dataAndApps: .apps",
    "“数据和应用”这个入口，不是某一个应用",
  ],
  [
    "HimawariManage/HerHubPages.swift",
    "title: M.agentConnect",
    "“连接别的助手”这个动作，还没有具体是谁",
  ],
  [
    "HimawariManage/Connections/OfferedAppsPage.swift",
    "title: M.connectionAddByUrl",
    "“填网址添加”这个动作，还没有具体是谁",
  ],
  [
    "HimawariManage/OnMac/MacSourcesPages.swift",
    "title: M.macMessagesTitle",
    "苹果的“信息”，苹果不许别的 App 用它的图标",
  ],
  [
    "HimawariManage/PhoneFolders/PhoneFoldersPage.swift",
    "folder.isCloudDrive ? .cloud",
    "苹果的 iCloud 云盘，苹果不许别的 App 用它的图标",
  ],
  [
    "HimawariShare/EntryViews.swift",
    "EntryHero(icon: .brandSafariLarge",
    "苹果的 Safari，苹果不许别的 App 用它的图标",
  ],
  [
    "HimawariShare/EntryViews.swift",
    "Icon(.brandSafari)",
    "苹果的 Safari，苹果不许别的 App 用它的图标",
  ],
  [
    "HimawariShell/HandoverEntryRows.swift",
    ": .brandSafari",
    "苹果的 Safari，苹果不许别的 App 用它的图标",
  ],
  [
    "HimawariShare/HandoverSheet.swift",
    "default: .world",
    "认不出网站的链接才用，认得出就显示网站自己的图标",
  ],
  ["HimawariManage/Developer/DeveloperPage.swift", "case .chat: .message", "和 Himawari 的聊天"],
  ["HimawariMacUI/MacMainModel.swift", "case .chat: .message2", "和 Himawari 的聊天"],
  [
    "HimawariChat/TasksView.swift",
    "subthread.onlineComputer == true ? .world",
    "Himawari 自己那台能上网的电脑",
  ],
  [
    "HimawariMacUI/MacComponents.swift",
    "case .frontApp: .appWindow",
    "读不到那个 App 的编号时才用，平时显示它自己的图标",
  ],
  ["HimawariCore/Execution.swift", "icon != .puzzle", "步骤图标的白名单，不是一行"],
  ["HimawariCore/HerWork.swift", 'case "mail": self = .mail', "来源的种类，不是图标"],
  [
    "HimawariManage/Memory/MemoryModels.swift",
    "case .file, .reminder, .mail",
    "来源的种类，不是图标",
  ],
].map(([file, text, why]) => ({ file, text, why }));

function callAround(swift, at) {
  let depth = 0;
  let from = at;
  while (from > 0) {
    from -= 1;
    if (")]}".includes(swift[from])) depth += 1;
    else if ("([{".includes(swift[from]) && depth-- === 0) break;
  }
  depth = 0;
  let to = at;
  while (to < swift.length) {
    if ("([{".includes(swift[to])) depth += 1;
    else if (")]}".includes(swift[to]) && depth-- === 0) break;
    to += 1;
  }
  return swift[from] === "(" ? swift.slice(from + 1, to) : "";
}

function lineAt(swift, at) {
  return {
    number: swift.slice(0, at).split("\n").length,
    text: swift.slice(
      swift.lastIndexOf("\n", at) + 1,
      (swift.indexOf("\n", at) + 1 || swift.length + 1) - 1,
    ),
  };
}

export function serviceLogoProblems(files, allowed = GENERIC_ON_PURPOSE) {
  const used = new Set();
  const problems = [];
  for (const [file, swift] of files) {
    if (NOT_A_ROW.test(file) || LOGO_PARTS.has(file)) continue;
    for (const found of swift.matchAll(/\bAppLogo\(/gu)) {
      problems.push(
        `SERVICE_LOGO_NEVER_ASKED ${file}:${lineAt(swift, found.index).number} 直接用 AppLogo，没有图时会一直停在通用图标`,
      );
    }
    for (const found of swift.matchAll(GENERIC_USE)) {
      if (/\b(?:service|bundleId|fallback):/u.test(callAround(swift, found.index))) continue;
      const line = lineAt(swift, found.index);
      const reason = allowed.find((entry) => entry.file === file && line.text.includes(entry.text));
      if (reason) used.add(reason);
      else problems.push(`SERVICE_LOGO_GENERIC ${file}:${line.number} 用了通用图标 .${found[1]}`);
    }
  }
  return [
    ...problems,
    ...allowed
      .filter((entry) => !used.has(entry))
      .map(
        (entry) =>
          `SERVICE_LOGO_REASON_STALE ${entry.file} 里已经没有“${entry.text}”，从清单里删掉`,
      ),
  ];
}

export function sharpnessProblems({ rowPoints, sharpSide }) {
  return rowPoints * SCREEN_SCALE > sharpSide
    ? [
        `SERVICE_LOGO_BLURRY 一行的图标是 ${rowPoints} 点，手机上要 ${rowPoints * SCREEN_SCALE} 像素，服务器却把 ${sharpSide} 像素的图当成清楚的`,
      ]
    : [];
}

export function readSources(base = root) {
  return globSync("**/*.swift", { cwd: path.join(base, SOURCES) })
    .toSorted()
    .map((file) => [file, readFileSync(path.join(base, SOURCES, file), "utf8")]);
}

export function readSizes(base = root) {
  const design =
    readSources(base).find(([file]) => file.endsWith("Generated/DesignTokens.swift"))?.[1] ?? "";
  const picture = readFileSync(
    path.join(base, "packages/platform-node/src/app-picture.ts"),
    "utf8",
  );
  const rows = [...design.matchAll(/static let listRow: CGFloat = (\d+)/gu)].map((found) =>
    Number(found[1]),
  );
  const sharpSide = Number(/SHARP_SIDE = (\d+)/u.exec(picture)?.[1]);
  if (rows.length === 0 || !sharpSide)
    throw new Error("SERVICE_LOGO_SIZES_MISSING 读不到图标的大小");
  return { rowPoints: Math.max(...rows), sharpSide };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = [...serviceLogoProblems(readSources()), ...sharpnessProblems(readSizes())];
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) {
    console.error(
      "代表外部应用、聊天软件、网站的地方要显示它自己的图标：给这一行传 service:（或者用 ServiceLogo、ConnectionLogo）。确实不是外部服务的，在 scripts/check-service-logos.mjs 的 GENERIC_ON_PURPOSE 里写明为什么。",
    );
    process.exitCode = 1;
  }
}
