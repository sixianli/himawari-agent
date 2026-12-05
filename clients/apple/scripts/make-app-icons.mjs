import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_ICON_SEEDS = 105;
export const SEED_GOLD = [245, 178, 48];
export const NEWEST_SEED = [255, 236, 170];

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const CENTER = 24;
const DISC_RADIUS = 19.7;
const BASE_SEEDS = 55;
const NEWEST_SHARE = 0.06;
const SMALLEST_SEED = 0.8;
const SEED_GROWTH = 1.33;
const IPHONE_SCALE = 0.8;
const MAC_SCALE = 0.64;
const WATCH_SCALE = 0.88;
const MAC_SIZES = [16, 32, 128, 256, 512];

const appleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tokens = JSON.parse(
  readFileSync(
    path.join(appleRoot, "../../docs/assets/apple-clients/2026-11-25-v4/tokens.json"),
    "utf8",
  ),
);
const IN_APP_SEEDS = {
  light: { seed: [210, 124, 18], newest: [154, 98, 0] },
  dark: { seed: SEED_GOLD, newest: NEWEST_SEED },
};
const FRAME_SHARE = 0.94;
const LAUNCH_MARGIN = 24;
const catalog = path.join(appleRoot, "App/Brand.xcassets");
const round = (value) => Math.round(value * 100) / 100;

export function appIconSeeds(count = APP_ICON_SEEDS) {
  const spacing = DISC_RADIUS / Math.sqrt(count);
  const seedScale = Math.sqrt(BASE_SEEDS / count);
  const growth = count + 8;
  return Array.from({ length: count }, (_, index) => {
    const age = index + 1;
    const order = growth - age;
    const share = age / count;
    const distance = spacing * Math.sqrt(age);
    const angle = order * GOLDEN_ANGLE;
    return {
      cx: round(CENTER + distance * Math.cos(angle)),
      cy: round(CENTER + distance * Math.sin(angle)),
      r: round((SMALLEST_SEED + SEED_GROWTH * Math.sqrt(share)) * seedScale),
      color: share < NEWEST_SHARE ? NEWEST_SEED : SEED_GOLD,
    };
  });
}

const grayOf = ([r, g, b]) => {
  const level = Math.round(Math.min(255, (0.2126 * r + 0.7152 * g + 0.0722 * b) * 1.25));
  return [level, level, level];
};

export const BOARD_STOPS = [
  [0, [58, 50, 42]],
  [0.5, [28, 24, 20]],
  [1, [12, 10, 8]],
];
const BEAD_LIGHT = [255, 246, 214];

const mix = (from, to, share) =>
  from.map((value, index) => Math.round(value + (to[index] - value) * share));
const rgb = (color) => `rgb(${color.join(",")})`;

function beadGradient(id, color) {
  const stops = [
    [0, mix(color, BEAD_LIGHT, 0.85)],
    [0.18, mix(color, BEAD_LIGHT, 0.35)],
    [0.45, color],
    [0.8, mix(color, [0, 0, 0], 0.2)],
    [1, mix(color, [0, 0, 0], 0.42)],
  ];
  return `<radialGradient id="${id}" cx="0.5" cy="0.5" r="0.5" fx="0.34" fy="0.28">${stops
    .map(([offset, stop]) => `<stop offset="${offset}" stop-color="${rgb(stop)}"/>`)
    .join("")}</radialGradient>`;
}

function paint({ gray, recolor = (color) => color }) {
  const tone = (color) => (gray ? grayOf(color) : recolor(color));
  const beads = new Map();
  const seeds = appIconSeeds().map((seed) => {
    const key = seed.color.join(",");
    if (!beads.has(key)) beads.set(key, { id: `bead-${beads.size}`, color: tone(seed.color) });
    return { ...seed, bead: beads.get(key).id };
  });
  const board = `<linearGradient id="board" x1="0.37" y1="0" x2="0.63" y2="1">${BOARD_STOPS.map(
    ([offset, color]) => `<stop offset="${offset}" stop-color="${rgb(tone(color))}"/>`,
  ).join("")}</linearGradient>`;
  const rim = `<linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.38"/><stop offset="0.008" stop-color="#fff" stop-opacity="0.1"/><stop offset="0.025" stop-color="#fff" stop-opacity="0"/></linearGradient>`;
  const shadow = `<filter id="bead-shadow" x="-10%" y="-10%" width="120%" height="120%"><feDropShadow dx="0" dy="0.12" stdDeviation="0.07" flood-color="#000" flood-opacity="0.7"/></filter>`;
  const defs = `${board}${rim}${shadow}${[...beads.values()].map(({ id, color }) => beadGradient(id, color)).join("")}`;
  const circles = seeds
    .map(({ cx, cy, r, bead }) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${bead})"/>`)
    .join("");
  return { defs, circles };
}

