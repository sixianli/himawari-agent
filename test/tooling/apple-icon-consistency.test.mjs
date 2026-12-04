import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const apple = fileURLToPath(new URL("../../clients/apple/", import.meta.url));
const design = path.join(apple, "Sources/HimawariDesign");

function iconSource() {
  return readFileSync(path.join(design, "Icon.swift"), "utf8");
}

function swiftFiles(directory) {
  return readdirSync(directory).flatMap((entry) => {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) return swiftFiles(full);
    return entry.endsWith(".swift") ? [full] : [];
  });
}

function tablerNames(source) {
  const block = source.slice(
    source.indexOf("static let tabler"),
    source.indexOf("public var drawnFromTabler"),
  );
  return [...block.matchAll(/\.(\w+)/gu)].map((match) => match[1]);
}

function rawName(source, caseName) {
  const explicit = source.match(new RegExp(`case ${caseName} = "([a-z0-9-]+)"`, "u"));
  return explicit
    ? explicit[1]
    : caseName.replace(/[A-Z0-9]/gu, (part) => `-${part.toLowerCase()}`);
}

it("names an SF Symbol for every icon and draws only the chosen ones from Tabler", () => {
  const source = iconSource();
  const enumBody = source.slice(
    source.indexOf("enum IconName"),
    source.indexOf("public static let tabler"),
  );
  const cases = [...enumBody.matchAll(/^\s*case\s+(\w+)/gmu)].map((match) => match[1]);
  const mapped = [...source.matchAll(/^\s*case \.(\w+): "([a-z0-9.]+)"$/gmu)].map((m) => m[1]);
  expect(cases.length).toBeGreaterThan(50);
  expect(mapped.sort()).toEqual([...cases].sort());
  const tabler = tablerNames(source);
  expect(tabler.length).toBeGreaterThan(0);
  for (const name of tabler) expect(cases).toContain(name);
  const catalog = path.join(design, "Resources/Icons.xcassets");
  const shipped = readdirSync(catalog)
    .filter((entry) => entry.endsWith(".imageset"))
    .map((entry) => entry.replace(/\.imageset$/u, ""))
    .sort();
  expect(shipped).toEqual(tabler.map((name) => rawName(source, name)).sort());
});

