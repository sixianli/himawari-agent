import { readFileSync, writeFileSync } from "node:fs";

export function parseColor(value) {
  const hex = /^#([0-9a-f]{6})$/iu.exec(value);
  if (hex) {
    const n = Number.parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/u.exec(value);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
  throw new Error(`DESIGN_TOKEN_COLOR_INVALID ${value}`);
}

function parseShadow(value) {
  const match = /^(-?[\d.]+) (-?[\d.]+) ([\d.]+) (rgba\([^)]+\))$/u.exec(value);
  if (!match) throw new Error(`DESIGN_TOKEN_SHADOW_INVALID ${value}`);
  return {
    x: Number(match[1]),
    y: Number(match[2]),
    blur: Number(match[3]),
    color: parseColor(match[4]),
  };
}

const number = (value) => {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`DESIGN_TOKEN_NUMBER_INVALID ${value}`);
  return Number.isInteger(value) ? `${value}` : `${value}`;
};

const identifier = (name) => {
  if (!/^[a-z][A-Za-z0-9]*$/u.test(name)) throw new Error(`DESIGN_TOKEN_NAME_INVALID ${name}`);
  return name;
};

const rgba = ([r, g, b, a]) =>
  `RGBA(red: ${number(r)} / 255, green: ${number(g)} / 255, blue: ${number(b)} / 255, alpha: ${number(a)})`;

const plain = (value) => value && typeof value === "object" && !Array.isArray(value);

const overlay = (base, change, at) =>
  Object.fromEntries(
    Object.entries({ ...base, ...change }).map(([name]) => {
      if (!(name in change)) return [name, base[name]];
      if (!(name in base)) throw new Error(`DESIGN_TOKEN_MAC_UNKNOWN ${at}${name}`);
      return [
        name,
        plain(base[name]) ? overlay(base[name], change[name], `${at}${name}.`) : change[name],
      ];
    }),
  );

const MAC_BODY_LIMIT = 13;

export function tokensOnMac(tokens) {
  const { onMac, ...phone } = tokens;
  if (!onMac) return phone;
  const { note: _note, ...mac } = onMac;
  for (const [name, value] of Object.entries(phone.type)) {
    if (!Array.isArray(value) || /^(mac|watch)[A-Z]/u.test(name)) continue;
    if (value[0] > MAC_BODY_LIMIT && !onMac.type?.[name])
      throw new Error(
        `DESIGN_TOKEN_MAC_TYPE_MISSING ${name} is ${value[0]} pt on iPhone; give it a macOS size in onMac.type`,
      );
  }
  return overlay(phone, mac, "");
}

export function generate(tokens) {
  const { onMac, ...shared } = tokens;
  const phone = render(shared);
  if (!onMac) return phone.join("\n");
  const mac = render(tokensOnMac(tokens));
  if (mac.length !== phone.length) throw new Error("DESIGN_TOKEN_MAC_SHAPE_DIFFERS");
  const lines = [];
  for (let at = 0; at < phone.length; ) {
    if (phone[at] === mac[at]) {
      lines.push(phone[at]);
      at += 1;
      continue;
    }
    let end = at;
    while (end < phone.length && phone[end] !== mac[end]) end += 1;
    lines.push(
      "        #if os(macOS)",
      ...mac.slice(at, end),
      "        #else",
      ...phone.slice(at, end),
      "        #endif",
    );
    at = end;
  }
  return lines.join("\n");
}