function disc(circles, scale) {
  return `<g filter="url(#bead-shadow)" transform="translate(24 24) scale(${scale}) translate(-24 -24)">${circles}</g>`;
}

export function appIconSvg({ scale = IPHONE_SCALE, gray = false, mac = false } = {}) {
  const { defs, circles } = paint({ gray });
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="1024" height="1024">`;
  if (!mac)
    return `${open}<defs>${defs}</defs><rect width="48" height="48" fill="url(#board)"/><rect width="48" height="48" fill="url(#rim)"/>${disc(circles, scale)}</svg>`;
  const inset = 48 * (100 / 1024);
  const side = 48 * (824 / 1024);
  const radius = 48 * (185.4 / 1024);
  const square = `x="${inset}" y="${inset}" width="${side}" height="${side}" rx="${radius}"`;
  return `${open}<defs>${defs}<filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="0.45" stdDeviation="0.55" flood-color="#000" flood-opacity="0.3"/></filter><clipPath id="c"><rect ${square}/></clipPath></defs><rect ${square} fill="url(#board)" filter="url(#s)"/><g clip-path="url(#c)"><rect ${square} fill="url(#rim)"/>${disc(circles, scale)}</g></svg>`;
}

const parseRgba = (value) => {
  const [r, g, b, a = 1] = value.match(/[\d.]+/gu).map(Number);
  return { color: [r, g, b], alpha: a };
};
const hexRgb = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

export function launchSize() {
  return tokens.chat.launch.size + 2 * LAUNCH_MARGIN;
}

export function launchMarkSvg({ dark = false } = {}) {
  const theme = dark ? "dark" : "light";
  const palette = tokens.color[theme];
  const glass = parseRgba(palette.glass);
  const fill = mix(hexRgb(palette.bg), glass.color, glass.alpha);
  const line = parseRgba(palette.glassLine);
  const [dx, dy, blur] = tokens.shadow[theme].puck.split(" ").map(Number);
  const shade = parseRgba(
    tokens.shadow[theme].puck.slice(tokens.shadow[theme].puck.indexOf("rgba")),
  );
  const side = launchSize();
  const radius = tokens.chat.launch.size / 2;
  const markSide = (tokens.chat.launch.size * tokens.chat.puck.mark) / tokens.chat.puck.size;
  const seedReach = 19.7 + 2.13 * Math.sqrt(55 / APP_ICON_SEEDS);
  const scale = (markSide * FRAME_SHARE) / (2 * seedReach);
  const { seed, newest } = IN_APP_SEEDS[theme];
  const { defs, circles } = paint({
    gray: false,
    recolor: (color) => (color === NEWEST_SEED ? newest : seed),
  });
  const center = side / 2;
  const lineWidth = tokens.chat.puck.line;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" width="${side}" height="${side}"><defs>${defs}<filter id="puck" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="${dx}" dy="${dy}" stdDeviation="${blur / 2}" flood-color="rgb(${shade.color.join(",")})" flood-opacity="${shade.alpha}"/></filter></defs><circle cx="${center}" cy="${center}" r="${radius}" fill="${rgb(fill)}" filter="url(#puck)"/><circle cx="${center}" cy="${center}" r="${radius - lineWidth / 2}" fill="none" stroke="rgb(${line.color.join(",")})" stroke-opacity="${line.alpha}" stroke-width="${lineWidth}"/><g filter="url(#bead-shadow)" transform="translate(${center} ${center}) scale(${scale}) translate(-24 -24)">${circles}</g></svg>`;
}

