import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  applyBaseline,
  checkDesign,
  contrastRatio,
  findAppsWithoutAccent,
  findChatAssembledElsewhere,
  findChatListRebuilds,
  findContrastProblems,
  findCutShortTimers,
  findDisabledLabelProblems,
  findDrillInViolations,
  findEmptyStateViolations,
  findEndlessPictures,
  findFadedWords,
  findFontViolations,
  findForgetfulSwitches,
  findLooseSegments,
  findMainOnlyComparisons,
  findMainThreadReads,
  findPageSkeletonViolations,
  findPasteboardWrites,
  findPhoneOnTheMac,
  findPronounViolations,
  findRedOnGlass,
  findReturningScrollers,
  findSilentCopies,
  findSqueezedButtons,
  findSqueezedTiles,
  findStructureViolations,
  findSwallowedFailures,
  findThemeViolations,
  findUncappedLoops,
  findViolations,
  findWebViolations,
  findWokenStills,
  findWordlessFailures,
  phoneSizes,
  TEXT_CONTRAST,
} from "../../clients/apple/scripts/check-design.mjs";
import {
  generate,
  generateAccentColor,
  generateCss,
  parseColor,
} from "../../clients/apple/scripts/make-design-tokens.mjs";

async function writeAccent(apple, tokens) {
  const folder = path.join(apple, "App/Brand.xcassets/AccentColor.colorset");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "Contents.json"), generateAccentColor(tokens));
}

it("catches an app target without the accent color, which turned the Mac buttons blue", () => {
  const target = (name, accent) =>
    `isa = XCBuildConfiguration;\n\t\t\tbuildSettings = {\n\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;\n${accent}\t\t\t\tPRODUCT_NAME = ${name};\n\t\t\t};\n\t\t};\n`;
  const accent = "\t\t\t\tASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME = AccentColor;\n";
  expect(
    findAppsWithoutAccent(target("Himawari", accent) + target("HimawariMac", "")).map((v) => [
      v.code,
      v.text,
    ]),
  ).toEqual([["app-without-accent", "HimawariMac"]]);
  expect(findAppsWithoutAccent(target("Himawari", accent) + target("HimawariMac", accent))).toEqual(
    [],
  );
});

it("rejects color literals in page code", () => {
  for (const line of [
    "Text(a).foregroundStyle(Color(red: 0.1, green: 0.2, blue: 0.3))",
    "Color(.sRGB, red: 1, green: 1, blue: 1)",
    ".background(Color.white)",
    ".foregroundStyle(.red)",
    "UIColor(red: 1, green: 0, blue: 0, alpha: 1)",
    "#colorLiteral(red: 1, green: 0, blue: 0, alpha: 1)",
    "Color(white: 0.2)",
    "NSColor.systemRed",
  ]) {
    expect(findViolations(line, "X.swift").map((v) => v.code)).toEqual(["color-literal"]);
  }
});

it("rejects scattered size numbers in page code", () => {
  for (const line of [
    ".font(.system(size: 17))",
    ".frame(width: 46, height: 46)",
    "RoundedRectangle(cornerRadius: 26)",
    ".frame(minHeight: 44)",
    ".lineSpacing(8)",
    ".cornerRadius(26)",
    ".opacity(0.5)",
    ".kerning(0.4)",
    ".frame(idealWidth: 120)",
  ]) {
    expect(findViolations(line, "X.swift").length).toBeGreaterThan(0);
  }
});

it("rejects locking page content to one screen height, which stops long pages from scrolling", () => {
  for (const line of [
    ".containerRelativeFrame(.vertical, alignment: .top)",
    ".containerRelativeFrame([.horizontal, .vertical])",
  ]) {
    expect(findViolations(line, "X.swift").map((v) => v.code)).toEqual(["screen-height-lock"]);
  }
  expect(findViolations(".containerRelativeFrame(.horizontal)", "X.swift")).toEqual([]);
  expect(findViolations(".frame(maxWidth: .infinity, alignment: .topLeading)", "X.swift")).toEqual(
    [],
  );
});

it("rejects direct calls to the system haptics in page code", () => {
  for (const line of [
    "UIImpactFeedbackGenerator(style: .light).impactOccurred()",
    "UINotificationFeedbackGenerator().notificationOccurred(.success)",
    "let engine = try CHHapticEngine()",
    ".sensoryFeedback(.success, trigger: done)",
  ]) {
    expect(findViolations(line, "X.swift").map((v) => v.code)).toEqual(["direct-haptics"]);
  }
  expect(findViolations("Haptics.shared.report(.messageSent)", "X.swift")).toEqual([]);
});

it("rejects the system secondary text colours, which nearly fail contrast on the app's own backgrounds (I-121)", () => {
  for (const line of [
    "Text(detail).font(.subheadline).foregroundStyle(.secondary)",
    "label.foregroundColor(.tertiary)",
    ".foregroundStyle(.quaternary)",
    "LabeledContent(M.skillReads, value: M.skillReads(detail.reads, last: detail.lastReadAt, now: now()))",
  ]) {
    expect(findViolations(line, "X.swift").map((v) => v.code)).toContain("system-secondary-text");
  }
  expect(findViolations("Text(detail).foregroundStyle(Color.hmMuted)", "X.swift")).toEqual([]);
  expect(findViolations("LabeledContent(M.lastUsed) {", "X.swift")).toEqual([]);
  expect(findViolations(".foregroundStyle(.secondaryAccent)", "X.swift")).toEqual([]);
});

it("rejects a list section header or footer left in the system grey, which fails contrast on the app's own backgrounds", () => {
  for (const source of [
    "Section {\n    rows\n} header: {\n    if let header = group.header { Text(header) }\n}\n",
    "Section {\n    rows\n} footer: {\n    Text(M.nameFooter)\n}\n",
    "} header: { Text(M.passkeyTitle) }\n",
  ]) {
    expect(findViolations(source, "X.swift").map((v) => v.code)).toEqual(["section-caption-color"]);
  }
  for (const source of [
    "} header: {\n    if let header = group.header { Text(header).foregroundStyle(Color.hmMuted) }\n}\n",
    "} footer: {\n    VStack {\n        Text(a)\n        Text(b)\n    }\n    .foregroundStyle(Color.hmMuted)\n}\n",
    "} header: {\n    Label(M.title, systemImage: icon)\n}\n",
    "VStack { Text(title) }\n",
  ]) {
    expect(findViolations(source, "X.swift")).toEqual([]);
  }
});

it("rejects a chart whose height stays the same at every text size, where the axis labels end up on top of each other", () => {
  const codes = (source) => findViolations(source, "X.swift").map((v) => v.code);
  for (const line of [
    ".frame(height: DesignTokens.Size.chartHeight)",
    ".frame(height: DesignTokens.Size.barChartHeight)",
    ".frame(height: DesignTokens.Size.budgetChartHeight)",
    ".frame(height: DeveloperLayout.scatterChartHeight)",
  ]) {
    expect(codes(line)).toEqual(["chart-height-ignores-text-size"]);
  }
  for (const line of [
    ".modifier(DeveloperChartHeight(height: DesignTokens.Size.chartHeight))",
    ".frame(height: DeveloperLayout.tileSparkHeight)",
  ]) {
    expect(codes(line)).toEqual([]);
  }
});

it("rejects a main button whose words keep the color for the filled state while it is off, 1.11:1 in dark mode (I-261223-2jsi)", async () => {
  const tokens = JSON.parse(
    await readFile("docs/assets/apple-clients/2026-11-25-v4/tokens.json", "utf8"),
  );
  const codes = (source) => findDisabledLabelProblems(source, tokens).map((v) => v.code);
  const fixed = [
    "        foregroundStyle(Color.hmOnText)",
    "            buttonStyle(.borderedProminent).tint(Color.hmFill).foregroundStyle(Color.hmText)",
  ].join("\n");
  expect(codes(fixed)).toEqual([
    "label-ignores-disabled",
    "label-ignores-disabled",
    "label-ignores-disabled",
  ]);
  const follows = (color) => `content.foregroundStyle(isEnabled ? enabled : Color.${color})`;
  expect(new Set(codes(follows("hmOnText")))).toEqual(new Set(["disabled-label-contrast"]));
  expect(
    findDisabledLabelProblems(follows("hmOnText"), tokens)
      .map((v) => v.text)
      .filter((text) => text.includes("over systemGroupedBackground ")),
  ).toEqual([
    "light onText on a disabled iOS 26 button over systemGroupedBackground 1.22:1 < 4.5:1",
    "dark onText on a disabled iOS 26 button over systemGroupedBackground 1.08:1 < 4.5:1",
    "light onText on a disabled iOS 27 button over systemGroupedBackground 2.01:1 < 4.5:1",
    "dark onText on a disabled iOS 27 button over systemGroupedBackground 3.09:1 < 4.5:1",
  ]);
  expect(
    findDisabledLabelProblems(follows("hmMuted"), tokens)
      .map((v) => v.text)
      .filter((text) => text.includes("over systemGroupedBackground ")),
  ).toEqual([
    "light muted on a disabled iOS 26 button over systemGroupedBackground 3.25:1 < 4.5:1",
    "light muted on a disabled iOS 27 button over systemGroupedBackground 3.38:1 < 4.5:1",
    "dark muted on a disabled iOS 27 button over systemGroupedBackground 2.59:1 < 4.5:1",
  ]);
  expect(
    findDisabledLabelProblems(follows("hmText"), tokens)
      .map((v) => v.text)
      .filter((text) => text.includes("over systemGroupedBackground ")),
  ).toEqual(["dark text on a disabled iOS 27 button over systemGroupedBackground 4.24:1 < 4.5:1"]);
  expect(codes(follows("primary"))).toEqual([]);
});