function render(tokens) {
  const lines = ["import CoreGraphics", "", "public enum DesignTokens {"];
  const light = tokens.color.light;
  const dark = tokens.color.dark;
  const lightNames = Object.keys(light).sort();
  const darkNames = Object.keys(dark).sort();
  if (lightNames.join() !== darkNames.join()) throw new Error("DESIGN_TOKEN_THEMES_DIFFER color");
  lines.push("    public enum Colors {");
  for (const name of lightNames) {
    lines.push(
      `        public static let ${identifier(name)} = PaletteToken(light: ${rgba(parseColor(light[name]))}, dark: ${rgba(parseColor(dark[name]))})`,
    );
  }
  for (const name of Object.keys(tokens.colorUse ?? {}).sort()) {
    const target = tokens.colorUse[name];
    if (!lightNames.includes(target)) throw new Error(`DESIGN_TOKEN_COLOR_USE_UNKNOWN ${name}`);
    if (lightNames.includes(name)) throw new Error(`DESIGN_TOKEN_COLOR_USE_SHADOWS ${name}`);
    lines.push(`        public static let ${identifier(name)} = ${identifier(target)}`);
  }
  lines.push("    }", "");
  const shadowNames = Object.keys(tokens.shadow.light).sort();
  if (shadowNames.join() !== Object.keys(tokens.shadow.dark).sort().join())
    throw new Error("DESIGN_TOKEN_THEMES_DIFFER shadow");
  lines.push("    public enum Shadows {");
  for (const name of shadowNames) {
    const l = parseShadow(tokens.shadow.light[name]);
    const d = parseShadow(tokens.shadow.dark[name]);
    lines.push(
      `        public static let ${identifier(name)} = ShadowToken(x: ${number(l.x)}, y: ${number(l.y)}, blur: ${number(l.blur)}, color: PaletteToken(light: ${rgba(l.color)}, dark: ${rgba(d.color)}))`,
    );
    if (l.x !== d.x || l.y !== d.y || l.blur !== d.blur)
      throw new Error(`DESIGN_TOKEN_SHADOW_GEOMETRY_DIFFERS ${name}`);
  }
  lines.push("    }", "");
  const flatten = (object) =>
    Object.fromEntries(
      Object.entries(object ?? {}).flatMap(([name, value]) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.entries(value).map(([inner, v]) => [
              `${name}${inner[0].toUpperCase()}${inner.slice(1)}`,
              v,
            ])
          : [[name, value]],
      ),
    );
  const listSuffixes = (name, length) => {
    if (/(^p|P)adding$/u.test(name))
      return {
        2: ["Vertical", "Horizontal"],
        3: ["Top", "Horizontal", "Bottom"],
      }[length];
    if (/(Opacity|Scale)$/u.test(name)) return { 2: ["Min", "Max"] }[length];
    return { 2: ["Width", "Height"] }[length];
  };
  const scalars = (title, nested, type = "CGFloat") => {
    const object = flatten(nested);
    lines.push(`    public enum ${title} {`);
    for (const name of Object.keys(object).sort()) {
      const value = object[name];
      if (Array.isArray(value)) {
        const suffixes = listSuffixes(name, value.length);
        if (!suffixes) throw new Error(`DESIGN_TOKEN_LIST_INVALID ${name}`);
        suffixes.forEach((suffix, index) => {
          lines.push(
            `        public static let ${identifier(name)}${suffix}: ${type} = ${number(value[index])}`,
          );
        });
      } else if (typeof value === "number") {
        lines.push(`        public static let ${identifier(name)}: ${type} = ${number(value)}`);
      }
    }
    lines.push("    }", "");
  };
  scalars("Glass", tokens.glass);
  scalars("Radius", tokens.radius);
  scalars("Size", tokens.size);
  scalars("IconSize", tokens.icon);
  scalars("ProcessRow", tokens.processRow);
  scalars("Opacity", tokens.opacity, "Double");
  scalars("Home", tokens.home ?? {});
  scalars("Pairing", tokens.pairing ?? {});
  scalars("Scanner", tokens.scanner ?? {});
  scalars("Senses", tokens.senses ?? {});
  scalars("Handover", tokens.handover ?? {});
  scalars("Mac", tokens.mac ?? {});
  scalars("Watch", tokens.watch ?? {});
  scalars("Chat", tokens.chat ?? {});
  scalars("Her", tokens.her ?? {});
  scalars("Avatar", tokens.avatar ?? {});
  scalars("Options", tokens.options ?? {});
  scalars("Allowance", tokens.allowance ?? {});
  const presets = tokens.bubbleOwnerPresets ?? [];
  const presetIds = presets.map((preset) => identifier(preset.id));
  if (new Set(presetIds).size !== presetIds.length)
    throw new Error("DESIGN_TOKEN_BUBBLE_PRESET_DUPLICATE");
  lines.push("    public enum BubbleOwnerPresets {");
  lines.push("        public static let all: [BubbleOwnerPreset] = [");
  for (const preset of presets) {
    for (const key of ["zh", "ja", "en"])
      if (typeof preset[key] !== "string" || !preset[key])
        throw new Error(`DESIGN_TOKEN_BUBBLE_PRESET_TITLE ${preset.id} ${key}`);
    const token = (name) =>
      `PaletteToken(light: ${rgba(parseColor(preset.light[name]))}, dark: ${rgba(parseColor(preset.dark[name]))})`;
    lines.push(
      `            BubbleOwnerPreset(id: ${JSON.stringify(preset.id)}, titleZh: ${JSON.stringify(preset.zh)}, titleJa: ${JSON.stringify(preset.ja)}, titleEn: ${JSON.stringify(preset.en)}, bubble: ${token("bubble")}, onBubble: ${token("on")}),`,
    );
  }
  lines.push("        ]", "    }", "");
  lines.push("    public enum TypeScale {");
  for (const name of Object.keys(tokens.type).sort()) {
    const value = tokens.type[name];
    if (!Array.isArray(value)) continue;
    const [size, weight, ...rest] = value;
    let lineHeight = "nil";
    let face = ".system";
    let tracking = "0";
    for (const extra of rest) {
      if (typeof extra === "number")
        lineHeight = extra > 3 ? number(extra) : `${number(size)} * ${number(extra)}`;
      else if (extra === "number") face = ".rounded";
      else if (/^字间距 [\d.]+$/u.test(extra)) tracking = number(Number(extra.split(" ")[1]));
      else throw new Error(`DESIGN_TOKEN_TYPE_EXTRA_UNKNOWN ${name} ${extra}`);
    }
    lines.push(
      `        public static let ${identifier(name)} = TypeToken(size: ${number(size)}, weight: ${number(weight)}, lineHeight: ${lineHeight}, face: ${face}, tracking: ${tracking})`,
    );
  }
  lines.push("    }", "}", "");
  return lines;
}