it("ships the Tabler licence and the generator list for exactly the icons it draws", () => {
  expect(existsSync(path.join(design, "Resources/Licenses/tabler-icons.txt"))).toBe(true);
  const listed = Object.keys(
    JSON.parse(readFileSync(path.join(apple, "scripts/icons.json"), "utf8")),
  ).map((key) => key.replace("@", "-"));
  const shipped = readdirSync(path.join(design, "Resources/Icons.xcassets"))
    .filter((entry) => entry.endsWith(".imageset"))
    .map((entry) => entry.replace(/\.imageset$/u, ""));
  expect(listed.sort()).toEqual(shipped.sort());
  const strays = swiftFiles(path.join(apple, "Sources")).filter(
    (file) =>
      /Image\(systemName:/u.test(readFileSync(file, "utf8")) &&
      !file.endsWith("Icon.swift") &&
      !file.endsWith("AnswerCode.swift"),
  );
  expect(strays).toEqual([]);
});

const settingsScope = [
  "Sources/HimawariManage",
  "Sources/HimawariSenses",
  "Sources/HimawariShell/HandoverEntryRows.swift",
];
const shownOutsideSettings = new Set([
  "Sources/HimawariManage/HerWork/SpokenExplanationCard.swift",
]);
const glyphSizes = [
  "DesignTokens.IconSize.chevron",
  "DesignTokens.IconSize.glassButton",
  "L.closeIcon",
  "DesignTokens.Senses.introIcon",
];
const systemLabelContexts =
  /Menu\s*[{(]|\.contextMenu|\.swipeActions|ToolbarItem|ContentUnavailableView/u;

function settingsFiles(root) {
  return settingsScope
    .map((entry) => path.join(root, entry))
    .filter((full) => existsSync(full))
    .flatMap((full) => (statSync(full).isDirectory() ? swiftFiles(full) : [full]))
    .filter((file) => !shownOutsideSettings.has(path.relative(root, file)));
}

function settingsIconProblems(root = apple) {
  const problems = [];
  const icon = readFileSync(path.join(root, "Sources/HimawariDesign/Icon.swift"), "utf8");
  const start = icon.indexOf("public struct RowIcon");
  if (start < 0) {
    problems.push("Icon.swift: RowIcon is missing");
  } else {
    const outer = icon.slice(start, icon.indexOf("\n}\n", start));
    if (outer.includes("@ScaledMetric"))
      problems.push(
        "RowIcon: the size that follows the text size must be read inside the view capped at xxxLarge, or the icon keeps growing and pushes the row text out",
      );
    if (
      !/RowIconGlyph\(name: name\)\s*\.dynamicTypeSize\(\.\.\.DynamicTypeSize\.xxxLarge\)/u.test(
        outer,
      )
    )
      problems.push(
        "RowIcon: must draw RowIconGlyph under .dynamicTypeSize(...DynamicTypeSize.xxxLarge)",
      );
    const glyphStart = icon.indexOf("struct RowIconGlyph");
    const body = glyphStart < 0 ? outer : icon.slice(glyphStart, icon.indexOf("\n}\n", glyphStart));
    if (
      !/Image\(systemName: name\.symbol\)\s*\.font\(\.system\(size: SymbolFit\.point\(name\.symbol, point: point, box: plate \* RowIcon\.glyphFitShare\), weight: Self\.weight\)\)/u.test(
        body,
      )
    ) {
      problems.push(
        "RowIcon: SF Symbols must be drawn at one point size and weight, as Apple sizes them, not stretched into a box",
      );
    }
    if (!body.includes("SymbolMatchedTabler.side(point: point)")) {
      problems.push(
        "RowIcon: Tabler images must be sized to match an SF Symbol at the same point size",
      );
    }
    if (
      !/\.background\(DesignTokens\.Colors\.rowIconPlate\.color, in: RoundedRectangle\(cornerRadius: plate \* RowIcon\.cornerShare, style: \.continuous\)\)/u.test(
        body,
      ) ||
      !body.includes(".frame(width: plate, height: plate)")
    ) {
      problems.push(
        "RowIcon: every row icon sits on the same solid rounded plate, as in Apple's Settings app",
      );
    }
    for (const banned of [
      "scaledToFit",
      "fitted",
      "FittedSymbol",
      "ScaledTablerIcon",
      "ScaledSymbol",
    ]) {
      if (body.includes(banned)) problems.push(`RowIcon: must not use ${banned}`);
    }
  }
  for (const file of settingsFiles(root)) {
    const lines = readFileSync(file, "utf8").split("\n");
    const name = path.relative(root, file);
    lines.forEach((line, index) => {
      const at = `${name}:${index + 1}`;
      if (/Icon\.listRow\(/u.test(line))
        problems.push(`${at}: row icons go through RowIcon, not Icon.listRow`);
      if (/\bImage\(/u.test(line))
        problems.push(`${at}: settings draws no images directly; use RowIcon`);
      for (const call of line.matchAll(/(?<![A-Za-z])Icon\(([^)]*)\)/gu)) {
        const size = call[1].match(/size:\s*(.+)$/u)?.[1]?.trim();
        if (!size || !glyphSizes.some((allowed) => size.startsWith(allowed))) {
          problems.push(`${at}: Icon(${call[1]}) is a row-sized icon; use RowIcon`);
        }
      }
      if (/Label\([^)]*systemImage:/u.test(line)) {
        const context = lines.slice(Math.max(0, index - 8), index + 1).join("\n");
        if (!systemLabelContexts.test(context)) {
          problems.push(`${at}: Label(systemImage:) in a settings row; use RowIcon`);
        }
      }
    });
  }
  return problems;
}

it("draws every icon in settings and its sub-pages through RowIcon at one size and weight", () => {
  expect(settingsIconProblems()).toEqual([]);
});

it("catches build 419, where RowIcon read the text size outside the xxxLarge cap and the senses overview text was clipped", () => {
  const build419 = fileURLToPath(new URL("./fixtures/settings-icons-build-419/", import.meta.url));
  const problems = settingsIconProblems(build419);
  expect(problems).toContain(
    "RowIcon: the size that follows the text size must be read inside the view capped at xxxLarge, or the icon keeps growing and pushes the row text out",
  );
  expect(problems).toContain(
    "RowIcon: must draw RowIconGlyph under .dynamicTypeSize(...DynamicTypeSize.xxxLarge)",
  );
});

it("catches the build 408 settings page, where row icons were stretched SF Symbols and full-box Tabler images", () => {
  const build408 = fileURLToPath(new URL("./fixtures/settings-icons-build-408/", import.meta.url));
  const problems = settingsIconProblems(build408);
  expect(problems).toContain("Icon.swift: RowIcon is missing");
  expect(problems).toContain(
    "Sources/HimawariManage/Settings/SettingsParts.swift:104: row icons go through RowIcon, not Icon.listRow",
  );
  expect(problems).toContain(
    "Sources/HimawariManage/HerHubPages.swift:45: row icons go through RowIcon, not Icon.listRow",
  );
});

it("catches the photos and files page after PR 1005, where row icons were scaled by their outline with no plate and still looked different sizes", () => {
  const inkOnly = fileURLToPath(
    new URL("./fixtures/settings-icons-files-page-ink/", import.meta.url),
  );
  expect(settingsIconProblems(inkOnly)).toContain(
    "RowIcon: every row icon sits on the same solid rounded plate, as in Apple's Settings app",
  );
});