it("rejects a list section titled through its initializer, which the system draws at 3.29:1 on the light page (I-121)", () => {
  const codes = (source) => findViolations(source, "X.swift").map((v) => v.code);
  for (const line of [
    'Section(L.text("abilities.title")) {',
    "Section(title) {",
    "Section(M.thisDevice(device.kind)) {",
  ]) {
    expect(codes(line)).toEqual(["system-secondary-section-title"]);
  }
  for (const line of [
    "Section {",
    "Section(isExpanded: $open) {",
    "SpokenSection(title) {",
    "} header: { Text(title).foregroundStyle(Color.hmMuted) }",
  ]) {
    expect(codes(line)).toEqual([]);
  }
});

it("rejects a pill whose height stays the same when the text size goes up (I-121)", () => {
  const codes = (line) => findViolations(line, "X.swift").map((v) => v.code);
  expect(codes(".frame(height: DesignTokens.Avatar.backgroundPillHeight)")).toEqual([
    "pill-height-ignores-text-size",
  ]);
  expect(codes(".frame(minHeight: DesignTokens.Avatar.backgroundPillHeight)")).toEqual([]);
});

it("rejects a menu titled with plain words, which opens only where the words are and not on the rest of the row", () => {
  const codes = (line) => findViolations(line, "X.swift").map((v) => v.code);
  for (const line of ["Menu(M.skillExport) {", 'Menu("导出", systemImage: "square") {'])
    expect(codes(line), line).toEqual(["menu-row-opens-only-on-its-words"]);
  for (const line of [
    "Button(M.skillExport) { choosingFormat = true }",
    "Menu {",
    "GlassCircleMenu(Text(M.more)) {",
    ".contextMenu(menuItems: items)",
  ])
    expect(codes(line), line).toEqual([]);
});

it("rejects an empty page whose title the system cuts to one line at the largest text size (I-121, next-20-mailbox-accounts-empty)", () => {
  const codes = (source) => findViolations(source, "X.swift").map((v) => v.code);
  expect(codes('ContentUnavailableView(L.text("empty"), systemImage: "tray")')).toEqual([
    "empty-page-title-cut-short",
  ]);
  expect(
    codes("ContentUnavailableView {\n    Label(L.text(a), systemImage: b)\n} actions: {\n}\n"),
  ).toEqual(["empty-page-title-cut-short"]);
  for (const source of [
    'UnavailableState(L.text("empty"), systemImage: "tray")',
    "ContentUnavailableView {\n    Label(wholeTitle: L.text(a), systemImage: b)\n} actions: {\n}\n",
    "ContentUnavailableView.search(text: store.search)",
    "Label(L.text(a), systemImage: b)",
  ])
    expect(codes(source), source).toEqual([]);
});

it("rejects an empty page's explanation left in the system grey, which comes to about 3.4:1 on the light page", () => {
  const codes = (source) => findViolations(source, "X.swift").map((v) => v.code);
  expect(
    codes(
      "ContentUnavailableView {\n    Label(wholeTitle: a, systemImage: b)\n} description: {\n    Text(detail)\n}\n",
    ),
  ).toEqual(["section-caption-color"]);
  expect(
    codes('ContentUnavailableView(a, systemImage: "folder", description: Text(b.detail))'),
  ).toEqual(["system-secondary-description", "empty-page-title-cut-short"]);
  expect(
    codes("} description: {\n    Text(detail)\n        .foregroundStyle(Color.hmMuted)\n}\n"),
  ).toEqual([]);
  expect(codes("description: Text(a.detail(x)).foregroundStyle(Color.hmMuted)")).toEqual([]);
});

it("rejects a page button left in the system red, which measured 3.57:1 on the memory page (I-121)", () => {
  const codes = (source) => findViolations(source, "X.swift").map((v) => v.code);
  for (const source of [
    "Section {\n    Button(M.delete, role: .destructive) { delete(item) }\n}\n",
    "Section {\n    Button(role: .destructive, action: deny) {\n        Text(M.deny)\n    }\n}\n",
    "private func remove() -> some View {\n    Button(role: .destructive) { go() } label: { Text(a) }\n}\nVStack {\n    remove()\n}\n",
  ]) {
    expect(codes(source)).toEqual(["system-destructive-red"]);
  }
  for (const source of [
    "Section {\n    Button(M.delete, role: .destructive) { delete(item) }\n        .foregroundStyle(Color.hmDanger)\n}\n",
    "Button(role: .destructive, action: deny) {\n    Text(M.deny)\n        .foregroundStyle(Color.hmDanger)\n}\n",
    "row.swipeActions {\n    Button(M.remove, role: .destructive) { go() }\n}\n.contextMenu {\n    Button(M.remove, role: .destructive) { go() }\n}\n",
    "confirmationDialog(\n    title,\n    isPresented: Binding(get: { a != nil }, set: { if !$0 { a = nil } }),\n    presenting: a\n) { device in\n    Button(M.remove, role: .destructive) {\n        go()\n    }\n}\n",
    "private func remove() -> some View {\n    Button(role: .destructive) { go() } label: { Text(a) }\n}\nMenu {\n    remove()\n}\n",
  ]) {
    expect(codes(source)).toEqual([]);
  }
});

it("rejects shadows on whole views, which also draw a halo around every word inside a card", () => {
  for (const line of [
    ".shadow(color: .black, radius: 4)",
    "content.shadow(radius: 2)",
    "Text(title).shadow(color: shade, radius: 1, x: 0, y: 1)",
    "        shadow(color: token.color.color, radius: token.blur / 2, x: token.x, y: token.y)",
  ]) {
    expect(findViolations(line, "X.swift").map((v) => v.code)).toContain("content-shadow");
  }
  expect(
    findViolations(
      "shape.fill(fill).shadow(color: token.color.color, radius: token.blur / 2, x: token.x, y: token.y)",
      "X.swift",
    ),
  ).toEqual([]);
  expect(
    findViolations(
      ".hmRaised(Circle(), fill: Color.hmSurface, shadow: DesignTokens.Shadows.lift)",
      "X.swift",
    ),
  ).toEqual([]);
});

it("rejects plain buttons whose empty space cannot be tapped", () => {
  for (const line of [
    ".buttonStyle(.plain)",
    ".buttonStyle( .plain )",
    ".buttonStyle(PlainButtonStyle())",
    ".buttonStyle(.borderless)",
  ]) {
    expect(findViolations(line, "X.swift").map((v) => v.code)).toEqual(["plain-button"]);
  }
  expect(findViolations(".buttonStyle(.bordered)", "X.swift")).toEqual([]);
});

it("rejects the home-made pressable style on new buttons, so list rows and text buttons keep the system press feedback (ADR 0352)", () => {
  for (const line of [".buttonStyle(.pressable)", ".buttonStyle( .pressable )"]) {
    expect(findViolations(line, "X.swift").map((v) => v.code)).toEqual(["pressable-button"]);
  }
  expect(findViolations(".buttonStyle(.glass)", "X.swift")).toEqual([]);
});

it("sends every prominent button through prominentButton(), so its label never falls back to white on the near-white dark accent", () => {
  for (const line of [".buttonStyle(.glassProminent)", ".buttonStyle( .borderedProminent )"]) {
    expect(findViolations(line, "X.swift").map((v) => v.code)).toEqual(["prominent-button"]);
  }
  expect(findViolations(".prominentButton()", "X.swift")).toEqual([]);
  expect(findViolations(".prominentButton(.bordered)", "X.swift")).toEqual([]);
});

it("lets only the chat font file use the system serif, New York, and still rejects custom fonts there", () => {
  const answer = "Sources/HimawariDesign/ChatFont.swift";
  expect(findFontViolations(".hmType(Self.voice, design: .serif)", answer)).toEqual([]);
  expect(
    findFontViolations(
      '.font(.custom("STSongti-SC-Regular", size: 18, relativeTo: .body))',
      answer,
    ).map((v) => v.code),
  ).toEqual(["custom-font"]);
  expect(
    findFontViolations(
      ".hmType(Self.voice, design: .serif)",
      "Sources/HimawariChat/AnswerText.swift",
    ).map((v) => v.code),
  ).toEqual(["custom-font"]);
});

it("rejects custom and serif fonts so text stays on the system font", () => {
  for (const line of [
    '.font(.custom("STSongti-SC-Regular", size: 18, relativeTo: .body))',
    "Font.custom(name, fixedSize: size)",
    ".font(.system(size: 17, weight: .medium, design: .serif))",
    "system.fontDescriptor.withDesign(.serif)",
    'UIFont(name: "STSongti-SC-Bold", size: 18)',
    "CTFontCreateWithName(name as CFString, 12, nil)",
  ]) {
    expect(findFontViolations(line, "X.swift").map((v) => v.code)).toEqual(["custom-font"]);
  }
  for (const line of [
    ".font(.system(.body, weight: .semibold))",
    ".font(.system(size: 13, weight: .regular, design: .rounded))",
    "decoder.dateDecodingStrategy = .custom(Self.timestamp)",
    "UIFont.systemFont(ofSize: size, weight: .semibold)",
  ]) {
    expect(findFontViolations(line, "X.swift")).toEqual([]);
  }
});

it("accepts token-based code", () => {
  for (const line of [
    ".hmType(DesignTokens.TypeScale.body)",
    ".frame(width: DesignTokens.Size.composerButton, height: DesignTokens.Size.composerButton)",
    "RoundedRectangle(cornerRadius: DesignTokens.Radius.bubble, style: .continuous)",
    ".foregroundStyle(Color.hmMuted)",
    ".padding(.horizontal, 20)",
    ".hmLineHeight(DesignTokens.TypeScale.answer.lineHeight)",
    ".opacity(DesignTokens.Opacity.disabled)",
  ]) {
    expect(findViolations(line, "X.swift")).toEqual([]);
  }
});

const DIFF_BACKGROUNDS = ["diffAddedLine", "diffRemovedLine", "diffAddedWord", "diffRemovedWord"];

