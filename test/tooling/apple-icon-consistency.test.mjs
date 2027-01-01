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

function enumCases(source) {
  const enumBody = source.slice(
    source.indexOf("enum IconName"),
    source.indexOf("public static let systemGlyphs"),
  );
  return [...enumBody.matchAll(/^\s*case\s+(\w+)/gmu)].map((match) => match[1]);
}

function systemGlyphs(source) {
  const block = source.slice(
    source.indexOf("static let systemGlyphs"),
    source.indexOf("public static let tabler"),
  );
  return [...block.matchAll(/\.(\w+)/gu)].map((match) => match[1]);
}

function tablerNames(source) {
  const glyphs = new Set(systemGlyphs(source));
  return enumCases(source).filter((name) => !glyphs.has(name));
}

function rawName(source, caseName) {
  const explicit = source.match(new RegExp(`case ${caseName} = "([a-z0-9-]+)"`, "u"));
  return explicit
    ? explicit[1]
    : caseName.replace(/[A-Z0-9]/gu, (part) => `-${part.toLowerCase()}`);
}

it("names an SF Symbol for every icon and draws only the chosen ones from Tabler", () => {
  const source = iconSource();
  expect(source).toContain(
    "public static let tabler: Set<IconName> = Set(allCases).subtracting(systemGlyphs)",
  );
  const cases = enumCases(source);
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

it("draws every line icon on Tabler's 24 grid with one thin stroke and no fill", () => {
  const catalog = path.join(design, "Resources/Icons.xcassets");
  const problems = [];
  for (const entry of readdirSync(catalog).filter((name) => name.endsWith(".imageset"))) {
    const name = entry.replace(/\.imageset$/u, "");
    const svg = readFileSync(path.join(catalog, entry, `${name}.svg`), "utf8");
    const open = svg.slice(0, svg.indexOf(">"));
    const stroke = name.endsWith("-large") ? "1.3" : "1.5";
    if (!open.includes('viewBox="0 0 24 24"')) problems.push(`${name}: not on the 24 grid`);
    if (!open.includes('fill="none"')) problems.push(`${name}: filled`);
    if (!open.includes(`stroke-width="${stroke}"`))
      problems.push(`${name}: stroke is not ${stroke}`);
  }
  expect(problems).toEqual([]);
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
  "TasksLayout.kindIconShare",
  "TasksLayout.doneIconShare",
  "LookLayout.pencilIcon",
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
      !/RowIconGlyph\([^)]*\)\s*\.dynamicTypeSize\(\.\.\.DynamicTypeSize\.xxxLarge\)/u.test(outer)
    )
      problems.push(
        "RowIcon: must draw RowIconGlyph under .dynamicTypeSize(...DynamicTypeSize.xxxLarge)",
      );
    const glyphStart = icon.indexOf("struct RowIconGlyph");
    const body = glyphStart < 0 ? outer : icon.slice(glyphStart, icon.indexOf("\n}\n", glyphStart));
    if (
      !/Image\(name\.rawValue, bundle: \.module\)\s*\.renderingMode\(\.template\)\s*\.resizable\(\)\s*\.frame\(width: side, height: side\)/u.test(
        body,
      ) ||
      body.includes("Image(systemName:")
    ) {
      problems.push(
        "RowIcon: every row icon is a line icon from the shared 24 grid, drawn at one size",
      );
    }
    if (
      /\.background\(|RoundedRectangle|Plate/u.test(body) ||
      !outer.includes("DesignTokens.Colors.rowIcon.color")
    ) {
      problems.push(
        "RowIcon: row icons are bare text-colored lines with no plate, as in the Claude iOS app",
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
  const glyphs = new Set(systemGlyphs(icon));
  for (const file of settingsFiles(root)) {
    const lines = readFileSync(file, "utf8").split("\n");
    const name = path.relative(root, file);
    lines.forEach((line, index) => {
      const at = `${name}:${index + 1}`;
      if (/Icon\.listRow\(/u.test(line))
        problems.push(`${at}: row icons go through RowIcon, not Icon.listRow`);
      for (const call of line.matchAll(/RowIcon\(\.(\w+)/gu)) {
        if (glyphs.has(call[1]))
          problems.push(`${at}: RowIcon(.${call[1]}) is a control glyph, not a line icon`);
      }
      if (/\bImage\(/u.test(line))
        problems.push(`${at}: settings draws no images directly; use RowIcon`);
      for (const call of line.matchAll(/(?<![A-Za-z])Icon\(([^)]*)\)/gu)) {
        const size = call[1].match(/(?:size|share):\s*(.+)$/u)?.[1]?.trim();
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

it("catches the photos and files page after PR 1005, where row icons mixed SF Symbols scaled by their outline with Tabler images", () => {
  const inkOnly = fileURLToPath(
    new URL("./fixtures/settings-icons-files-page-ink/", import.meta.url),
  );
  expect(settingsIconProblems(inkOnly)).toContain(
    "RowIcon: every row icon is a line icon from the shared 24 grid, drawn at one size",
  );
});

it("catches the gold plates Andy rejected on 2026-12-05, where every row icon sat on a solid gold tile", () => {
  const plates = fileURLToPath(new URL("./fixtures/settings-icons-gold-plates/", import.meta.url));
  expect(settingsIconProblems(plates)).toContain(
    "RowIcon: row icons are bare text-colored lines with no plate, as in the Claude iOS app",
  );
});

function puzzleFallbacks(files) {
  return files.flatMap(({ file, source }) =>
    source
      .split("\n")
      .map((line, index) => ({ file, line: index + 1, text: line.trim() }))
      .filter(({ text }) => /\.puzzle\b/u.test(text))
      .filter(({ text }) => !/^case \.puzzle:/u.test(text) && !/icon != \.puzzle\b/u.test(text)),
  );
}

it("never falls back to the puzzle icon on a step, whatever the step or tool (Andy 2026-12-07)", () => {
  const files = swiftFiles(path.join(apple, "Sources")).map((file) => ({
    file: path.relative(apple, file),
    source: readFileSync(file, "utf8"),
  }));
  expect(puzzleFallbacks(files)).toEqual([]);
  expect(
    puzzleFallbacks([
      {
        file: "Sources/HimawariChat/ProcessRowView.swift",
        source: "        IconName(rawValue: icon.rawValue) ?? .puzzle",
      },
    ]),
  ).toHaveLength(1);
});
