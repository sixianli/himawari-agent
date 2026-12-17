import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../clients/apple/App");
const project = readFileSync(path.join(app, "Himawari.xcodeproj/project.pbxproj"), "utf8");
const catalog = path.join(app, "Brand.xcassets");

const apps = [
  { target: "Himawari", plist: "iOS/Info.plist", icon: "AppIcon" },
  { target: "HimawariMac", plist: "macOS/Info.plist", icon: "AppIcon" },
];

function block(id) {
  const start = project.indexOf(`\n\t\t${id} `);
  expect(start, id).toBeGreaterThan(-1);
  return project.slice(start, project.indexOf("\n\t\t};", start));
}

function resourcesOf(target) {
  const native = [
    ...project.matchAll(/\t\t(\w+) \/\* (\w+) \*\/ = \{\n\t\t\tisa = PBXNativeTarget;/gu),
  ].find((match) => match[2] === target);
  expect(native, target).toBeDefined();
  const phase = block(native[1]).match(/(\w+) \/\* Resources \*\//u);
  expect(phase, `${target} has a resources phase`).not.toBeNull();
  return block(phase[1]);
}

function pngInfo(file) {
  const bytes = readFileSync(file);
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    colorType: bytes[25],
  };
}

it("[UI-2] gives the iPhone and Mac apps a home-screen icon from Brand.xcassets", () => {
  for (const { target, plist, icon } of apps) {
    const configs = [...project.matchAll(/buildSettings = \{\n(.*?)\n\t\t\t\};/gsu)]
      .map((match) => match[1])
      .filter((settings) => settings.includes(`INFOPLIST_FILE = ${plist};`));
    expect(configs, target).toHaveLength(2);
    for (const settings of configs)
      expect(settings).toContain(`ASSETCATALOG_COMPILER_APPICON_NAME = ${icon};`);
    expect(resourcesOf(target)).toContain("Brand.xcassets in Resources");
    expect(existsSync(path.join(catalog, `${icon}.appiconset/Contents.json`))).toBe(true);
  }
});

it("[UI-2] ships every icon image the catalog names, at its stated pixel size, opaque for iPhone", () => {
  for (const set of ["AppIcon"]) {
    const dir = path.join(catalog, `${set}.appiconset`);
    const { images } = JSON.parse(readFileSync(path.join(dir, "Contents.json"), "utf8"));
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
      const file = path.join(dir, image.filename);
      expect(existsSync(file), image.filename).toBe(true);
      const side =
        Number(image.size.split("x")[0]) * Number((image.scale ?? "1x").replace("x", ""));
      const { width, height, colorType } = pngInfo(file);
      expect([width, height], image.filename).toEqual([side, side]);
      if (image.idiom !== "mac") expect(colorType, `${image.filename} has no alpha`).toBe(2);
    }
  }
  const appearances = JSON.parse(
    readFileSync(path.join(catalog, "AppIcon.appiconset/Contents.json"), "utf8"),
  )
    .images.filter((image) => image.platform === "ios")
    .map((image) => image.appearances?.[0]?.value ?? "any");
  expect(appearances).toEqual(["any", "dark", "tinted"]);
});

it("[UI-2] draws the home-screen icon from 105 seeds in one gold, with a generator that does not depend on the web app", async () => {
  const generator = path.join(path.dirname(app), "scripts/make-app-icons.mjs");
  expect(readFileSync(generator, "utf8")).not.toMatch(/apps\/control-center/u);
  const { APP_ICON_SEEDS, NEWEST_SEED, SEED_GOLD, appIconSeeds, appIconSvg } = await import(
    generator
  );
  const seeds = appIconSeeds();
  expect(APP_ICON_SEEDS).toBe(105);
  expect(seeds).toHaveLength(105);
  const colors = new Set(seeds.map(({ color }) => color.join(",")));
  expect(colors).toEqual(new Set([SEED_GOLD.join(","), NEWEST_SEED.join(",")]));
  expect(seeds.filter(({ color }) => color === NEWEST_SEED).length).toBeLessThan(10);
  expect(appIconSvg().match(/<circle /gu)).toHaveLength(105);
});

it("[UI-2] paints the icon flat: solid #1e1d1d board and plain gold seeds, with no gradient, light line or shadow", async () => {
  const generator = path.join(path.dirname(app), "scripts/make-app-icons.mjs");
  const { BOARD, SEED_GOLD, appIconSvg, launchMarkSvg } = await import(generator);
  expect(BOARD).toEqual([30, 29, 29]);
  for (const svg of [appIconSvg(), appIconSvg({ mac: true }), appIconSvg({ gray: true })]) {
    const seeds = [...svg.matchAll(/<circle [^>]*fill="([^"]+)"/gu)].map((match) => match[1]);
    expect(seeds).toHaveLength(105);
    for (const fill of seeds) expect(fill).toMatch(/^rgb\(\d+,\d+,\d+\)$/u);
    expect(svg).not.toMatch(/Gradient|url\(#(?!c\)|s\))/u);
  }
  const iphone = appIconSvg();
  expect(iphone).toContain('fill="rgb(30,29,29)"');
  expect(iphone).toContain(`fill="rgb(${SEED_GOLD.join(",")})"`);
  expect(iphone).not.toMatch(/feDropShadow|<filter/u);
  for (const dark of [false, true])
    expect(launchMarkSvg({ dark })).not.toMatch(/Gradient|bead/u);
});

it("[UI-2] opens on the glass mark the chat puck lands from, sized from the design tokens, in light and dark", async () => {
  const plist = readFileSync(path.join(app, "iOS/Info.plist"), "utf8");
  const launch = plist.slice(plist.indexOf("<key>UILaunchScreen</key>"));
  expect(launch).toMatch(/<key>UIColorName<\/key>\s*<string>LaunchBackground<\/string>/u);
  expect(launch).toMatch(/<key>UIImageName<\/key>\s*<string>LaunchMark<\/string>/u);
  const generator = path.join(path.dirname(app), "scripts/make-app-icons.mjs");
  const { launchSize } = await import(generator);
  const tokens = JSON.parse(
    readFileSync(
      path.join(app, "../../../docs/assets/apple-clients/2026-11-25-v4/tokens.json"),
      "utf8",
    ),
  );
  expect(launchSize()).toBeGreaterThan(tokens.chat.launch.size);
  const dir = path.join(catalog, "LaunchMark.imageset");
  const { images } = JSON.parse(readFileSync(path.join(dir, "Contents.json"), "utf8"));
  expect(images.map((image) => image.appearances?.[0]?.value ?? "any")).toEqual([
    "any",
    "any",
    "dark",
    "dark",
  ]);
  for (const image of images) {
    const { width, height } = pngInfo(path.join(dir, image.filename));
    const side = launchSize() * Number(image.scale.replace("x", ""));
    expect([width, height], image.filename).toEqual([side, side]);
  }
  const colors = JSON.parse(
    readFileSync(path.join(catalog, "LaunchBackground.colorset/Contents.json"), "utf8"),
  ).colors;
  const hex = (entry) =>
    `#${["red", "green", "blue"]
      .map((key) =>
        Math.round(Number(entry.color.components[key]) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  expect(colors.map(hex)).toEqual([tokens.color.light.bg, tokens.color.dark.bg]);
});