const readable = (bg, fg) =>
  Object.fromEntries(
    ["surface", "text", "muted", "danger", "success", "onText", "speak", ...DIFF_BACKGROUNDS].map(
      (name) => [name, ["surface", "onText", ...DIFF_BACKGROUNDS].includes(name) ? bg : fg],
    ),
  );
const tokens = {
  color: {
    light: {
      bg: "#fcfcfb",
      fill: "rgba(37,41,33,0.06)",
      ...readable("#fcfcfb", "#252921"),
    },
    dark: {
      bg: "#1e1e1e",
      fill: "rgba(228,228,225,0.08)",
      ...readable("#1e1e1e", "#e4e4e1"),
    },
  },
  shadow: {
    light: { lift: "0 2 10 rgba(0,0,0,0.07)" },
    dark: { lift: "0 2 10 rgba(0,0,0,0.35)" },
  },
  glass: { blur: 22 },
  radius: { card: 28 },
  size: { switch: [52, 32] },
  type: { body: [17, 400, 1.35], title1: [34, 700, 44] },
  icon: { stroke: 1.6 },
  processRow: { gap: 10 },
};

it("generates every token and rejects themes that differ", () => {
  const swift = generate(tokens);
  expect(swift).toContain("public static let bg = PaletteToken(");
  expect(swift).toContain("public static let switchWidth: CGFloat = 52");
  expect(swift).toContain(
    "TypeToken(size: 17, weight: 400, lineHeight: 17 * 1.35, face: .system, tracking: 0)",
  );
  expect(swift).toContain(
    "TypeToken(size: 34, weight: 700, lineHeight: 44, face: .system, tracking: 0)",
  );
  expect(parseColor("rgba(1,2,3,0.5)")).toEqual([1, 2, 3, 0.5]);
  expect(() => generate({ ...tokens, color: { light: { bg: "#000000" }, dark: {} } })).toThrow(
    "DESIGN_TOKEN_THEMES_DIFFER",
  );
  expect(() => parseColor("blue")).toThrow("DESIGN_TOKEN_COLOR_INVALID");
});