const kebab = (name) => identifier(name).replace(/[A-Z0-9]+/gu, (part) => `-${part.toLowerCase()}`);

export function generateCss(tokens) {
  const block = (selector, entries) => [
    `${selector} {`,
    ...entries.map(([k, v]) => `  --${k}: ${v};`),
    "}",
  ];
  const colors = (theme) =>
    Object.keys(tokens.color[theme])
      .sort()
      .map((name) => {
        const [r, g, b, a] = parseColor(tokens.color[theme][name]);
        return [`color-${kebab(name)}`, `rgba(${r}, ${g}, ${b}, ${a})`];
      })
      .concat(
        Object.keys(tokens.shadow?.[theme] ?? {})
          .sort()
          .map((name) => {
            const { x, y, blur, color } = parseShadow(tokens.shadow[theme][name]);
            return [
              `shadow-${kebab(name)}`,
              `${number(x)}px ${number(y)}px ${number(blur)}px rgba(${color.join(", ")})`,
            ];
          }),
      );
  const scalars = (group, object) =>
    Object.keys(object ?? {})
      .sort()
      .flatMap((name) => {
        const value = object[name];
        if (typeof value === "number") return [[`${group}-${kebab(name)}`, `${number(value)}px`]];
        if (Array.isArray(value) && value.every((item) => typeof item === "number"))
          return [[`${group}-${kebab(name)}`, value.map((item) => `${number(item)}px`).join(" ")]];
        return [];
      });
  const type = Object.keys(tokens.type)
    .sort()
    .flatMap((name) => {
      const value = tokens.type[name];
      if (!Array.isArray(value)) return [];
      const [size, weight, ...rest] = value;
      const lineHeight = rest.find((extra) => typeof extra === "number");
      return [
        [`type-${kebab(name)}-size`, `${number(size)}px`],
        [`type-${kebab(name)}-weight`, number(weight)],
        [
          `type-${kebab(name)}-line-height`,
          lineHeight === undefined
            ? "normal"
            : lineHeight > 3
              ? `${number(lineHeight)}px`
              : number(lineHeight),
        ],
      ];
    });
  const fixed = [
    ...scalars("radius", tokens.radius),
    ...scalars("size", tokens.size),
    ...scalars("icon", tokens.icon),
    ...scalars("handover", tokens.handover),
    ...type,
  ];
  return [
    ...block(":root", [...colors("light"), ...fixed]),
    "@media (prefers-color-scheme: dark) {",
    ...block(":root", colors("dark")).map((line) => `  ${line}`),
    "}",
    "",
  ].join("\n");
}

export function generateAccentColor(tokens) {
  const entry = (theme) => {
    const [red, green, blue, alpha] = parseColor(tokens.color[theme].text);
    const unit = (value) => (value / 255).toFixed(3);
    return {
      color: {
        "color-space": "srgb",
        components: {
          alpha: alpha.toFixed(3),
          blue: unit(blue),
          green: unit(green),
          red: unit(red),
        },
      },
      idiom: "universal",
    };
  };
  const dark = { appearances: [{ appearance: "luminosity", value: "dark" }], ...entry("dark") };
  return `${JSON.stringify({ colors: [entry("light"), dark], info: { author: "xcode", version: 1 } }, null, 2)}\n`;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const [input, output, cssOutput, accentOutput] = process.argv.slice(2);
  if (!input || !output) {
    process.stderr.write(
      "usage: node make-design-tokens.mjs <tokens.json> <DesignTokens.swift> [tokens.css] [AccentColor.colorset/Contents.json]\n",
    );
    process.exit(2);
  }
  const tokens = JSON.parse(readFileSync(input, "utf8"));
  writeFileSync(output, generate(tokens));
  if (cssOutput) writeFileSync(cssOutput, generateCss(tokens));
  if (accentOutput) writeFileSync(accentOutput, generateAccentColor(tokens));
}