export function appIconCatalog() {
  const ios = [
    {
      filename: "ios-light.png",
      idiom: "universal",
      platform: "ios",
      size: "1024x1024",
    },
    {
      appearances: [{ appearance: "luminosity", value: "dark" }],
      filename: "ios-dark.png",
      idiom: "universal",
      platform: "ios",
      size: "1024x1024",
    },
    {
      appearances: [{ appearance: "luminosity", value: "tinted" }],
      filename: "ios-tinted.png",
      idiom: "universal",
      platform: "ios",
      size: "1024x1024",
    },
  ];
  const mac = MAC_SIZES.flatMap((size) =>
    [1, 2].map((factor) => ({
      filename: `mac-${size * factor}.png`,
      idiom: "mac",
      scale: `${factor}x`,
      size: `${size}x${size}`,
    })),
  );
  return {
    "Contents.json": { info: { author: "xcode", version: 1 } },
    "AppIcon.appiconset/Contents.json": {
      images: [...ios, ...mac],
      info: { author: "xcode", version: 1 },
    },
    "LaunchBackground.colorset/Contents.json": {
      colors: ["light", "dark"].map((theme) => {
        const [red, green, blue] = hexRgb(tokens.color[theme].bg).map((value) =>
          (value / 255).toFixed(3),
        );
        return {
          ...(theme === "dark"
            ? { appearances: [{ appearance: "luminosity", value: "dark" }] }
            : {}),
          color: { "color-space": "srgb", components: { alpha: "1.000", blue, green, red } },
          idiom: "universal",
        };
      }),
      info: { author: "xcode", version: 1 },
    },
    "LaunchMark.imageset/Contents.json": {
      images: ["light", "dark"].flatMap((theme) =>
        [2, 3].map((factor) => ({
          ...(theme === "dark"
            ? { appearances: [{ appearance: "luminosity", value: "dark" }] }
            : {}),
          filename: `launch-${theme}@${factor}x.png`,
          idiom: "universal",
          scale: `${factor}x`,
        })),
      ),
      info: { author: "xcode", version: 1 },
    },
    "WatchAppIcon.appiconset/Contents.json": {
      images: [
        {
          filename: "watch.png",
          idiom: "universal",
          platform: "watchos",
          size: "1024x1024",
        },
      ],
      info: { author: "xcode", version: 1 },
    },
  };
}

async function shoot(page, svg, size, file, transparent = false, from = 1024) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<body style="margin:0;background:transparent">${svg.replace(`width="${from}" height="${from}"`, `width="${size}" height="${size}"`)}</body>`,
  );
  await page.screenshot({ path: file, omitBackground: transparent });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { chromium } = await import("playwright");
  for (const [file, json] of Object.entries(appIconCatalog())) {
    mkdirSync(path.dirname(path.join(catalog, file)), { recursive: true });
    writeFileSync(path.join(catalog, file), `${JSON.stringify(json, null, 2)}\n`);
  }
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  );
  try {
    const page = await browser.newPage();
    const icons = path.join(catalog, "AppIcon.appiconset");
    await shoot(page, appIconSvg(), 1024, path.join(icons, "ios-light.png"));
    await shoot(page, appIconSvg(), 1024, path.join(icons, "ios-dark.png"));
    await shoot(page, appIconSvg({ gray: true }), 1024, path.join(icons, "ios-tinted.png"));
    const macIcon = appIconSvg({ scale: MAC_SCALE, mac: true });
    for (const size of MAC_SIZES)
      for (const factor of [1, 2])
        await shoot(
          page,
          macIcon,
          size * factor,
          path.join(icons, `mac-${size * factor}.png`),
          true,
        );
    await shoot(
      page,
      appIconSvg({ scale: WATCH_SCALE }),
      1024,
      path.join(catalog, "WatchAppIcon.appiconset/watch.png"),
    );
    for (const dark of [false, true])
      for (const factor of [2, 3])
        await shoot(
          page,
          launchMarkSvg({ dark }),
          launchSize() * factor,
          path.join(
            catalog,
            `LaunchMark.imageset/launch-${dark ? "dark" : "light"}@${factor}x.png`,
          ),
          true,
          launchSize(),
        );
  } finally {
    await browser.close();
  }
}