it("writes the Mac size next to the iPhone size of the same name", () => {
  const onMac = {
    note: "Mac",
    color: { light: { bg: "#ffffff" } },
    type: { body: [13, 400, 1.4], title1: [26, 700, 32] },
    size: { switch: [38, 22] },
  };
  const lines = generate({ ...tokens, onMac }).split("\n");
  const at = lines.findIndex((line) => line.includes("let switchWidth"));
  expect(lines.slice(at - 1, at + 6).map((line) => line.trim())).toEqual([
    "#if os(macOS)",
    "public static let switchWidth: CGFloat = 38",
    "public static let switchHeight: CGFloat = 22",
    "#else",
    "public static let switchWidth: CGFloat = 52",
    "public static let switchHeight: CGFloat = 32",
    "#endif",
  ]);
  const phone = lines.join("\n").replaceAll(/#if os\(macOS\)[^#]*#else/gu, "");
  expect(phone.replaceAll(/ *#endif\n| {8}(?=\n)/gu, "").replaceAll(/\n{2,}/gu, "\n")).toBe(
    generate(tokens).replaceAll(/\n{2,}/gu, "\n"),
  );
});

it("refuses an iPhone text size that has no Mac size, and a Mac name nothing uses", () => {
  expect(() => generate({ ...tokens, onMac: { type: { body: [13, 400] } } })).toThrow(
    "DESIGN_TOKEN_MAC_TYPE_MISSING title1",
  );
  expect(() =>
    generate({
      ...tokens,
      onMac: { type: { body: [13, 400], title1: [26, 700] }, size: { gone: 1 } },
    }),
  ).toThrow("DESIGN_TOKEN_MAC_UNKNOWN size.gone");
});

it("flattens one nested level and names value ranges by their ends", () => {
  const swift = generate({
    ...tokens,
    avatar: {
      size: 48,
      fill: "color.speak",
      busyGlow: {
        inset: -14,
        opacity: [0.45, 0.95],
        scale: [0.92, 1.14],
        easing: "ease-in-out",
      },
    },
    her: { pagePadding: [58, 16, 40] },
    options: { padding: [10, 16] },
  });
  expect(swift).toContain("public enum Avatar {");
  expect(swift).toContain("public static let size: CGFloat = 48");
  expect(swift).toContain("public static let busyGlowInset: CGFloat = -14");
  expect(swift).toContain("public static let busyGlowOpacityMin: CGFloat = 0.45");
  expect(swift).toContain("public static let busyGlowScaleMax: CGFloat = 1.14");
  expect(swift).toContain("public static let pagePaddingBottom: CGFloat = 40");
  expect(swift).toContain("public static let paddingVertical: CGFloat = 10");
  expect(swift).toContain("public static let paddingHorizontal: CGFloat = 16");
  expect(swift).not.toContain("let fill: CGFloat");
  expect(swift).not.toContain("busyGlowEasing");
});

it("fails when page code has a literal and when generated tokens are stale", async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), "himawari-apple-design-"));
  try {
    const apple = path.join(repo, "clients/apple");
    await mkdir(path.join(apple, "Sources/HimawariChat"), { recursive: true });
    await mkdir(path.join(apple, "Sources/HimawariDesign/Generated"), {
      recursive: true,
    });
    await mkdir(path.join(repo, "docs/assets/apple-clients/2026-11-25-v4"), {
      recursive: true,
    });
    await writeFile(
      path.join(repo, "docs/assets/apple-clients/2026-11-25-v4/tokens.json"),
      JSON.stringify(tokens),
    );
    await writeFile(
      path.join(apple, "Sources/HimawariDesign/Generated/DesignTokens.swift"),
      generate(tokens),
    );
    await writeAccent(apple, tokens);
    await writeFile(
      path.join(apple, "Sources/HimawariChat/Good.swift"),
      ".hmType(DesignTokens.TypeScale.body)\n",
    );
    expect(checkDesign(apple, repo)).toEqual({
      problems: [],
      tokensChecked: true,
    });

    await writeFile(
      path.join(apple, "Sources/HimawariChat/Bad.swift"),
      ".font(.system(size: 17))\n",
    );
    expect(checkDesign(apple, repo).problems.map((p) => p.code)).toEqual([
      "fixed-font",
      "number-literal",
    ]);

    await rm(path.join(apple, "Sources/HimawariChat/Bad.swift"));
    await writeFile(
      path.join(repo, "docs/assets/apple-clients/2026-11-25-v4/tokens.json"),
      JSON.stringify({ ...tokens, radius: { card: 30 } }),
    );
    expect(checkDesign(apple, repo).problems.map((p) => p.code)).toEqual(["tokens-stale"]);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

it("rejects literal colors and sizes in the Safari panel and keeps its token CSS fresh", async () => {
  expect(findWebViolations("color: #fff;", "popup.css").map((v) => v.code)).toEqual([
    "web-color-literal",
  ]);
  expect(
    findWebViolations("el.style.color = 'rgba(0,0,0,1)'", "popup.js").map((v) => v.code),
  ).toEqual(["web-color-literal"]);
  expect(findWebViolations("padding: 14px;", "popup.css").map((v) => v.code)).toEqual([
    "web-number-literal",
  ]);
  expect(findWebViolations("padding: var(--handover-card-padding);", "popup.css")).toEqual([]);
  expect(findWebViolations("margin: 0; flex: 1 1 auto;", "popup.css")).toEqual([]);
  const css = generateCss(tokens);
  expect(css).toContain("--color-bg: rgba(252, 252, 251, 1);");
  expect(css).toContain("--size-switch: 52px 32px;");
  expect(css).toContain("--type-body-line-height: 1.35;");
  expect(css).toContain("--type-title-1-line-height: 44px;");
  expect(css).toMatch(
    /@media \(prefers-color-scheme: dark\) \{\n {2}:root \{\n {4}--color-bg: rgba\(30, 30, 30, 1\);/u,
  );

  const repo = await mkdtemp(path.join(os.tmpdir(), "himawari-apple-web-"));
  try {
    const apple = path.join(repo, "clients/apple");
    const web = path.join(apple, "App/SafariExtension/Resources");
    await mkdir(web, { recursive: true });
    await mkdir(path.join(apple, "Sources/HimawariDesign/Generated"), {
      recursive: true,
    });
    await mkdir(path.join(repo, "docs/assets/apple-clients/2026-11-25-v4"), {
      recursive: true,
    });
    await writeFile(
      path.join(repo, "docs/assets/apple-clients/2026-11-25-v4/tokens.json"),
      JSON.stringify(tokens),
    );
    await writeFile(
      path.join(apple, "Sources/HimawariDesign/Generated/DesignTokens.swift"),
      generate(tokens),
    );
    await writeAccent(apple, tokens);
    await writeFile(path.join(web, "tokens.css"), css);
    await writeFile(path.join(web, "popup.css"), "body { background: var(--color-bg); }\n");
    expect(checkDesign(apple, repo)).toEqual({
      problems: [],
      tokensChecked: true,
    });
    await writeFile(path.join(web, "tokens.css"), "");
    await writeFile(path.join(web, "popup.css"), "body { background: #fff; }\n");
    expect(
      checkDesign(apple, repo)
        .problems.map((p) => p.code)
        .sort(),
    ).toEqual(["tokens-stale", "web-color-literal"]);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

it("rejects tap and long-press gestures that VoiceOver cannot reach", () => {
  expect(
    findViolations(".contentShape(Rectangle())\n.onTapGesture(perform: open)\n", "X.swift").map(
      (v) => v.code,
    ),
  ).toEqual(["gesture-without-button"]);
  expect(findViolations(".onLongPressGesture { start() }", "X.swift").map((v) => v.code)).toEqual([
    "gesture-without-button",
  ]);
  for (const source of [
    ".onTapGesture(perform: open)\n.accessibilityAction(named: Text(label), open)",
    ".onTapGesture { open() }\n.accessibilityAddTraits(.isButton)",
    ".onTapGesture { focus() }\n.gesture(\n  LongPressGesture()\n    .onEnded { _ in end() }\n)\n.accessibilityHidden(true)",
  ]) {
    expect(findViolations(source, "X.swift")).toEqual([]);
  }
  expect(
    findViolations(
      ".onTapGesture { open() }\n}\nText(a).accessibilityAddTraits(.isButton)",
      "X.swift",
    ).map((v) => v.code),
  ).toEqual(["gesture-without-button"]);
});

it("rejects swipe actions on a page that offers no context menu for them", () => {
  const row =
    "Row(item)\n.swipeActions(edge: .trailing) {\n  Button(M.restore) { restore(item) }\n}\n";
  expect(findViolations(row, "X.swift").map((v) => v.code)).toEqual(["swipe-without-menu"]);
  expect(
    findViolations(`${row}.contextMenu {\n  Button(M.restore) { restore(item) }\n}\n`, "X.swift"),
  ).toEqual([]);
});

it("rejects a hidden system navigation bar, an app-only appearance and fixed font sizes", () => {
  for (const [line, code] of [
    ["toolbar(.hidden, for: .navigationBar)", "hidden-navigation-bar"],
    [".navigationBarHidden(true)", "hidden-navigation-bar"],
    [".toolbarVisibility(.hidden, for: .navigationBar)", "hidden-navigation-bar"],
    [".preferredColorScheme(.dark)", "app-color-scheme"],
    [".font(.system(size: DesignTokens.ProcessRow.fontSize))", "fixed-font"],
  ]) {
    expect(findViolations(line, "X.swift").map((v) => v.code)).toEqual([code]);
  }
  for (const line of [
    ".font(.custom(name, size: DesignTokens.TypeScale.body.size, relativeTo: .body))",
    ".font(.body)",
    ".toolbar(.hidden, for: .tabBar)",
  ]) {
    expect(findViolations(line, "X.swift")).toEqual([]);
  }
});

it("measures text contrast of the approved tokens in light and dark", () => {
  expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
  const ownColors = { ...TEXT_CONTRAST, systemBackgrounds: {}, glass: undefined };
  const palette = {
    bg: "#ffffff",
    surface: "#ffffff",
    text: "#000000",
    muted: "#767676",
    danger: "#000000",
    success: "#000000",
    speak: "#000000",
    onText: "#ffffff",
    diffAddedLine: "rgba(0,128,0,0.12)",
    diffRemovedLine: "rgba(128,0,0,0.12)",
    diffAddedWord: "rgba(0,128,0,0.3)",
    diffRemovedWord: "rgba(128,0,0,0.3)",
  };
  expect(findContrastProblems({ color: { light: palette } }, ownColors)).toEqual([]);
  expect(
    findContrastProblems(
      { color: { light: { ...palette, diffAddedWord: "#202020" } } },
      ownColors,
    ).map((p) => [p.fg, p.bg]),
  ).toEqual([["text", "diffAddedWord"]]);
  const low = findContrastProblems(
    { color: { light: { ...palette, muted: "#999999" } } },
    ownColors,
  );
  expect(low.map((p) => [p.appearance, p.fg, p.bg])).toEqual([
    ["light", "muted", "bg"],
    ["light", "muted", "surface"],
  ]);
  expect(low[0].ratio).toBeLessThan(4.5);
  expect(
    findContrastProblems(
      { color: { dark: { ...palette, muted: "rgba(0,0,0,0.2)" } } },
      ownColors,
    ).map((p) => p.fg),
  ).toEqual(["muted", "muted"]);
});

it("checks every code color against the code block background, not only the page background", () => {
  const palette = {
    bg: "#fcfcfb",
    surface: "#ffffff",
    text: "#252921",
    muted: "#565b50",
    sun: "#9a6200",
    glyph: "#8a5a00",
    danger: "#a73c30",
    success: "#42682a",
    speak: "#252921",
    onText: "#fcfcfb",
    bubbleCode: "rgba(37,41,33,0.11)",
    diffAddedLine: "rgba(66,104,42,0.12)",
    diffRemovedLine: "rgba(167,60,48,0.1)",
    diffAddedWord: "rgba(66,104,42,0.28)",
    diffRemovedWord: "rgba(167,60,48,0.24)",
  };
  const use = {
    codeKeyword: "glyph",
    codeString: "success",
    codeComment: "muted",
    link: "sun",
  };
  expect(findContrastProblems({ color: { light: palette }, colorUse: use })).toEqual([]);
  const problems = findContrastProblems({
    color: { light: palette },
    colorUse: { ...use, codeKeyword: "sun" },
  });
  expect(problems.map((p) => [p.fg, p.bg])).toEqual([["codeKeyword(sun)", "bubbleCode"]]);
  expect(problems[0].ratio).toBeCloseTo(4.03, 1);
});

it("lets the baseline hold known debt but never more, and flags entries that went stale", () => {
  const found = [
    { file: "A.swift", line: 1, code: "number-literal" },
    { file: "A.swift", line: 2, code: "number-literal" },
    { file: "B.swift", line: 1, code: "number-literal" },
  ];
  expect(
    applyBaseline(found, [{ file: "A.swift", code: "number-literal", count: 2, why: "x" }]),
  ).toEqual([found[2]]);
  expect(
    applyBaseline(found, [{ file: "A.swift", code: "number-literal", count: 1, why: "x" }]).length,
  ).toBe(3);
  expect(
    applyBaseline(found.slice(2), [
      { file: "A.swift", code: "number-literal", count: 2, why: "x" },
    ]).map((p) => p.code),
  ).toEqual(["number-literal", "baseline-stale"]);
  expect(
    applyBaseline(found.slice(0, 2), [{ file: "A.swift", code: "number-literal", count: 2 }]).map(
      (p) => p.code,
    ),
  ).toEqual(["baseline-without-reason"]);
});

it("rejects she, her and their Chinese and Japanese forms in Himawari's interface text", () => {
  for (const line of [
    '"chat.reply.toAgent" = "回复她";',
    '"chat.reply.toAgent" = "彼女への返信";',
    'text("你的称呼", ja: "呼び名", en: "What she calls you")',
    '"permission.note" = "Her model answers from the server";',
  ]) {
    expect(findPronounViolations(line, "X.strings").map((v) => v.code)).toEqual([
      "himawari-pronoun",
    ]);
  }
  for (const line of [
    'case herApprovals = "next-3-her-approvals"',
    'case her = "self"',
    '"chat.reply.toAgent" = "回复 Himawari";',
    'text("Himawari 用的模型", ja: "Himawari が使うモデル", en: "Himawari\'s model")',
    "if !her.isEmpty {",
  ]) {
    expect(findPronounViolations(line, "X.swift")).toEqual([]);
  }
});

it("emits bubble color presets and checks their text contrast in both appearances", () => {
  const preset = (bubble) => ({
    id: "sample",
    zh: "样",
    ja: "サ",
    en: "Sample",
    light: { bubble, on: "#fcfcfb" },
    dark: { bubble, on: "#fcfcfb" },
  });
  const swift = generate({
    ...tokens,
    bubbleOwnerPresets: [preset("#2f5f8f")],
  });
  expect(swift).toContain("public enum BubbleOwnerPresets {");
  expect(swift).toContain('BubbleOwnerPreset(id: "sample", titleZh: "样"');
  expect(() =>
    generate({
      ...tokens,
      bubbleOwnerPresets: [preset("#2f5f8f"), preset("#3f3f3d")],
    }),
  ).toThrow("DESIGN_TOKEN_BUBBLE_PRESET_DUPLICATE");
  const palette = {
    bg: "#fcfcfb",
    surface: "#ffffff",
    onText: "#fcfcfb",
    text: "#252921",
  };
  const problems = findContrastProblems(
    {
      color: { light: palette, dark: palette },
      bubbleOwnerPresets: [preset("#f2bb4f")],
    },
    { minimum: 4.5, foregrounds: [], backgrounds: [], pairs: [] },
  );
  expect(problems.map((p) => `${p.appearance} ${p.fg}`)).toEqual([
    "light sample.on",
    "dark sample.on",
  ]);
});

it("rejects the gold theme color and an app-wide tint at the root, with the lines that painted the app gold (ADR 0352)", () => {
  expect(
    findThemeViolations("        .tint(Color.hmSun)\n", "Sources/HimawariShell/RootView.swift").map(
      (v) => v.code,
    ),
  ).toEqual(["no-theme-color"]);
  expect(
    findThemeViolations(
      "        let host = UIHostingController(rootView: HandoverSheetScene(model: model).tint(Color.hmSun))\n",
      "Sources/HimawariShare/ExtensionSupport.swift",
    ).map((v) => v.code),
  ).toEqual(["no-theme-color"]);
  expect(
    findThemeViolations(
      "                    .foregroundStyle(Color.hmSun)\n",
      "Sources/HimawariChat/BackgroundWorkView.swift",
    ).map((v) => v.code),
  ).toEqual(["no-theme-color"]);
  expect(
    findThemeViolations(
      ".fill(sun ? DesignTokens.Colors.sunBright.color : DesignTokens.Colors.success.color)\n",
      "Sources/HimawariManage/ManageDemo.swift",
    ).map((v) => v.code),
  ).toEqual(["no-theme-color"]);
  expect(
    findThemeViolations(
      "        .tint(Color.hmPurple)\n",
      "Sources/HimawariShell/RootView.swift",
    ).map((v) => v.code),
  ).toEqual(["no-theme-color"]);
  expect(
    findThemeViolations("        .tint(Color.hmText)\n", "Sources/HimawariShell/RootView.swift"),
  ).toEqual([]);
  expect(
    findThemeViolations(
      "            .tint(Color.hmText)\n",
      "Sources/HimawariShell/SignInView.swift",
    ),
  ).toEqual([]);
  expect(
    findThemeViolations("let petal = Color.hmSun\n", "Sources/HimawariDesign/Sunflower.swift"),
  ).toEqual([]);
});

it("rejects a sheet sized to its measured content, which cut a long memory off (I-261217-vcpz)", () => {
  expect(
    findStructureViolations(
      "            .presentationDetents(detailHeight > 0 ? [.height(detailHeight)] : [.medium])\n",
      "Sources/HimawariManage/MemoryRootView.swift",
    ).map((v) => v.code),
  ).toEqual(["no-measured-sheet"]);
  expect(
    findStructureViolations("            .presentationDetents([.medium, .large])\n", "X.swift"),
  ).toEqual([]);
  expect(
    findStructureViolations("            .presentationDetents([.height(320)])\n", "X.swift"),
  ).toEqual([]);
});

it("rejects a capsule drawn behind a button, and accepts system button styles", () => {
  const memoryDetail = [
    "            Button(action: edit) {",
    "                Text(M.memoryEditAction)",
    "                    .hmType(L.action)",
    "                    .foregroundStyle(Color.hmText)",
    "                    .padding(.horizontal, L.pillPaddingHorizontal)",
    "                    .frame(minHeight: L.pill)",
    "                    .background(Color.hmFill, in: Capsule())",
    "            }",
    "            .buttonStyle(.pressable)",
  ].join("\n");
  expect(
    findStructureViolations(
      memoryDetail,
      "Sources/HimawariManage/Memory/MemoryDetailSheet.swift",
    ).map((v) => [v.code, v.line]),
  ).toEqual([["no-hand-drawn-button", 1]]);
  const style = [
    "public struct CapsuleButtonStyle: ButtonStyle {",
    "    public func makeBody(configuration: Configuration) -> some View {",
    "        CapsuleButtonBody { configuration.label }",
    "    }",
    "}",
    "private struct CapsuleButtonBody<Label: View>: View {",
    "    var body: some View {",
    "        label.background(Color.hmText, in: Capsule())",
    "    }",
    "}",
  ].join("\n");
  expect(findStructureViolations(style, "X.swift").map((v) => v.code)).toEqual([
    "no-hand-drawn-button",
  ]);
  const bar = [
    "        Button {",
    "            viewing = true",
    "        } label: {",
    "            WritingBar()",
    "        }",
    "struct WritingBar: View {",
    "    var body: some View {",
    "        Capsule().fill(Color.hmFill)",
    "    }",
    "}",
  ].join("\n");
  expect(findStructureViolations(bar, "X.swift")).toEqual([]);
  const system = [
    "            Button(M.memoryEditAction, action: edit)",
    "                .buttonStyle(.glass)",
    "            Button(role: .destructive) {",
    "                delete()",
    "            } label: {",
    "                Text(M.memoryDeleteAction)",
    "            }",
    "            .buttonStyle(.glass)",
  ].join("\n");
  expect(findStructureViolations(system, "X.swift")).toEqual([]);
});

it("generates the app accent color from the text token, so buttons and links are black or white", () => {
  const accent = JSON.parse(generateAccentColor(tokens));
  expect(accent.colors).toHaveLength(2);
  expect(accent.colors[0].color.components).toEqual({
    alpha: "1.000",
    blue: "0.129",
    green: "0.161",
    red: "0.145",
  });
  expect(accent.colors[1].appearances).toEqual([{ appearance: "luminosity", value: "dark" }]);
  expect(accent.colors[1].color.components.red).toBe("0.894");
});

const shippedTimerRow = `    private func row(_ timer: OwnerTimer) -> some View {
        HStack(spacing: SL.rowGap) {
            Button { open(timer.timerId) } label: {
                VStack(alignment: .leading, spacing: SL.rowTextGap) {
                    Text(timer.name)
                        .hmType(SL.rowValue)
                        .foregroundStyle(Color.hmText)
                        .lineLimit(1)`;

const shippedListenCapsule = `    static func capsule(_ title: String, primary: Bool) -> some View {
        Text(title)
            .font(.system(size: 15, weight: primary ? .semibold : .regular))
            .foregroundStyle(primary ? Color.hmOnText : Color.hmText)
            .padding(.horizontal, primary ? 18 : 16)
            .frame(height: 44)
            .background(primary ? Color.hmText : Color.hmFill, in: Capsule())
    }`;

const shippedStepsClose = `                    Button(action: close) {
                        Icon(.x, size: DesignTokens.IconSize.glassButton)
                            .foregroundStyle(Color.hmText)
                            .frame(width: DesignTokens.Size.glassButton, height: DesignTokens.Size.glassButton)
                            .background(Color.hmFill, in: Circle())
                    }
                    .buttonStyle(.pressable)`;

it("catches the timer row that opened its page from a plain button and showed no arrow", () => {
  const codes = findDrillInViolations(
    shippedTimerRow,
    "Sources/HimawariManage/Timers/TimerRows.swift",
  ).map((v) => v.code);
  expect(codes).toEqual(["drill-in-button"]);
  const fixed = `            NavigationLink(value: HerPage.Page.timer(timer.timerId)) {
                VStack(alignment: .leading, spacing: SL.rowTextGap) {`;
  expect(findDrillInViolations(fixed, "Sources/HimawariManage/Timers/TimerRows.swift")).toEqual([]);
  expect(
    findDrillInViolations(
      `Button(M.open) { openURL(url) }`,
      "Sources/HimawariManage/AboutPage.swift",
    ),
  ).toEqual([]);
});

it("catches a back action that pops whatever page is on top", () => {
  const file = "Sources/HimawariManage/HerPage.swift";
  for (const line of [
    "AppConnectionPage(store: connections, name: name) { path.removeLast() }",
    "if !path.isEmpty { path.removeLast() }",
    "_ = path.popLast()",
  ])
    expect(findViolations(line, file).map((v) => v.code)).toEqual(["blind-pop"]);
  expect(findViolations("AppConnectionPage(name: name) { path.leave(page) }", file)).toEqual([]);
});

it("catches the allowances page that said there were none before the list had loaded", () => {
  const file = "Sources/HimawariManage/HerAllowancesPage.swift";
  const shipped = `                if memory.allowances.isEmpty {
                    EmptyState(title: M.allowancesEmptyTitle, systemImage: "checkmark.shield")
                }`;
  expect(findEmptyStateViolations(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["empty-before-loaded", 2],
  ]);
  const fixed = `switch memory.phase {
       case .loading: ProgressView()
       case .failed: LoadFailedState(title: M.allowancesLoadFailed) { await memory.load() }
       case .loaded: EmptyState(title: M.allowancesEmptyTitle, systemImage: "checkmark.shield")
       }`;
  expect(findEmptyStateViolations(fixed, file)).toEqual([]);
  const readOnce = `if let diff {
            EmptyState(title: M.diffTooLarge, systemImage: "doc.text.magnifyingglass")
        } else if failed {
            ContentUnavailableView(M.diffLoadFailed, systemImage: "exclamationmark.triangle")
        } else {
            ProgressView()
        }`;
  expect(findEmptyStateViolations(readOnce, file)).toEqual([]);
  expect(
    findEmptyStateViolations(readOnce.replace("else if failed", "else if stale"), file),
  ).toHaveLength(1);
});

it("catches the declined password request that closed even when the refusal was never sent", () => {
  const file = "Sources/HimawariManage/Vault/VaultPages.swift";
  const shipped = `        Task {
            defer { busy = false }
            try? await model.deny(request)
            close()
        }`;
  expect(findSwallowedFailures(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["closes-on-failure", 3],
  ]);
  const fixed = `            do {
                try await model.deny(request)
                close()
            } catch {
                failure = VaultAssembly.message(error)
            }`;
  expect(findSwallowedFailures(fixed, file)).toEqual([]);
  expect(findSwallowedFailures("try? await Task.sleep(for: .seconds(1))\nreload()", file)).toEqual(
    [],
  );
});

it("catches a picked photo shrunk and copied on the main thread", () => {
  const file = "Sources/HimawariChat/Attach/AttachSources.swift";
  const shipped = `enum AttachReader {
    static func image(data: Data, name: String) -> ChatAttachment? {
        guard let jpeg = ImageDownsampling.jpeg(data, quality: jpegQuality) else { return nil }
        let original = try? ChatFileShelf.applicationSupport().keep(data, named: name, id: id)
        return ChatAttachment(name: "{\\(name)", content: .image(data: jpeg, original: original))
    }
}`;
  expect(findMainThreadReads(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["main-thread-read", 3],
    ["main-thread-read", 4],
  ]);
  const fixed = shipped
    .replace("    static func", "    @concurrent\n    static func")
    .replace(") -> ChatAttachment?", ") async -> ChatAttachment?");
  expect(findMainThreadReads(fixed, file)).toEqual([]);
  const detached = `    private static func photoImage(_ url: URL) async -> UIImage? {
        let data = await Task.detached(priority: .utility) { () -> Data? in
            guard let original = try? Data(contentsOf: url) else { return nil }
            return ImageDownsampling.jpeg(original, maxPixels: pixels, quality: 0.8)
        }.value
        let again = try? Data(contentsOf: url)
    }`;
  expect(findMainThreadReads(detached, file).map((v) => v.line)).toEqual([6]);
  const demo = `#if DEBUG\n${shipped}\n#endif`;
  expect(findMainThreadReads(demo, "Sources/HimawariShell/DemoHandOver.swift")).toEqual([]);
  expect(findMainThreadReads(`import SwiftUI\n${demo}`, file)).toHaveLength(2);
});

it("catches a picture decoded from base64 on the main thread", () => {
  const file = "Sources/HimawariChat/ChatStore.swift";
  const shipped = `    public func attachmentImage(_ ref: String) async -> Data? {
        guard let text = try? await api.texts(for: [ref])[ref],
              let data = Data(base64Encoded: String(text))
        else { return nil }
        return data
    }`;
  expect(findMainThreadReads(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["main-thread-read", 3],
  ]);
});

it("catches an answer of the server decoded on the main thread", () => {
  const file = "Sources/HimawariManage/Memory/MemoryStore.swift";
  const shipped = `    public func load() async {
        do {
            async let overviewData = gateway.read(.v2, "memory.overview.read")
            let decoder = JSONDecoder()
            overview = try decoder.decode(Snapshot<MemoryOverview>.self, from: try await overviewData).payload
            timers = try TimersSnapshot.decode(try await gateway.read(.v2, "timers.read"))
        }
    }`;
  expect(findMainThreadReads(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["main-thread-read", 5],
    ["main-thread-read", 6],
  ]);
  const fixed = `    public func load() async {
        do {
            overview = try await gateway.snapshot(.v2, "memory.overview.read", as: MemoryOverview.self)
            timers = try await gateway.read(.v2, "timers.read", decode: TimersSnapshot.decode)
        }
    }`;
  expect(findMainThreadReads(fixed, file)).toEqual([]);
});

it("catches a failed option that only vibrates", () => {
  const file = "Sources/HimawariChat/MessageOptionsView.swift";
  const shipped = `            do {
                try await choose(item)
            } catch {
                Haptics.shared.report(.taskFailed)
                sending = nil
                withAnimation(.easeOut(duration: 0.25)) { answered = false }
            }`;
  expect(findWordlessFailures(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["only-a-buzz", 4],
  ]);
  const fixed = `                if let reason = Self.describe(problem) {
                    Haptics.shared.report(.taskFailed)
                    attachProblem = reason
                }`;
  expect(findWordlessFailures(fixed, file)).toEqual([]);
});

it("catches chat pictures that stay in memory for as long as the app runs", () => {
  const file = "Sources/HimawariChat/ChatStore.swift";
  const shipped = `    @ObservationIgnored private var stepImages: [String: Data] = [:]
    @ObservationIgnored var attachmentImages: [String: Data] = [:]
    private var thumbnails = [URL: UIImage]()`;
  expect(findEndlessPictures(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["keeps-every-picture", 1],
    ["keeps-every-picture", 2],
    ["keeps-every-picture", 3],
  ]);
  const fixed = `    @ObservationIgnored var attachmentImages = ImageMemory()
    public internal(set) var texts: [String: String] = [:]
    let images: [String: Data]`;
  expect(findEndlessPictures(fixed, file)).toEqual([]);
});

it("catches a hidden scroller that a mouse brings back next to lazy rows", () => {
  const file = "Sources/HimawariChat/ChatTranscript.swift";
  const shipped = `        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) { rows }
        }
        .scrollIndicators(.hidden)
        ScrollView(.vertical, showsIndicators: false) { other }`;
  expect(findReturningScrollers(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["scroller-comes-back", 4],
    ["scroller-comes-back", 5],
  ]);
  expect(
    findReturningScrollers(
      shipped.replace("(.hidden)", "(.never)").split("\n").slice(0, 4).join("\n"),
      file,
    ),
  ).toEqual([]);
  const fixedRows = `        ScrollView {
            VStack(spacing: 0) { rows }
        }
        .scrollIndicators(.hidden)`;
  expect(findReturningScrollers(fixedRows, file)).toEqual([]);
  const macList = `            ScrollView {
                LazyVStack(alignment: .leading) { rows }
            }`;
  const macFile = "Sources/HimawariDesign/Mac/ListAndDetail.swift";
  expect(findReturningScrollers(macList, macFile).map((v) => [v.code, v.line])).toEqual([
    ["scroller-comes-back", 1],
  ]);
  expect(findReturningScrollers(macList.replace("ScrollView", "SteadyScroll"), macFile)).toEqual(
    [],
  );
});

it("catches two wide buttons that share one row at every text size", () => {
  const file = "Sources/HimawariManage/Waiting/WaitingCards.swift";
  const shipped = `            HStack(spacing: 8) {
                Button(decline.label, action: decline.action)
                    .buttonStyle(.glass)
                    .controlSize(.large)
                    .buttonSizing(.flexible)
                Button(confirm.label, action: confirm.action)
                    .prominentButton()
                    .controlSize(.large)
                    .buttonSizing(.flexible)
            }`;
  expect(findSqueezedButtons(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["squeezed-buttons", 1],
  ]);
  const wideWords = `        HStack(spacing: 10) {
            Button(action: close) {
                Text(L.text("browser.phone.noNeed"))
                    .frame(maxWidth: .infinity)
            }
            .prominentButton(.secondary)
            Button { openOnPhone(address) } label: {
                Text(OwnDevice.text("browser.phone.open"))
                    .frame(maxWidth: .infinity)
            }
            .prominentButton()
        }`;
  expect(findSqueezedButtons(wideWords, file).map((v) => [v.code, v.line])).toEqual([
    ["squeezed-buttons", 1],
  ]);
  const paired = `            ButtonPair {
                Button(confirm.label, action: confirm.action).prominentButton()
            } other: {
                Button(decline.label, action: decline.action).buttonStyle(.glass)
            }`;
  expect(findSqueezedButtons(paired, file)).toEqual([]);
  expect(findSqueezedButtons(shipped.replace("HStack(spacing: 8)", "VStack"), file)).toEqual([]);
  const oneWide = `            HStack(spacing: 8) {
                Image(systemName: "bell")
                Button("好") {}
                    .buttonSizing(.flexible)
            }`;
  expect(findSqueezedButtons(oneWide, file)).toEqual([]);
});

it("catches a notice that the second tap puts away at once", () => {
  const file = "Sources/HimawariChat/ChatView.swift";
  const shipped = `            .task(id: copiedCount) {
                guard copiedCount > 0 else { return }
                try? await Task.sleep(for: .seconds(DesignTokens.Chat.copiedToastSeconds))
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { copiedShown = false }
            }
                .task(id: copied) {
                    guard copied > 0 else { return }
                    try? await Task.sleep(for: .seconds(1.5))
                    showingCheck = false
                }`;
  expect(findCutShortTimers(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["cut-short-timer", 3],
    ["cut-short-timer", 8],
  ]);
  const fixed = `            .task(id: copiedCount) {
                guard copiedCount > 0 else { return }
                try? await Task.sleep(for: .seconds(CopiedToast.seconds))
                guard !Task.isCancelled else { return }
                copiedShown = false
            }
            .task {
                guard let openAfter else { return }
                try? await Task.sleep(for: openAfter)
                showingSteps = true
            }`;
  expect(findCutShortTimers(fixed, file)).toEqual([]);
});

it("catches a looping animation that asks for every frame the screen can draw", () => {
  const file = "Sources/HimawariChat/ProcessRowView.swift";
  const shipped = `            TimelineView(.animation) { context in
                glyph
            }
            TimelineView(.animation(minimumInterval: nil, paused: paused)) { context in
            TimelineView(.animation(paused: paused)) { context in`;
  expect(findUncappedLoops(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["uncapped-loop", 1],
    ["uncapped-loop", 4],
    ["uncapped-loop", 5],
  ]);
  const fixed = `            TimelineView(.looping) { context in
            TimelineView(.periodic(from: .now, by: 1)) { context in
            withAnimation(step.animation) { stage = step.stage }
            case .idling: .animation(minimumInterval: SunflowerSeeds.idleFrameInterval)`;
  expect(findUncappedLoops(fixed, file)).toEqual([]);
});

it("catches a view that can only be compared on the main thread, so the page over the chat was rebuilt in some launches", () => {
  const file = "Sources/HimawariShell/StableContent.swift";
  const shipped = `struct StableContent<Key: Equatable, Content: View>: View, @MainActor Equatable {
    let key: Key
    static func == (lhs: StableContent, rhs: StableContent) -> Bool { lhs.key == rhs.key }`;
  expect(findMainOnlyComparisons(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["compared-on-main-only", 1],
  ]);
  const fixed = `struct StableContent<Key: Equatable & Sendable, Content: View>: View, Equatable {
    nonisolated let key: Key
    nonisolated static func == (lhs: StableContent, rhs: StableContent) -> Bool { lhs.key == rhs.key }`;
  expect(findMainOnlyComparisons(fixed, file)).toEqual([]);
});

it("catches a page that sets still things moving again, so its screenshot never settled", () => {
  const file = "Sources/HimawariShell/RootView.swift";
  const shipped = "            .environment(\\.stillFrames, covered)";
  expect(findWokenStills(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["wakes-stills", 1],
  ]);
  for (const kept of ["covered || stillFrames", "environment.stillFrames"])
    expect(findWokenStills(`            .environment(\\.stillFrames, ${kept})`, file)).toEqual([]);
  expect(findWokenStills(shipped, "Sources/HimawariShell/DemoScenes.swift")).toEqual([]);
});

it("catches a switch that jumps back until the server answers", () => {
  const file = "Sources/HimawariManage/MemoryRootView.swift";
  const shipped = `                Toggle(isOn: Binding(get: { !overview.capturePaused }, set: { setRemembering($0) })) {
                    Text(M.rememberNew)
                }
                        Toggle(M.agentPaused, isOn: Binding(
                            get: { agent.status == .paused },`;
  expect(findForgetfulSwitches(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["switch-forgets-tap", 1],
    ["switch-forgets-tap", 4],
  ]);
  const fixed = `                ServerSwitch(isOn: !overview.capturePaused, change: setRemembering) {
                    Text(M.rememberNew)
                }
                Toggle(M.agentGrantWrite, isOn: $choice.write)`;
  expect(findForgetfulSwitches(fixed, file)).toEqual([]);
});

it("catches a copy button that says nothing", () => {
  const file = "Sources/HimawariChat/ChatView.swift";
  const shipped = `    private func copyCode(_ code: String) {
        UIPasteboard.general.string = code
    }`;
  expect(findSilentCopies(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["silent-copy", 2],
  ]);
  const fixed = `        UIPasteboard.general.string = text
        #endif
        withAnimation(.easeIn(duration: 0.15)) { copiedShown = true }`;
  expect(findSilentCopies(fixed, file)).toEqual([]);
  expect(findSilentCopies("let shared = UIPasteboard.general.string == nil", file)).toEqual([]);
});

it("catches a copy that only works on one of the two platforms", () => {
  const file = "Sources/HimawariChat/ChatView.swift";
  const shipped = `    private func copyToPasteboard(_ text: String) {
        #if os(iOS)
        UIPasteboard.general.string = text
        #endif
        withAnimation(.easeIn(duration: 0.15)) { copiedShown = true }`;
  expect(findPasteboardWrites(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["copies-by-hand", 3],
  ]);
  expect(
    findPasteboardWrites("NSPasteboard.general.setString(text, forType: .string)", file).length,
  ).toBe(1);
  expect(findPasteboardWrites("        SystemCopy.write(text)", file)).toEqual([]);
  expect(findPasteboardWrites("let now = UIPasteboard.general.changeCount", file)).toEqual([]);
  expect(findSilentCopies("        SystemCopy.write(text)", file).length).toBe(1);
  expect(findPasteboardWrites(shipped, "Sources/HimawariDesign/SystemCopy.swift")).toEqual([]);
});

it("catches a chat page that rebuilds the whole list on every key", () => {
  const file = "Sources/HimawariChat/ChatView.swift";
  const shipped = `            ChatTranscript(store: store, actions: rowActions)
            .environment(\\.processOffline, store.offlineShown)
            .environment(\\.writtenSoFar, { [store] itemId in store.written[itemId]?.text })
            .environment(\\.openURL, OpenURLAction { url in .handled })
        let models = store.rowModels(of: rows, in: threadId, look: look)`;
  expect(findChatListRebuilds(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["chat-list-rebuilt", 1],
    ["chat-list-rebuilt", 3],
    ["chat-list-rebuilt", 4],
    ["chat-list-rebuilt", 5],
  ]);
  const fixed = `            ChatTranscript(store: store, actions: rowActions)
                .equatable()
            .environment(\\.processOffline, store.offlineShown)`;
  expect(findChatListRebuilds(fixed, file)).toEqual([]);
  expect(findChatListRebuilds(shipped, "Sources/HimawariChat/ChatTranscript.swift")).toEqual([]);
});

it("catches a second place that puts the chat page together by hand", () => {
  const shipped = `public struct MainChatPane: View {
    public var body: some View {
        Group {
            if let mainThreadId = lookup.threadId {
                ChatView(store: chat, threadId: mainThreadId)
                    .environment(\\.chatStopRun, stopRun)
                    .environment(\\.chatChooseOption, chooseOption)`;
  for (const file of [
    "Sources/HimawariShell/SidebarPanes.swift",
    "Sources/HimawariMacUI/MacMainView.swift",
  ]) {
    expect(findChatAssembledElsewhere(shipped, file).map((v) => [v.code, v.line])).toEqual([
      ["chat-assembled-elsewhere", 5],
    ]);
  }
  const shared = shipped.replace("ChatView(store: chat,", "MainChat(model: model, chat: chat,");
  expect(findChatAssembledElsewhere(shared, "Sources/HimawariShell/SidebarPanes.swift")).toEqual(
    [],
  );
  expect(findChatAssembledElsewhere(shipped, "Sources/HimawariShell/RootView.swift")).toEqual([]);
  expect(
    findChatAssembledElsewhere(
      `#if DEBUG\n${shipped}\n#endif`,
      "Sources/HimawariShell/DemoScenes.swift",
    ),
  ).toEqual([]);
});

const generatedSizes = `
    public enum Size {
        #if os(macOS)
        public static let minTapTarget: CGFloat = 28
        #else
        public static let minTapTarget: CGFloat = 44
        #endif
        public static let composerHeight: CGFloat = 62
        public static let rowGap: CGFloat = 12
    }
    public enum Mac {
        public static let inputRowHeight: CGFloat = 52
    }
`;

it("knows which sizes were only ever chosen for a finger", () => {
  expect([...phoneSizes(generatedSizes)]).toEqual(["Size.composerHeight"]);
});

it("rejects a sunflower floating over the Mac chat, as it covered the first row of a table", () => {
  const floating = `private var header: some View {
    ChatPuck(state: transcriptState, mood: avatarMood, step: avatarStep, open: openHerPage)
}`;
  const found = (source, file) =>
    findPhoneOnTheMac(source, file, phoneSizes(generatedSizes)).map((v) => [v.code, v.line]);
  expect(found(floating, "Sources/HimawariChat/ChatView.swift")).toEqual([
    ["mascot-over-words", 2],
  ]);
  expect(found(`#if os(iOS)\n${floating}\n#endif`, "Sources/HimawariChat/ChatView.swift")).toEqual(
    [],
  );
  expect(
    found("ChatNow(mood: mood, step: step)", "Sources/HimawariChat/Mac/ChatToolbar.swift"),
  ).toEqual([]);
});

it("rejects the iPhone composer and the page that rises from below, as the first Mac chat had them", () => {
  const sizes = phoneSizes(generatedSizes);
  const composer = `#if os(macOS)
struct ChatInputBarMac: View {
    var body: some View {
        field.frame(minHeight: DesignTokens.Size.composerHeight)
    }
}
#endif`;
  const why = `.sheet(item: $shownWhy) { shown in
    WhySheet(explanation: shown.text)
        .presentationDetents([.medium, .large])
}`;
  const found = (source, file) =>
    findPhoneOnTheMac(source, file, sizes).map((v) => [v.code, v.line]);
  expect(found(composer, "Sources/HimawariChat/ChatInputBarMac.swift")).toEqual([
    ["phone-size-on-mac", 4],
  ]);
  expect(found(why, "Sources/HimawariChat/ChatView.swift")).toEqual([["phone-sheet-on-mac", 3]]);
  expect(found(why, "Sources/HimawariManage/Mac/MacFilesPage.swift")).toEqual([
    ["phone-sheet-on-mac", 1],
    ["phone-sheet-on-mac", 3],
  ]);
  expect(
    found(
      "field.padding(DesignTokens.Size.composerHeight)",
      "Sources/HimawariMacUI/InputBarView.swift",
    ),
  ).toEqual([["phone-size-on-mac", 1]]);
});

it("leaves alone what only the iPhone draws and what has a Mac size", () => {
  const sizes = phoneSizes(generatedSizes);
  for (const [source, file] of [
    [
      "#if os(iOS)\n.presentationDetents([.large])\n.frame(minHeight: DesignTokens.Size.composerHeight)\n#endif",
      "Sources/HimawariChat/ChatView.swift",
    ],
    [
      "#if os(macOS)\nreturn roomOnMac()\n#else\nreturn presentationDetents(heights)\n#endif",
      "Sources/HimawariDesign/SystemSheet.swift",
    ],
    [
      "#if os(macOS)\nMacBar()\n#elseif os(iOS)\npage.fullScreenCover(item: $shown) { Page($0) }\n#endif",
      "Sources/HimawariChat/ChatView.swift",
    ],
    [
      "row.frame(minHeight: DesignTokens.Size.minTapTarget)\nbar.frame(height: DesignTokens.Mac.inputRowHeight)",
      "Sources/HimawariMacUI/InputBarView.swift",
    ],
    [
      ".sheet(item: $changing) { file in Page(file).sheetHeights([.large]) }",
      "Sources/HimawariChat/ChatView.swift",
    ],
  ])
    expect(findPhoneOnTheMac(source, file, sizes)).toEqual([]);
  expect(
    findPhoneOnTheMac(
      "#if DEBUG\nlet a = 1\n#else\npage.presentationDetents([.large])\n#endif",
      "Sources/HimawariChat/ChatView.swift",
      sizes,
    ),
  ).toHaveLength(1);
});

it("catches the listening page's capsule built in a static func with a fixed font size", () => {
  const file = "Sources/HimawariListenUI/ListenLiveViews.swift";
  expect(findViolations(shippedListenCapsule, file).map((v) => v.code)).toContain("fixed-font");
  expect(findStructureViolations(shippedListenCapsule, file).map((v) => [v.code, v.line])).toEqual([
    ["no-hand-drawn-button", 7],
  ]);
  const fixed = `    func listenPrimaryButton() -> some View {
        buttonStyle(.borderedProminent)
            .controlSize(.large)
            .tint(Color.hmText)
    }`;
  expect(findViolations(fixed, file)).toEqual([]);
  expect(findStructureViolations(fixed, file)).toEqual([]);
});

it("catches a sheet close drawn as a circle and accepts the system close button", () => {
  expect(
    findStructureViolations(shippedStepsClose, "Sources/HimawariChat/ProcessRowView.swift").map(
      (v) => [v.code, v.line],
    ),
  ).toEqual([["no-hand-drawn-button", 1]]);
  expect(
    findStructureViolations(
      "SystemCloseButton(action: close)",
      "Sources/HimawariChat/ProcessRowView.swift",
    ),
  ).toEqual([]);
  const statusDot = `Circle()
                .fill(Color.hmMuted)
                .frame(width: DesignTokens.Size.statusDot, height: DesignTokens.Size.statusDot)`;
  expect(
    findStructureViolations(statusDot, "Sources/HimawariChat/BackgroundWorkView.swift"),
  ).toEqual([]);
});

it("catches the gold wave and the fixed title font the listening page shipped", () => {
  expect(
    findViolations(
      "    public static let waveColor = Color(.sRGB, red: 242 / 255, green: 193 / 255, blue: 78 / 255, opacity: 1)",
      "Sources/HimawariListenUI/ListenLiveViews.swift",
    ).map((v) => v.code),
  ).toContain("color-literal");
  expect(
    findViolations(
      "                .font(.system(size: 18, weight: .bold))",
      "Sources/HimawariListenUI/ListenSheets.swift",
    ).map((v) => v.code),
  ).toContain("fixed-font");
  expect(
    findViolations(".font(.rounded(96, weight: .bold))", "X.swift").map((v) => v.code),
  ).toContain("fixed-font");
});

it("keeps fixed fonts, color literals and drawn buttons out of the baseline unless the file is a demo or developer tool", () => {
  const page = {
    file: "Sources/HimawariListenUI/ListenSheets.swift",
    code: "fixed-font",
    count: 5,
    why: "以后再改",
  };
  const problems = Array.from({ length: 5 }, (_, line) => ({
    file: page.file,
    line,
    code: "fixed-font",
    text: "",
  }));
  expect(applyBaseline(problems, [page]).map((p) => p.code)).toEqual(["baseline-not-allowed"]);
  expect(applyBaseline(problems, [{ ...page, only: "demo" }])).toEqual([]);
  const drill = {
    file: "Sources/HimawariManage/MemoryRootView.swift",
    code: "drill-in-button",
    count: 1,
    why: "等 PR 合入",
  };
  expect(
    applyBaseline([{ file: drill.file, line: 1, code: "drill-in-button", text: "" }], [drill]),
  ).toEqual([]);
  expect(
    applyBaseline(
      [1, 2].map((line) => ({
        file: drill.file,
        line,
        code: "drill-in-button",
        text: "",
      })),
      [drill],
    ).map((p) => p.code),
  ).toEqual(["drill-in-button", "drill-in-button"]);
});

const beforeSkeleton = new URL("./fixtures/page-skeleton-before-0385/", import.meta.url);

it("rejects the files page and the location page as they were before every page shared one skeleton", async () => {
  for (const [name, folder] of [
    ["FilesPage.swift", "Sources/HimawariManage/HerWork"],
    ["SenseDetailView.swift", "Sources/HimawariSenses"],
  ]) {
    const source = await readFile(new URL(name, beforeSkeleton), "utf8");
    const codes = findPageSkeletonViolations(source, `${folder}/${name}`).map((v) => v.code);
    expect(codes.length).toBeGreaterThan(0);
    expect(new Set(codes)).toEqual(new Set(["page-skeleton"]));
  }
});

it("rejects a page that brings its own list, scrolling container, card or row height", () => {
  for (const line of [
    "List {",
    "List(steps) { step in",
    "Form {",
    "ScrollView {",
    "ScrollView(.vertical) {",
    ".listStyle(.plain)",
    ".himawariCard()",
    "GroupedSection(Text(title)) {",
    ".hmRaised(RoundedRectangle(cornerRadius: radius), fill: Color.hmSurface, shadow: lift)",
    ".frame(minHeight: DesignTokens.Size.rowMinHeight)",
    ".environment(\\.defaultMinListRowHeight, height)",
    ".himawariScreenBackground()",
  ]) {
    expect(
      findPageSkeletonViolations(line, "Sources/HimawariManage/X.swift").map((v) => v.code),
    ).toEqual(["page-skeleton"]);
  }
});

it("accepts a page on the shared skeleton, sideways scrolling, and chat files that are not pages", () => {
  const page = "GroupedPage(M.filesTitle) {\n    Section {\n        Text(name)\n    }\n}";
  expect(findPageSkeletonViolations(page, "Sources/HimawariManage/X.swift")).toEqual([]);
  expect(
    findPageSkeletonViolations("ScrollView(.horizontal) {", "Sources/HimawariManage/X.swift"),
  ).toEqual([]);
  expect(findPageSkeletonViolations("ScrollView {", "Sources/HimawariChat/ChatView.swift")).toEqual(
    [],
  );
  expect(
    findPageSkeletonViolations("ScrollView {", "Sources/HimawariChat/StepPage.swift").length,
  ).toBe(1);
});

it("rejects a text color that is hard to read on the system grouped page colors", () => {
  const problems = findContrastProblems(
    {
      color: { light: { bg: "#ffffff", surface: "#ffffff", muted: "#757575" } },
    },
    { ...TEXT_CONTRAST, foregrounds: ["muted"], pairs: [] },
  );
  expect(problems.map(({ fg, bg }) => [fg, bg])).toEqual([["muted", "systemGroupedBackground"]]);
});

it("catches the page red on glass and words faded below 2:1 (nightly audit of 2027-01-01)", () => {
  const file = "Sources/HimawariChat/PhoneCallScreen.swift";
  const hangUp = (red, style) => `    private var buttons: some View {
        HStack {
            Button(role: .destructive) {
                Task { await model.hangUp() }
            } label: {
                face(.phoneOff, L.text("phone.live.hangUp")).foregroundStyle(Color.${red})
            }
            .disabled(model.hangingUp)
        }
        .buttonStyle(.${style})
    }`;
  expect(findRedOnGlass(hangUp("hmDanger", "glass"), file).map((v) => [v.code, v.line])).toEqual([
    ["danger-on-glass", 6],
  ]);
  expect(findRedOnGlass(hangUp("hmDangerOnGlass", "glass"), file)).toEqual([]);
  expect(findRedOnGlass(hangUp("hmDanger", "bordered"), file).map((v) => [v.code, v.line])).toEqual(
    [["danger-on-glass", 6]],
  );
  expect(findRedOnGlass(hangUp("hmDangerOnGlass", "bordered"), file)).toEqual([]);
  expect(findRedOnGlass(hangUp("hmDanger", "plain"), file)).toEqual([]);
  const beside = `        VStack {
            Text(problem)
                .foregroundStyle(Color.hmDanger)
            Button(title, action: send)
                .buttonStyle(.glass)
        }
    }`;
  expect(findRedOnGlass(beside, file)).toEqual([]);

  const faded = `                Text(words)
                    .foregroundStyle(Color.hmDanger)
                    .opacity(count == 0 ? DesignTokens.Options.staleOpacity : 1)`;
  expect(findFadedWords(faded, file).map((v) => [v.code, v.line])).toEqual([["faded-words", 3]]);
  const picture = `                Image(uiImage: photo)
                    .resizable()
                    .opacity(full ? DesignTokens.Options.staleOpacity : 1)`;
  expect(findFadedWords(picture, file)).toEqual([]);
});

it("rejects a red that is hard to read on dark glass", () => {
  const onGlass = (dangerOnGlass) =>
    findContrastProblems(
      { color: { dark: { bg: "#000000", surface: "#1c1c1e", dangerOnGlass } } },
      { ...TEXT_CONTRAST, foregrounds: [], pairs: [] },
    ).map(({ fg, bg }) => [fg, bg]);
  expect(onGlass("#ff6961")).toEqual([
    ["dangerOnGlass", "glass(#3b3b3b)"],
    ["dangerOnGlass", "glass(#424144)"],
    ["dangerOnGlass", "glass(#474747)"],
  ]);
  expect(onGlass("#ffa8a3")).toEqual([]);
});

it("rejects the page red on the grey fill of a bordered button (run 53206521243)", () => {
  const onGrey = (dangerOnGlass) =>
    findContrastProblems(
      { color: { light: { bg: "#ffffff", surface: "#ffffff", dangerOnGlass } } },
      { ...TEXT_CONTRAST, foregrounds: [], pairs: [] },
    ).map(({ fg, bg }) => [fg, bg]);
  expect(onGrey("#d70015")).toEqual([["dangerOnGlass", "glass(#e7e6e9)"]]);
  expect(onGrey("#c40013")).toEqual([]);
});

it("catches a file tile squeezed into a smaller frame, which spilled over the edge of the card", () => {
  const file = "Sources/HimawariChat/FileChangeNote.swift";
  const shipped = `            HStack(spacing: 10) {
                FileTypeTile(name: file.name, mimeType: file.mediaType)
                    .frame(width: DesignTokens.Size.minTapTarget * 0.6, height: DesignTokens.Size.minTapTarget * 0.6)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {`;
  expect(findSqueezedTiles(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["squeezed-tile", 2],
  ]);
  const natural = `            HStack(spacing: 10) {
                FileTypeTile(name: file.name, mimeType: file.mediaType)
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.name)
                }
                .frame(width: 80)`;
  expect(findSqueezedTiles(natural, file)).toEqual([]);
});

it("rejects a segmented switch loose in the page, whose first tap iOS 27 loses (I-270101-w9zf)", () => {
  const picker = (pad) =>
    [
      'Picker(L.text("delete.title"), selection: $model.segment) {',
      "    ForEach(PerceptionDeletionSegment.allCases, id: \\.self) { segment in",
      "        Text(segment.rawValue).tag(segment)",
      "    }",
      "}",
      ".pickerStyle(.segmented)",
    ].map((line) => pad + line);
  const shipped = ['GroupedPage(L.text("delete.title")) {', ...picker("    "), "    content", "}"];
  const fixed = [
    'GroupedPage(L.text("delete.title")) {',
    "    Section {",
    ...picker("        "),
    "    }",
    "    content",
    "}",
  ];
  const codes = (lines) => findLooseSegments(lines.join("\n"), "X.swift").map((v) => v.code);
  expect(codes(shipped)).toEqual(["segments-outside-section"]);
  expect(
    codes(["GroupedPage(title) {", "    SegmentPicker(selection: $part, options: parts)", "}"]),
  ).toEqual(["segments-outside-section"]);
  expect(codes(fixed)).toEqual([]);
  expect(codes(["VStack(spacing: 0) {", ...picker("    "), "}"])).toEqual([]);
});
