import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  generate,
  generateAccentColor,
  generateCss,
  parseColor,
  tokensOnMac,
} from "./make-design-tokens.mjs";

const appleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = path.resolve(appleRoot, "../..");

export const PAGE_DIRECTORIES = [
  "Sources/HimawariChat",
  "Sources/HimawariShell",
  "Sources/HimawariManage",
  "Sources/HimawariSenses",
  "Sources/HimawariShare",
  "Sources/HimawariActions",
  "Sources/HimawariListen",
  "Sources/HimawariListenUI",
  "Sources/HimawariMacUI",
  "App",
];

export const TOKENS_SOURCE = "docs/assets/apple-clients/2026-11-25-v4/tokens.json";
export const TOKENS_OUTPUT = "Sources/HimawariDesign/Generated/DesignTokens.swift";
export const WEB_DIRECTORY = "App/SafariExtension/Resources";
export const CSS_OUTPUT = `${WEB_DIRECTORY}/tokens.css`;
export const BASELINE = "scripts/design-baseline.json";
export const ACCENT_OUTPUT = "App/Brand.xcassets/AccentColor.colorset/Contents.json";

export const TEXT_CONTRAST = {
  minimum: 4.5,
  foregrounds: ["text", "muted", "danger", "success"],
  backgrounds: ["bg", "surface"],
  glass: {
    foregrounds: ["text", "dangerOnGlass"],
    light: ["#ffffff", "#f2f2f7", "#e7e6e9"],
    dark: ["#3b3b3b", "#424144", "#474747"],
  },
  systemBackgrounds: {
    light: {
      systemGroupedBackground: "#f2f2f7",
      secondarySystemGroupedBackground: "#ffffff",
    },
    dark: {
      systemGroupedBackground: "#000000",
      secondarySystemGroupedBackground: "#1c1c1e",
      systemGroupedBackgroundInSheet: "#1c1c1e",
      secondarySystemGroupedBackgroundInSheet: "#2c2c2e",
    },
  },
  pairs: [
    ["onText", "text"],
    ["text", "diffAddedWord"],
    ["text", "diffRemovedWord"],
    ["success", "diffAddedLine"],
    ["danger", "diffRemovedLine"],
  ],
};

const BUTTON_STYLE_FILE = "Sources/HimawariDesign/ProminentButton.swift";
export const DISABLED_BUTTONS = {
  "iOS 26": {
    fill: { light: "rgba(120, 120, 128, 0.16)", dark: "rgba(120, 120, 128, 0.32)" },
    labelOpacity: 0.76,
  },
  "iOS 27": { fill: { light: "#b4b4b7", dark: "#6a6a6b" }, labelOpacity: 1 },
};
const SYSTEM_PRIMARY = { light: "#000000", dark: "#ffffff" };

const WEB_RULES = [
  {
    code: "web-color-literal",
    files: /\.(?:css|js|html)$/u,
    pattern: /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/iu,
  },
  {
    code: "web-number-literal",
    files: /\.css$/u,
    pattern: /(?<![\w-])(?:[1-9]\d*|0?\.\d+)(?:\.\d+)?(?:px|pt|em|rem)\b/u,
  },
];

export function findWebViolations(source, file) {
  const violations = [];
  source.split("\n").forEach((line, index) => {
    for (const rule of WEB_RULES) {
      if (rule.files.test(file) && rule.pattern.test(line))
        violations.push({
          file,
          line: index + 1,
          code: rule.code,
          text: line.trim(),
        });
    }
  });
  return violations;
}

function webFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).flatMap((entry) => {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) return webFiles(full);
    return /\.(?:css|js|html)$/u.test(entry) ? [full] : [];
  });
}

const RULES = [
  {
    code: "color-literal",
    pattern:
      /#colorLiteral|\b(?:UIColor|NSColor)\s*\.\w|\b(?:Color|UIColor|NSColor)\s*(?:\.(?:white|black|red|green|blue|yellow|orange|gray|grey|pink|purple|brown|cyan|mint|indigo|teal)\b|\(\s*(?:\.sRGB|\.displayP3|red:|white:|hue:|displayP3|hex|"#))|\b(?:foregroundStyle|foregroundColor|background|fill|stroke|strokeBorder|tint)\(\s*\.(?:white|black|red|green|blue|yellow|orange|gray|grey|pink|purple|brown|cyan|mint|indigo|teal)\b/u,
  },
  {
    code: "direct-haptics",
    pattern:
      /\b(?:UIImpactFeedbackGenerator|UINotificationFeedbackGenerator|UISelectionFeedbackGenerator|CHHapticEngine|WKInterfaceDevice|sensoryFeedback)\b/u,
  },
  {
    code: "plain-button",
    pattern:
      /\.buttonStyle\(\s*\.plain\s*\)|\bPlainButtonStyle\(\)|\.buttonStyle\(\s*\.borderless\s*\)/u,
  },
  {
    code: "pressable-button",
    pattern: /\.buttonStyle\(\s*\.pressable\s*\)/u,
  },
  {
    code: "prominent-button",
    pattern: /\.buttonStyle\(\s*\.(?:glassProminent|borderedProminent)\s*\)/u,
  },
  {
    code: "hidden-navigation-bar",
    pattern:
      /\btoolbar\(\s*\.hidden\s*,\s*for:\s*\.navigationBar|\.navigationBarHidden\(\s*true|\btoolbarVisibility\(\s*\.hidden\s*,\s*for:\s*\.navigationBar/u,
  },
  {
    code: "app-color-scheme",
    pattern: /\.preferredColorScheme\(/u,
  },
  {
    code: "content-shadow",
    pattern: /(?<!\.fill\([^()]*\)\.)\bshadow\(/u,
  },
  {
    code: "system-secondary-text",
    pattern: /\b(?:foregroundStyle|foregroundColor)\(\s*\.(?:secondary|tertiary|quaternary)\b/u,
  },
  {
    code: "chart-height-ignores-text-size",
    pattern: /\.frame\(height:\s*(?:DesignTokens\.Size|DeveloperLayout)\.\w*[cC]hartHeight\b/u,
  },
  {
    code: "system-secondary-text",
    pattern: /\bLabeledContent\([^{]*\bvalue:/u,
  },
  {
    code: "system-secondary-description",
    pattern: /\bdescription:\s*Text\((?!.*\.foregroundStyle\()/u,
  },
  {
    code: "empty-page-title-cut-short",
    pattern: /\bContentUnavailableView\(/u,
  },
  {
    code: "system-secondary-section-title",
    pattern: /\bSection\((?!\s*(?:\)|\w+:))/u,
  },
  {
    code: "pill-height-ignores-text-size",
    pattern: /\.frame\([^)]*\bheight:\s*DesignTokens\.[\w.]*PillHeight\b/u,
  },
  {
    code: "menu-row-opens-only-on-its-words",
    pattern: /(?<![.\w])Menu\((?!\s*\))/u,
  },
  {
    code: "fixed-font",
    pattern: /\.font\(\s*(?:Font)?\.(?:system\(\s*size:|rounded\(\s*\d)/u,
  },
  {
    code: "screen-height-lock",
    pattern: /\.containerRelativeFrame\(\s*(?:\.vertical|\[[^\]]*\.vertical)/u,
  },
  {
    code: "blind-pop",
    pattern: /\bpath\.(?:removeLast|popLast)\(/u,
  },
  {
    code: "number-literal",
    pattern:
      /\b(?:size|cornerRadius|width|height|minWidth|minHeight|maxWidth|maxHeight|idealWidth|idealHeight|lineSpacing|fontSize|radius)\s*:\s*-?\d|\.(?:lineSpacing|cornerRadius|opacity|kerning|tracking)\(\s*-?\d/u,
  },
];

const SECTION_CAPTION = /\b(?:header|footer|description)\s*:\s*\{/u;
const CAPTION_COLOR = /\.(?:foregroundStyle|foregroundColor)\(/u;

function closure(lines, start) {
  let depth = 0;
  let opened = false;
  let text = "";
  for (let index = start; index < lines.length; index += 1) {
    const line =
      index === start ? lines[index].slice(lines[index].search(SECTION_CAPTION)) : lines[index];
    for (const character of line) {
      text += character;
      if (character === "{") {
        depth += 1;
        opened = true;
      }
      if (character === "}") depth -= 1;
      if (opened && depth === 0) {
        const after = lines.slice(index + 1).findIndex((next) => !next.trim().startsWith("."));
        const chain = lines.slice(index + 1, after === -1 ? undefined : index + 1 + after);
        return `${text}\n${chain.join("\n")}`;
      }
    }
    text += "\n";
  }
  return text;
}

const GESTURE = /\.on(?:Tap|LongPress)Gesture\b/u;
const SWIPE_ACTIONS = /\.swipeActions\b/u;
const CONTEXT_MENU = /\.contextMenu\b/u;
const GESTURE_ALTERNATIVE =
  /\.accessibilityAction\b|\.accessibilityAddTraits\(\s*\.(?:isButton|isLink)\b|\.accessibilityHidden\(\s*true\s*\)/u;

function modifierChain(lines, start) {
  let depth = 0;
  let text = "";
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index];
    if (index > start && depth === 0 && !line.trim().startsWith(".")) break;
    text += `${line}\n`;
    for (const character of line) {
      if (character === "(" || character === "{" || character === "[") depth += 1;
      if (character === ")" || character === "}" || character === "]") depth -= 1;
    }
    if (depth < 0) break;
  }
  return text;
}

const EMPTY_PAGE = /\bContentUnavailableView\s*\{\s*$/u;
const RAW_TITLE = /^\s*(?:Label\((?!\s*wholeTitle:)|Text\()/u;
const DESTRUCTIVE_BUTTON = /\bButton\([^{]*\brole:\s*\.destructive\b/u;
const DANGER_COLOR =
  /\.(?:foregroundStyle|foregroundColor)\(\s*(?:[^()\n?]+\?\s*Color\.\w+\s*:\s*)?Color\.hmDanger(?:OnGlass)?\b/u;
const SYSTEM_DRAWN_ACTIONS = /\b(?:confirmationDialog|alert|swipeActions|contextMenu|Menu)\s*[({]/u;

function statementStart(lines, index) {
  let start = index;
  let depth = 0;
  for (; start >= 0; start -= 1) {
    const line = start === index ? lines[start].replace(/\{[^{}]*$/u, "") : lines[start];
    for (const character of line) {
      if (character === "(") depth += 1;
      if (character === ")") depth -= 1;
    }
    if (depth >= 0) return start;
  }
  return 0;
}

function enclosingStatements(lines, index) {
  const statements = [];
  let depth = 0;
  for (let above = index - 1; above >= 0; above -= 1) {
    for (const character of [...lines[above]].reverse()) {
      if (character === "}") depth += 1;
      if (character === "{") depth -= 1;
      if (depth < 0) {
        statements.push(lines.slice(statementStart(lines, above), above + 1).join("\n"));
        depth = 0;
      }
    }
  }
  return statements;
}

function systemDrawsColor(lines, index) {
  const statements = [lines[index].split(/\bButton\(/u)[0], ...enclosingStatements(lines, index)];
  if (statements.some((statement) => SYSTEM_DRAWN_ACTIONS.test(statement))) return true;
  const helper = statements
    .map((statement) => /\bfunc\s+(\w+)\([^\n]*->\s*some View/u.exec(statement)?.[1])
    .find(Boolean);
  if (!helper) return false;
  const call = new RegExp(`(?<!func )\\b${helper}\\s*[({]`, "u");
  const uses = lines.flatMap((line, at) => (call.test(line) ? [at] : []));
  return (
    uses.length > 0 &&
    uses.every((at) =>
      enclosingStatements(lines, at).some((statement) => SYSTEM_DRAWN_ACTIONS.test(statement)),
    )
  );
}

export const FONT_DIRECTORIES = ["Sources", "App"];

const CUSTOM_FONT =
  /(?:Font)?\.custom\([^)]*\b(?:size|fixedSize):|\b(?:UIFont|NSFont)\(\s*name:|\bCTFontCreateWithName\b/u;
const SERIF_FONT = /design:\s*\.serif\b|\.withDesign\(\s*\.serif\s*\)/u;
export const SERIF_ALLOWED = ["Sources/HimawariDesign/ChatFont.swift"];

const PRONOUN_DIRECTORIES = ["Sources", "App"];
const PRONOUN_FILE = /\.(?:swift|strings|plist)$/u;
const PRONOUN_HAN = /她|彼女/u;
const PRONOUN_LITERAL = /"(?:[^"\\\n]|\\.)*"/gu;
const PRONOUN_ENGLISH = /\b(?:[Ss]he|[Hh]er|[Hh]ers|[Hh]erself)\b/u;

export function findPronounViolations(source, file) {
  const violations = [];
  source.split("\n").forEach((line, index) => {
    const prose = (line.match(PRONOUN_LITERAL) ?? []).filter((text) => /\s/u.test(text));
    if (PRONOUN_HAN.test(line) || prose.some((text) => PRONOUN_ENGLISH.test(text)))
      violations.push({
        file,
        line: index + 1,
        code: "himawari-pronoun",
        text: line.trim(),
      });
  });
  return violations;
}

function pronounFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).flatMap((entry) => {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) return pronounFiles(full);
    return PRONOUN_FILE.test(entry) ? [full] : [];
  });
}

export function findFontViolations(source, file) {
  const serifAllowed = SERIF_ALLOWED.some((allowed) => file.endsWith(allowed));
  const violations = [];
  source.split("\n").forEach((line, index) => {
    if (CUSTOM_FONT.test(line) || (!serifAllowed && SERIF_FONT.test(line)))
      violations.push({
        file,
        line: index + 1,
        code: "custom-font",
        text: line.trim(),
      });
  });
  return violations;
}

export const THEME_DIRECTORIES = ["Sources", "App"];
export const BRAND_FILES = [
  "Sources/HimawariDesign/Sunflower.swift",
  "Sources/HimawariDesign/SunflowerSeeds.swift",
  "Sources/HimawariDesign/GlassMark.swift",
  "Sources/HimawariDesign/Wordmark.swift",
];
export const ROOT_FILES = [
  "Sources/HimawariShell/RootView.swift",
  "Sources/HimawariMacUI/MacScenes.swift",
];
const THEME_COLOR = /\bhmSun(?:Bright)?\b|\bDesignTokens\.Colors\.sun(?:Bright)?\b/u;
const ROOT_TINT = /\.tint\((?!\s*Color\.hmText\s*\))/u;
const MEASURED_SHEET = /\.presentationDetents\([^\n]*\.height\(\s*[A-Za-z_]/u;
const BUTTON_OPEN = /\bButton\b[^\n]*\{\s*$|\bButton\b[^\n]*\blabel:\s*\{/u;
const BUTTON_STYLE_OPEN = /\b(?:struct|class)\s+\w+\s*:\s*[^{]*\bButtonStyle\b[^{]*\{/u;
function block(lines, start) {
  let depth = 0;
  let opened = false;
  const taken = [];
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index];
    taken.push(line);
    for (const character of line) {
      if (character === "{") {
        depth += 1;
        opened = true;
      }
      if (character === "}") depth -= 1;
    }
    if (opened && depth <= 0) {
      const next = lines[index + 1] ?? "";
      if (/^\s*\}?\s*label:\s*\{/u.test(next)) continue;
      return taken;
    }
  }
  return taken;
}

const CAPSULE_BACKGROUND = /\.background\([^\n]*\bCapsule\(\)/u;
const SHAPE_BACKGROUND = /\.background\([^\n]*\b(?:Capsule|Circle)\(\)/u;
const TAP_SIZED_FRAME =
  /\.frame\([^\n]*\b(?:height|minHeight):\s*(?:(?:4[4-9]|[5-9]\d)\b|[\w.]*(?:minTapTarget|glassButton|[bB]uttonSize|composerButton|speakButton|pill\w*|liveActivityButton)\b)/u;

function drawsCapsule(lines) {
  return lines.some((line, index) => {
    if (CAPSULE_BACKGROUND.test(line)) return true;
    if (/\bCapsule\(\)\s*\.(?:fill|stroke|strokeBorder)\b/u.test(line)) return true;
    if (
      SHAPE_BACKGROUND.test(line) &&
      chainAround(lines, index).some((link) => TAP_SIZED_FRAME.test(link))
    )
      return true;
    return (
      /^\s*Capsule\(\)\s*$/u.test(line) &&
      /^\s*\.(?:fill|stroke|strokeBorder)\b/u.test(lines[index + 1] ?? "")
    );
  });
}

function backsWithCapsule(taken) {
  return taken.some((line) => CAPSULE_BACKGROUND.test(line));
}

function chainAround(lines, index) {
  let start = index;
  while (start > 0 && lines[start].trim().startsWith(".")) start -= 1;
  let end = index;
  while (end + 1 < lines.length && lines[end + 1].trim().startsWith(".")) end += 1;
  return lines.slice(start, end + 1);
}

function drawsButtonShape(lines, index) {
  if (!SHAPE_BACKGROUND.test(lines[index])) return false;
  const chain = chainAround(lines, index);
  return (
    /^\s*(?:Text|Icon|Label|HStack|Image)\b/u.test(chain[0]) &&
    chain.some((line) => TAP_SIZED_FRAME.test(line))
  );
}

export const DRILL_IN_DIRECTORIES = ["Sources/HimawariManage"];
const DRILL_IN_BUTTON =
  /\bButton\s*(?:\(\s*action:\s*(open(?:[A-Z]\w*)?)\s*\)|\{\s*(open(?:[A-Z]\w*)?)\()/u;
const NOT_DRILL_IN = new Set(["openURL", "openSettings", "openSystemSettings"]);

export function findDrillInViolations(source, file) {
  const violations = [];
  source.split("\n").forEach((line, index) => {
    const match = DRILL_IN_BUTTON.exec(line);
    if (match && !NOT_DRILL_IN.has(match[1] ?? match[2]))
      violations.push({
        file,
        line: index + 1,
        code: "drill-in-button",
        text: line.trim(),
      });
  });
  return violations;
}

export const PAGE_SKELETON_DIRECTORIES = [
  "Sources/HimawariManage",
  "Sources/HimawariSenses",
  "Sources/HimawariChat",
];
const CHAT_PAGE_FILE = /(?:Pages?|TasksView|BackgroundWorkView|ProcessRowView)\.swift$/u;
const OWN_PAGE_LAYOUT =
  /\bList\s*(?:\([^)]*\)\s*)?\{|\bForm\s*\{|\bScrollView\s*(?:\(\s*(?!\.horizontal\s*[,)])[^)]*\)\s*)?\{|\.listStyle\(|\bhimawariCard\b|\bGroupedSection\b|\.hmRaised\(|\bdefaultMinListRowHeight\b|\browMinHeight\b|\bhimawariScreenBackground\b/u;

export function findPageSkeletonViolations(source, file) {
  if (file.includes("HimawariChat/") && !CHAT_PAGE_FILE.test(file)) return [];
  const violations = [];
  source.split("\n").forEach((line, index) => {
    if (OWN_PAGE_LAYOUT.test(line))
      violations.push({
        file,
        line: index + 1,
        code: "page-skeleton",
        text: line.trim(),
      });
  });
  return violations;
}

const SEGMENTED = /\bSegmentPicker\(|\.pickerStyle\(\.segmented\)/u;
const ROW_HOLDER = /^(?:(GroupedPage)|Section|ToolbarItem|[VHZ]Stack|Lazy[VH]Stack)\b.*\{$/u;

export function findLooseSegments(source, file) {
  const lines = source.split("\n");
  const depth = (line) => line.search(/\S/u);
  return lines.flatMap((line, index) => {
    if (!SEGMENTED.test(line)) return [];
    let inner = depth(line);
    for (let above = index - 1; above >= 0 && inner > 0; above -= 1) {
      const indent = depth(lines[above]);
      if (indent < 0 || indent >= inner) continue;
      inner = indent;
      const holder = lines[above].trim().match(ROW_HOLDER);
      if (!holder) continue;
      return holder[1]
        ? [{ file, line: index + 1, code: "segments-outside-section", text: line.trim() }]
        : [];
    }
    return [];
  });
}

const SWALLOWED_FAILURE = /\btry\?\s+await\b/u;
const CLOSES_THE_PAGE = /^\s*(?:close|back|done|dismiss|deleted)\(\)/u;

export function findSwallowedFailures(source, file) {
  const lines = source.split("\n");
  return lines.flatMap((line, index) =>
    SWALLOWED_FAILURE.test(line) && CLOSES_THE_PAGE.test(lines[index + 1] ?? "")
      ? [
          {
            file,
            line: index + 1,
            code: "closes-on-failure",
            text: line.trim(),
          },
        ]
      : [],
  );
}

export const MAIN_THREAD_DIRECTORIES = [
  "Sources/HimawariChat",
  "Sources/HimawariShell",
  "Sources/HimawariManage",
  "Sources/HimawariSenses",
  "Sources/HimawariDesign",
];
const HOLDS_UP_THE_SCREEN =
  /\bData\(contentsOf:|\.jpegData\(|\.pngData\(|\bImageDownsampling\.jpeg\(|\bapplicationSupport\(\)\.keep\(|\bData\(base64Encoded:|\bdecode\(Snapshot<|\.decode\(try await\b/u;
const LEAVES_THE_MAIN_THREAD = /@concurrent\b|\bTask\.detached\b/u;

export function findMainThreadReads(source, file) {
  if (source.startsWith("#if DEBUG\n")) return [];
  const violations = [];
  const scopes = [];
  let header = "";
  source.split("\n").forEach((line, index) => {
    header += ` ${line}`;
    const inside = scopes.some(Boolean) || LEAVES_THE_MAIN_THREAD.test(header);
    if (HOLDS_UP_THE_SCREEN.test(line) && !inside)
      violations.push({
        file,
        line: index + 1,
        code: "main-thread-read",
        text: line.trim(),
      });
    for (const character of line.replaceAll(/"(?:\\.|[^"\\])*"/gu, '""')) {
      if (character === "{") {
        scopes.push(LEAVES_THE_MAIN_THREAD.test(header));
        header = "";
      } else if (character === "}") {
        scopes.pop();
        header = "";
      }
    }
  });
  return violations;
}

export const SWITCH_DIRECTORIES = ["Sources/HimawariManage", "Sources/HimawariSenses"];
const HAND_WRITTEN_SWITCH = /\bToggle\([^{]*\bisOn:\s*Binding\(/u;

export function findForgetfulSwitches(source, file) {
  return source.split("\n").flatMap((line, index) =>
    HAND_WRITTEN_SWITCH.test(line)
      ? [
          {
            file,
            line: index + 1,
            code: "switch-forgets-tap",
            text: line.trim(),
          },
        ]
      : [],
  );
}

const COPIES = /\bUIPasteboard\.general\.string\s*=(?!=)|\bSystemCopy\.write\(/u;
const SAYS_COPIED = /copied/iu;
const LINES_AFTER_A_COPY = 8;

export function findSilentCopies(source, file) {
  const lines = source.split("\n");
  return lines.flatMap((line, index) => {
    if (!COPIES.test(line)) return [];
    const after = lines.slice(index, index + LINES_AFTER_A_COPY + 1);
    return after.some((next) => SAYS_COPIED.test(next))
      ? []
      : [{ file, line: index + 1, code: "silent-copy", text: line.trim() }];
  });
}

const CHAT_SHELL_DIRECTORIES = ["Sources/HimawariShell", "Sources/HimawariMacUI"];
const CHAT_ASSEMBLY = "Sources/HimawariShell/RootView.swift";
const BUILDS_A_CHAT = /\bChatView\(/u;
const DEBUG_ONLY = /^#if DEBUG\b/u;

export function findChatAssembledElsewhere(source, file) {
  if (file === CHAT_ASSEMBLY || DEBUG_ONLY.test(source)) return [];
  return source.split("\n").flatMap((line, index) =>
    BUILDS_A_CHAT.test(line)
      ? [
          {
            file,
            line: index + 1,
            code: "chat-assembled-elsewhere",
            text: line.trim(),
          },
        ]
      : [],
  );
}

const ON_THE_MAC_DIRECTORIES = [
  "Sources/HimawariMacUI",
  "Sources/HimawariChat",
  "Sources/HimawariManage",
  "Sources/HimawariShell",
  "Sources/HimawariDesign",
];
const ON_THE_MAC_ONLY = /^Sources\/HimawariMacUI\/|\/Mac\//u;
const RISES_LIKE_ON_THE_PHONE = /\.(?:presentationDetents|fullScreenCover)\(/u;
const COVERS_THE_PAGE = /\.sheet\(/u;
const AS_TALL_AS_A_FINGER = /\bminHeight:/u;
const TOKEN_SIZE = /\bDesignTokens\.(\w+)\.(\w+)\b/gu;
export const MOUSE_ROW = 28;

const DRAWS_THE_MASCOT = /\bChat(?:Puck|Now)\(/u;
const TITLE_BAR_OF_THE_CHAT = /\/Mac\/ChatToolbar\.swift$/u;
const OTHER_BRANCH = new Map([
  [true, false],
  [false, true],
  [null, null],
]);

function onTheMac(condition) {
  const named = /(!?)\s*(?:os\((\w+)\)|canImport\((UIKit|AppKit)\))/u.exec(condition);
  if (!named) return null;
  const mac = /\bos\(macOS\)|\bcanImport\(AppKit\)/u.test(condition);
  return named[1] ? !mac : mac;
}

export function linesOnTheMac(source) {
  const branches = [];
  return source.split("\n").map((line) => {
    const at = line.trim();
    if (at.startsWith("#if ")) branches.push(onTheMac(at));
    else if (at.startsWith("#elseif ")) branches.splice(-1, 1, onTheMac(at));
    else if (at === "#else") branches.push(OTHER_BRANCH.get(branches.pop()));
    else if (at === "#endif") branches.pop();
    return branches.includes(false) ? "" : line;
  });
}

export function phoneSizes(generated) {
  const sizes = new Set();
  let group = "";
  let split = false;
  for (const line of generated.split("\n")) {
    if (/^\s*#if os\(macOS\)/u.test(line)) split = true;
    if (/^\s*#endif/u.test(line)) split = false;
    group = /^\s*public enum (\w+)/u.exec(line)?.[1] ?? group;
    const size = /static let (\w+): CGFloat = ([\d.]+)/u.exec(line);
    if (size && !split && group !== "Mac" && Number(size[2]) > MOUSE_ROW)
      sizes.add(`${group}.${size[1]}`);
  }
  return sizes;
}

export function findPhoneOnTheMac(source, file, sizes) {
  const macOnly = ON_THE_MAC_ONLY.test(file);
  return linesOnTheMac(source).flatMap((line, index) => {
    const found = [];
    if (RISES_LIKE_ON_THE_PHONE.test(line) || (macOnly && COVERS_THE_PAGE.test(line)))
      found.push({ file, line: index + 1, code: "phone-sheet-on-mac", text: line.trim() });
    if (DRAWS_THE_MASCOT.test(line) && !TITLE_BAR_OF_THE_CHAT.test(file))
      found.push({ file, line: index + 1, code: "mascot-over-words", text: line.trim() });
    const sized = macOnly || AS_TALL_AS_A_FINGER.test(line);
    if (sized && [...line.matchAll(TOKEN_SIZE)].some((at) => sizes.has(`${at[1]}.${at[2]}`)))
      found.push({ file, line: index + 1, code: "phone-size-on-mac", text: line.trim() });
    return found;
  });
}

const COPY_BOTH_PLATFORMS = "Sources/HimawariDesign/SystemCopy.swift";
const WRITES_THE_PASTEBOARD =
  /\bUIPasteboard\.general\.(?:string|items|url|image)\s*=(?!=)|\bNSPasteboard\.general\.(?:clearContents|setString|writeObjects)\(/u;

export function findPasteboardWrites(source, file) {
  if (file === COPY_BOTH_PLATFORMS) return [];
  return source
    .split("\n")
    .flatMap((line, index) =>
      WRITES_THE_PASTEBOARD.test(line)
        ? [{ file, line: index + 1, code: "copies-by-hand", text: line.trim() }]
        : [],
    );
}

const ONLY_A_BUZZ = /\.report\(\.taskFailed\)/u;
const SAYS_WHAT_FAILED = /problem|failure|failed|alert|notice/iu;
const LINES_AROUND_A_BUZZ = 4;

export function findWordlessFailures(source, file) {
  const lines = source.split("\n");
  return lines.flatMap((line, index) => {
    if (!ONLY_A_BUZZ.test(line)) return [];
    const around = lines.slice(Math.max(0, index - LINES_AROUND_A_BUZZ), index);
    around.push(...lines.slice(index + 1, index + 1 + LINES_AROUND_A_BUZZ));
    return around.some((near) => SAYS_WHAT_FAILED.test(near))
      ? []
      : [{ file, line: index + 1, code: "only-a-buzz", text: line.trim() }];
  });
}

const RESTARTED_TASK = /\.task\(id:/u;
const SLEEPS_ON = /^\s*try\? await Task\.sleep\(/u;
const NOTICES_THE_RESTART = /Task\.isCancelled/u;

export function findCutShortTimers(source, file) {
  const lines = source.split("\n");
  const indent = (line) => line.length - line.trimStart().length;
  return lines.flatMap((line, index) => {
    if (!SLEEPS_ON.test(line) || NOTICES_THE_RESTART.test(lines[index + 1] ?? "")) return [];
    const opener = lines
      .slice(0, index)
      .findLast((above) => above.trim() && indent(above) < indent(line));
    return RESTARTED_TASK.test(opener ?? "")
      ? [{ file, line: index + 1, code: "cut-short-timer", text: line.trim() }]
      : [];
  });
}

const UNCAPPED_LOOP =
  /\bTimelineView\(\s*\.animation\s*\)|\.animation\(\s*(?:paused:|minimumInterval:\s*nil\b)/u;

export function findUncappedLoops(source, file) {
  return source
    .split("\n")
    .flatMap((line, index) =>
      UNCAPPED_LOOP.test(line)
        ? [{ file, line: index + 1, code: "uncapped-loop", text: line.trim() }]
        : [],
    );
}

const COMPARES_ON_MAIN_ONLY = /@MainActor\s+(?:Equatable|Hashable)\b/u;

export function findMainOnlyComparisons(source, file) {
  return source.split("\n").flatMap((line, index) =>
    COMPARES_ON_MAIN_ONLY.test(line)
      ? [
          {
            file,
            line: index + 1,
            code: "compared-on-main-only",
            text: line.trim(),
          },
        ]
      : [],
  );
}

const SETS_STILLNESS = /\.environment\(\\\.stillFrames,(?<value>.*)\)/u;
const DECIDES_STILLNESS = new Set([
  "Sources/HimawariShell/DemoScenes.swift",
  "Sources/HimawariShell/ScrollBench.swift",
]);

export function findWokenStills(source, file) {
  if (DECIDES_STILLNESS.has(file)) return [];
  return source.split("\n").flatMap((line, index) => {
    const value = SETS_STILLNESS.exec(line)?.groups.value;
    return value !== undefined && !value.includes("stillFrames")
      ? [{ file, line: index + 1, code: "wakes-stills", text: line.trim() }]
      : [];
  });
}

const KEEPS_EVERY_PICTURE =
  /\bvar\s+\w*(?:image|photo|picture|thumbnail)\w*\s*(?::\s*\[\w+:\s*(?:Data|UIImage|NSImage|CGImage|Image)\]|=\s*\[\w+:\s*(?:Data|UIImage|NSImage|CGImage|Image)\]\()/iu;

export function findEndlessPictures(source, file) {
  return source.split("\n").flatMap((line, index) =>
    KEEPS_EVERY_PICTURE.test(line)
      ? [
          {
            file,
            line: index + 1,
            code: "keeps-every-picture",
            text: line.trim(),
          },
        ]
      : [],
  );
}

const LAZY_ROWS = /\bLazyV(?:Stack|Grid)\b/u;
const SCROLLER_FOR_A_MOUSE = /\.scrollIndicators\([^)]*\.hidden\b|\bshowsIndicators:\s*false\b/u;

const MAC_ONLY = /(?:^|\/)(?:Mac|HimawariMacUI)\//u;
const PLAIN_SCROLL = /\bScrollView\s*[({]/u;

export function findReturningScrollers(source, file) {
  if (!LAZY_ROWS.test(source)) return [];
  return source
    .split("\n")
    .flatMap((line, index) =>
      SCROLLER_FOR_A_MOUSE.test(line) || (MAC_ONLY.test(file) && PLAIN_SCROLL.test(line))
        ? [{ file, line: index + 1, code: "scroller-comes-back", text: line.trim() }]
        : [],
    );
}

const SIDE_BY_SIDE = /\bHStack\b[^{]*\{/u;
const WIDE_BUTTON = /\.buttonSizing\(\s*\.flexible\s*\)/u;
const A_BUTTON = /\bButton\b\s*[({]/u;
const FILLS_ITS_BUTTON = /\.frame\(\s*maxWidth:\s*\.infinity\s*\)/u;

const squeezes = (inside) =>
  inside.filter((line) => WIDE_BUTTON.test(line)).length > 1 ||
  [A_BUTTON, FILLS_ITS_BUTTON].every(
    (wanted) => inside.filter((line) => wanted.test(line)).length > 1,
  );
export const BUTTON_PAIR_FILE = "Sources/HimawariDesign/ButtonPair.swift";

export function findSqueezedButtons(source, file) {
  if (file === BUTTON_PAIR_FILE) return [];
  const lines = source.split("\n");
  return lines.flatMap((line, index) =>
    SIDE_BY_SIDE.test(line) && squeezes(block(lines, index))
      ? [{ file, line: index + 1, code: "squeezed-buttons", text: line.trim() }]
      : [],
  );
}

const GLASS =
  /^\.(?:buttonStyle\(\s*\.(?:glass|bordered)\s*\)|prominentButton\(\s*\.(?:glass|bordered)\s*\)|glassEffect\()/u;
const PAGE_RED = /\bColor\.hmDanger\b/u;
const indentOf = (line) => line.length - line.trimStart().length;

function sitsOnGlass(lines, start) {
  let edge = indentOf(lines[start]);
  let holdsIt = true;
  for (const line of lines.slice(start + 1)) {
    const text = line.trim();
    if (text === "") continue;
    const indent = indentOf(line);
    if (text.startsWith("}") || text.startsWith(")")) {
      if (indent < edge) {
        if (indent <= 4) return false;
        edge = indent;
        holdsIt = true;
      }
      if (holdsIt && GLASS.test(text.replace(/^[)}]+/u, ""))) return true;
      continue;
    }
    if (text.startsWith(".")) {
      if (holdsIt && indent <= edge + 4 && GLASS.test(text)) return true;
      continue;
    }
    if (indent <= edge) holdsIt = false;
  }
  return false;
}

export function findRedOnGlass(source, file) {
  const lines = source.split("\n");
  return lines.flatMap((line, index) =>
    PAGE_RED.test(line) && sitsOnGlass(lines, index)
      ? [{ file, line: index + 1, code: "danger-on-glass", text: line.trim() }]
      : [],
  );
}

const FADED = /^\s*\.opacity\(.*\bstaleOpacity\b/u;
const WORD_INK = /^\s*\.(?:hmType|font|foregroundStyle)\(/u;

export function findFadedWords(source, file) {
  const lines = source.split("\n");
  return lines.flatMap((line, index) => {
    if (!FADED.test(line)) return [];
    for (let above = index - 1; above >= 0 && lines[above].trim().startsWith("."); above -= 1)
      if (WORD_INK.test(lines[above]))
        return [{ file, line: index + 1, code: "faded-words", text: line.trim() }];
    return [];
  });
}

const SELF_SIZED_TILE = /\bFileTypeTile\(/u;
const SQUEEZED = /\.frame\(\s*(?:width|height):/u;

export function findSqueezedTiles(source, file) {
  const lines = source.split("\n");
  return lines.flatMap((line, index) =>
    SELF_SIZED_TILE.test(line) && SQUEEZED.test(modifierChain(lines, index))
      ? [{ file, line: index + 1, code: "squeezed-tile", text: line.trim() }]
      : [],
  );
}

export const PROJECT_FILE = "App/Himawari.xcodeproj/project.pbxproj";
const APP_ICON_SETTING = /ASSETCATALOG_COMPILER_APPICON_NAME = /u;
const ACCENT_SETTING = /ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME = AccentColor;/u;

export function findAppsWithoutAccent(project) {
  return project
    .split("isa = XCBuildConfiguration;")
    .slice(1)
    .map((rest) => rest.split("\n\t\t};")[0])
    .filter((settings) => APP_ICON_SETTING.test(settings) && !ACCENT_SETTING.test(settings))
    .map((settings) => ({
      file: PROJECT_FILE,
      line: 0,
      code: "app-without-accent",
      text: settings.match(/PRODUCT_NAME = ([^;]+);/u)?.[1] ?? "app target",
    }));
}

export const CHAT_DIRECTORY = "Sources/HimawariChat";
const CHAT_LIST_FILES = new Set(["ChatTranscript.swift", "ChatRows.swift"]);
const DRAWS_ROWS = /\.(?:rowPage|rowModels)\(/u;
const CLOSURE_ABOVE_THE_LIST = /\.environment\(\\\.\w+,\s*(?:\{|\w+(?:\([^)]*\))?\s*\{)/u;
const CHAT_LIST = /\bChatTranscript\(/u;
const HOLDS_THE_LIST = /\b(?:ChatTranscript|TranscriptCollection)\(/u;

export function findChatListRebuilds(source, file) {
  if (CHAT_LIST_FILES.has(path.basename(file))) return [];
  const lines = source.split("\n");
  const holdsTheList = HOLDS_THE_LIST.test(source);
  return lines.flatMap((line, index) => {
    const alwaysRebuilt = CHAT_LIST.test(line) && !/\.equatable\(\)/u.test(lines[index + 1] ?? "");
    const closureAbove = holdsTheList && CLOSURE_ABOVE_THE_LIST.test(line);
    return DRAWS_ROWS.test(line) || alwaysRebuilt || closureAbove
      ? [
          {
            file,
            line: index + 1,
            code: "chat-list-rebuilt",
            text: line.trim(),
          },
        ]
      : [];
  });
}

export const EMPTY_STATE_DIRECTORIES = ["Sources/HimawariManage", "Sources/HimawariSenses"];
const EMPTY_STATE = /\bEmptyState(?:View)?\(/u;

function showsLoadingAndFailure(source) {
  return (
    /\bphase\b/u.test(source) ||
    (/\bProgressView\(\)/u.test(source) && /\belse if \w*[fF]ail\w*\s*\{/u.test(source))
  );
}

export function findEmptyStateViolations(source, file) {
  if (showsLoadingAndFailure(source)) return [];
  return source.split("\n").flatMap((line, index) =>
    EMPTY_STATE.test(line)
      ? [
          {
            file,
            line: index + 1,
            code: "empty-before-loaded",
            text: line.trim(),
          },
        ]
      : [],
  );
}

function helpers(lines, taken) {
  const names = new Set([...taken.join("\n").matchAll(/\b([A-Z]\w+)\s*[({]/gu)].map((m) => m[1]));
  return lines.flatMap((line, index) => {
    const declared = /^\s*(?:private\s+|fileprivate\s+)?struct\s+(\w+)/u.exec(line);
    return declared && names.has(declared[1]) ? block(lines, index) : [];
  });
}

export function findThemeViolations(source, file) {
  if (BRAND_FILES.some((brand) => file.endsWith(brand))) return [];
  const root = ROOT_FILES.some((name) => file.endsWith(name));
  const violations = [];
  source.split("\n").forEach((line, index) => {
    const rootTint = ROOT_TINT.test(line) && (root || /\brootView:/u.test(line));
    if (THEME_COLOR.test(line) || rootTint)
      violations.push({
        file,
        line: index + 1,
        code: "no-theme-color",
        text: line.trim(),
      });
  });
  return violations;
}

export function findStructureViolations(source, file) {
  const violations = [];
  const lines = source.split("\n");
  let reportedUntil = -1;
  lines.forEach((line, index) => {
    if (MEASURED_SHEET.test(line))
      violations.push({
        file,
        line: index + 1,
        code: "no-measured-sheet",
        text: line.trim(),
      });
    const opensButton =
      (BUTTON_OPEN.test(line) || BUTTON_STYLE_OPEN.test(line)) &&
      (drawsCapsule(block(lines, index)) || backsWithCapsule(helpers(lines, block(lines, index))));
    if (opensButton) reportedUntil = index + block(lines, index).length - 1;
    if (opensButton || (index > reportedUntil && drawsButtonShape(lines, index)))
      violations.push({
        file,
        line: index + 1,
        code: "no-hand-drawn-button",
        text: line.trim(),
      });
  });
  return violations;
}

export function findViolations(source, file) {
  const violations = [];
  const lines = source.split("\n");
  lines.forEach((line, index) => {
    for (const rule of RULES) {
      if (rule.pattern.test(line))
        violations.push({
          file,
          line: index + 1,
          code: rule.code,
          text: line.trim(),
        });
    }
    if (SECTION_CAPTION.test(line)) {
      const caption = closure(lines, index);
      if (/\bText\(/u.test(caption) && !CAPTION_COLOR.test(caption))
        violations.push({
          file,
          line: index + 1,
          code: "section-caption-color",
          text: line.trim(),
        });
    }
    if (GESTURE.test(line) && !GESTURE_ALTERNATIVE.test(modifierChain(lines, index)))
      violations.push({
        file,
        line: index + 1,
        code: "gesture-without-button",
        text: line.trim(),
      });
    if (
      DESTRUCTIVE_BUTTON.test(line) &&
      !DANGER_COLOR.test(modifierChain(lines, index)) &&
      !systemDrawsColor(lines, index)
    )
      violations.push({
        file,
        line: index + 1,
        code: "system-destructive-red",
        text: line.trim(),
      });
    if (EMPTY_PAGE.test(line) && RAW_TITLE.test(lines.slice(index + 1).join("\n")))
      violations.push({
        file,
        line: index + 2,
        code: "empty-page-title-cut-short",
        text: (lines[index + 1] ?? "").trim(),
      });
    if (SWIPE_ACTIONS.test(line) && !CONTEXT_MENU.test(source))
      violations.push({
        file,
        line: index + 1,
        code: "swipe-without-menu",
        text: line.trim(),
      });
  });
  return violations;
}

function luminance([red, green, blue]) {
  const channel = (value) => {
    const unit = value / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
}

function over(color, base) {
  const [red, green, blue, alpha = 1] = color;
  return [0, 1, 2].map((index) => [red, green, blue][index] * alpha + base[index] * (1 - alpha));
}

export function contrastRatio(foreground, background) {
  const [a, b] = [luminance(foreground), luminance(background)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

export function findContrastProblems(tokens, rule = TEXT_CONTRAST) {
  const problems = [];
  for (const preset of tokens.bubbleOwnerPresets ?? []) {
    for (const appearance of ["light", "dark"]) {
      const ratio = contrastRatio(
        parseColor(preset[appearance].on).slice(0, 3),
        parseColor(preset[appearance].bubble).slice(0, 3),
      );
      if (ratio < rule.minimum)
        problems.push({
          appearance,
          fg: `${preset.id}.on`,
          bg: `${preset.id}.bubble`,
          ratio,
        });
    }
  }
  for (const [appearance, palette] of Object.entries(tokens.color ?? {})) {
    const base = parseColor(palette.bg).slice(0, 3);
    const solid = (name) => over(parseColor(palette[name]), base);
    for (const [use, name] of Object.entries(tokens.colorUse ?? {})) {
      if (
        !use.startsWith("code") ||
        palette[name] === undefined ||
        palette.bubbleCode === undefined
      )
        continue;
      const ratio = contrastRatio(solid(name), solid("bubbleCode"));
      if (ratio < rule.minimum)
        problems.push({
          appearance,
          fg: `${use}(${name})`,
          bg: "bubbleCode",
          ratio,
        });
    }
    const pairs = [
      ...rule.foregrounds.flatMap((fg) => rule.backgrounds.map((bg) => [fg, bg])),
      ...rule.pairs,
    ];
    for (const [fg, bg] of pairs) {
      if (palette[fg] === undefined || palette[bg] === undefined) {
        problems.push({ appearance, fg, bg, ratio: 0, missing: true });
        continue;
      }
      const ratio = contrastRatio(solid(fg), solid(bg));
      if (ratio < rule.minimum) problems.push({ appearance, fg, bg, ratio });
    }
    for (const fg of rule.glass?.foregrounds ?? []) {
      if (palette[fg] === undefined) continue;
      for (const value of rule.glass[appearance]) {
        const page = parseColor(value).slice(0, 3);
        const ratio = contrastRatio(over(parseColor(palette[fg]), page), page);
        if (ratio < rule.minimum) problems.push({ appearance, fg, bg: `glass(${value})`, ratio });
      }
    }
    for (const [bg, value] of Object.entries(rule.systemBackgrounds?.[appearance] ?? {})) {
      const page = parseColor(value).slice(0, 3);
      for (const fg of rule.foregrounds) {
        if (palette[fg] === undefined) continue;
        const ratio = contrastRatio(over(parseColor(palette[fg]), page), page);
        if (ratio < rule.minimum) problems.push({ appearance, fg, bg, ratio });
      }
    }
  }
  return problems;
}

export function findDisabledLabelProblems(source, tokens, rule = TEXT_CONTRAST) {
  const problems = [];
  source.split("\n").forEach((line, index) => {
    if (/(?:^\s*|\)\.)foregroundStyle\(\s*(?:Color)?\.\w+\s*\)/u.test(line))
      problems.push({
        file: BUTTON_STYLE_FILE,
        line: index + 1,
        code: "label-ignores-disabled",
        text: line.trim(),
      });
    const disabled = line.match(/\bisEnabled\s*\?[^:]+:\s*Color\.(?:hm([A-Z]\w*)|primary\b)/u);
    if (!disabled) return;
    const name = disabled[1] ? disabled[1][0].toLowerCase() + disabled[1].slice(1) : "primary";
    const states = Object.entries(DISABLED_BUTTONS).flatMap(([system, { fill, labelOpacity }]) =>
      Object.entries(fill).map(([appearance, color]) => [system, labelOpacity, appearance, color]),
    );
    for (const [system, labelOpacity, appearance, fill] of states) {
      const palette = tokens.color[appearance];
      const base = parseColor(palette.bg).slice(0, 3);
      const pages = {
        ...Object.fromEntries(rule.backgrounds.map((bg) => [bg, palette[bg]])),
        ...rule.systemBackgrounds[appearance],
      };
      for (const [page, value] of Object.entries(pages)) {
        const button = over(parseColor(fill), over(parseColor(value), base));
        const [red, green, blue, alpha = 1] = parseColor(
          disabled[1] ? palette[name] : SYSTEM_PRIMARY[appearance],
        );
        const label = over([red, green, blue, alpha * labelOpacity], button);
        const ratio = contrastRatio(label, button);
        if (ratio < rule.minimum)
          problems.push({
            file: BUTTON_STYLE_FILE,
            line: index + 1,
            code: "disabled-label-contrast",
            text: `${appearance} ${name} on a disabled ${system} button over ${page} ${ratio.toFixed(2)}:1 < ${rule.minimum}:1`,
          });
      }
    }
  });
  if (!/\bisEnabled\s*\?/u.test(source))
    problems.push({
      file: BUTTON_STYLE_FILE,
      line: 0,
      code: "label-ignores-disabled",
      text: "no label color for the disabled state",
    });
  return problems;
}

export const NO_BASELINE_CODES = new Set([
  "fixed-font",
  "color-literal",
  "no-hand-drawn-button",
  "no-theme-color",
]);
export const BASELINE_ONLY_FOR = new Set(["demo", "developer-tool"]);

export function applyBaseline(problems, baseline) {
  const counted = new Map();
  for (const problem of problems) {
    const key = `${problem.file}|${problem.code}`;
    counted.set(key, (counted.get(key) ?? 0) + 1);
  }
  const allowed = new Map(baseline.map((entry) => [`${entry.file}|${entry.code}`, entry]));
  const remaining = problems.filter((problem) => {
    const entry = allowed.get(`${problem.file}|${problem.code}`);
    return !entry || counted.get(`${problem.file}|${problem.code}`) > entry.count;
  });
  const forbidden = baseline
    .filter((entry) => NO_BASELINE_CODES.has(entry.code) && !BASELINE_ONLY_FOR.has(entry.only))
    .map((entry) => ({
      file: BASELINE,
      line: 0,
      code: "baseline-not-allowed",
      text: `${entry.file} ${entry.code}: only a demo scene or a developer tool may keep this; fix the page`,
    }));
  const stale = baseline
    .filter(
      (entry) => !entry.why || (counted.get(`${entry.file}|${entry.code}`) ?? 0) < entry.count,
    )
    .map((entry) => ({
      file: BASELINE,
      line: 0,
      code: entry.why ? "baseline-stale" : "baseline-without-reason",
      text: `${entry.file} ${entry.code} allows ${entry.count}, found ${counted.get(`${entry.file}|${entry.code}`) ?? 0}`,
    }));
  return [...remaining, ...forbidden, ...stale];
}

function swiftFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).flatMap((entry) => {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) return swiftFiles(full);
    return entry.endsWith(".swift") ? [full] : [];
  });
}

export function checkDesign(root = appleRoot, repo = repositoryRoot) {
  const problems = [];
  for (const directory of PAGE_DIRECTORIES) {
    for (const file of swiftFiles(path.join(root, directory))) {
      const source = readFileSync(file, "utf8");
      const relative = path.relative(root, file);
      problems.push(...findViolations(source, relative));
      problems.push(...findSwallowedFailures(source, relative));
      problems.push(...findLooseSegments(source, relative));
      problems.push(...findWordlessFailures(source, relative));
      problems.push(...findEndlessPictures(source, relative));
      problems.push(...findReturningScrollers(source, relative));
      problems.push(...findSqueezedButtons(source, relative));
      problems.push(...findRedOnGlass(source, relative));
      problems.push(...findFadedWords(source, relative));
      problems.push(...findCutShortTimers(source, relative));
    }
  }
  for (const directory of MAIN_THREAD_DIRECTORIES) {
    for (const file of swiftFiles(path.join(root, directory))) {
      const source = readFileSync(file, "utf8");
      const relative = path.relative(root, file);
      problems.push(...findMainThreadReads(source, relative));
      problems.push(...findUncappedLoops(source, relative));
      problems.push(...findMainOnlyComparisons(source, relative));
      problems.push(...findWokenStills(source, relative));
      if (relative !== COPY_BOTH_PLATFORMS) problems.push(...findSilentCopies(source, relative));
    }
  }
  const generated = path.join(root, TOKENS_OUTPUT);
  const sizes = phoneSizes(existsSync(generated) ? readFileSync(generated, "utf8") : "");
  for (const directory of ON_THE_MAC_DIRECTORIES) {
    for (const file of swiftFiles(path.join(root, directory))) {
      problems.push(
        ...findPhoneOnTheMac(readFileSync(file, "utf8"), path.relative(root, file), sizes),
      );
    }
  }
  for (const file of swiftFiles(path.join(root, CHAT_DIRECTORY))) {
    problems.push(...findChatListRebuilds(readFileSync(file, "utf8"), path.relative(root, file)));
  }
  for (const directory of CHAT_SHELL_DIRECTORIES) {
    for (const file of swiftFiles(path.join(root, directory))) {
      problems.push(
        ...findChatAssembledElsewhere(readFileSync(file, "utf8"), path.relative(root, file)),
      );
    }
  }
  for (const directory of [...MAIN_THREAD_DIRECTORIES, "Sources/HimawariMacUI"]) {
    for (const file of swiftFiles(path.join(root, directory))) {
      problems.push(...findPasteboardWrites(readFileSync(file, "utf8"), path.relative(root, file)));
    }
  }
  for (const directory of SWITCH_DIRECTORIES) {
    for (const file of swiftFiles(path.join(root, directory))) {
      problems.push(
        ...findForgetfulSwitches(readFileSync(file, "utf8"), path.relative(root, file)),
      );
    }
  }
  for (const directory of FONT_DIRECTORIES) {
    for (const file of swiftFiles(path.join(root, directory))) {
      problems.push(...findFontViolations(readFileSync(file, "utf8"), path.relative(root, file)));
    }
  }
  for (const directory of THEME_DIRECTORIES) {
    for (const file of swiftFiles(path.join(root, directory))) {
      const source = readFileSync(file, "utf8");
      const relative = path.relative(root, file);
      problems.push(...findThemeViolations(source, relative));
      problems.push(...findSqueezedTiles(source, relative));
      problems.push(...findStructureViolations(source, relative));
    }
  }
  for (const directory of DRILL_IN_DIRECTORIES) {
    for (const file of swiftFiles(path.join(root, directory))) {
      problems.push(
        ...findDrillInViolations(readFileSync(file, "utf8"), path.relative(root, file)),
      );
    }
  }
  for (const directory of PAGE_SKELETON_DIRECTORIES) {
    for (const file of swiftFiles(path.join(root, directory))) {
      problems.push(
        ...findPageSkeletonViolations(readFileSync(file, "utf8"), path.relative(root, file)),
      );
    }
  }
  for (const directory of EMPTY_STATE_DIRECTORIES) {
    for (const file of swiftFiles(path.join(root, directory))) {
      problems.push(
        ...findEmptyStateViolations(readFileSync(file, "utf8"), path.relative(root, file)),
      );
    }
  }
  for (const directory of PRONOUN_DIRECTORIES) {
    for (const file of pronounFiles(path.join(root, directory))) {
      problems.push(
        ...findPronounViolations(readFileSync(file, "utf8"), path.relative(root, file)),
      );
    }
  }
  const web = path.join(root, WEB_DIRECTORY);
  for (const file of webFiles(web)) {
    if (path.relative(root, file) === CSS_OUTPUT) continue;
    problems.push(...findWebViolations(readFileSync(file, "utf8"), path.relative(root, file)));
  }
  const baselineFile = path.join(root, BASELINE);
  const baseline = existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, "utf8")) : [];
  const swiftProblems = applyBaseline(problems.splice(0), baseline);
  problems.push(...swiftProblems);
  const project = path.join(root, PROJECT_FILE);
  if (existsSync(project)) problems.push(...findAppsWithoutAccent(readFileSync(project, "utf8")));
  const tokens = path.join(repo, TOKENS_SOURCE);
  const output = path.join(root, TOKENS_OUTPUT);
  let tokensChecked = false;
  if (existsSync(tokens)) {
    tokensChecked = true;
    const source = JSON.parse(readFileSync(tokens, "utf8"));
    const onMac = source.onMac
      ? findContrastProblems(tokensOnMac(source)).map((low) => ({ ...low, on: "Mac " }))
      : [];
    for (const low of [...findContrastProblems(source), ...onMac])
      problems.push({
        file: TOKENS_SOURCE,
        line: 0,
        code: low.missing ? "contrast-token-missing" : "text-contrast",
        text: `${low.on ?? ""}${low.appearance} ${low.fg} on ${low.bg} ${low.ratio.toFixed(2)}:1 < ${TEXT_CONTRAST.minimum}:1`,
      });
    const buttons = path.join(root, BUTTON_STYLE_FILE);
    if (existsSync(buttons))
      problems.push(...findDisabledLabelProblems(readFileSync(buttons, "utf8"), source));
    const expected = generate(source);
    const actual = existsSync(output) ? readFileSync(output, "utf8") : "";
    if (expected !== actual)
      problems.push({
        file: TOKENS_OUTPUT,
        line: 0,
        code: "tokens-stale",
        text: TOKENS_SOURCE,
      });
    const accent = path.join(root, ACCENT_OUTPUT);
    if (generateAccentColor(source) !== (existsSync(accent) ? readFileSync(accent, "utf8") : ""))
      problems.push({ file: ACCENT_OUTPUT, line: 0, code: "tokens-stale", text: TOKENS_SOURCE });
    if (existsSync(web)) {
      const parsed = JSON.parse(readFileSync(tokens, "utf8"));
      const css = path.join(root, CSS_OUTPUT);
      if (generateCss(parsed) !== (existsSync(css) ? readFileSync(css, "utf8") : ""))
        problems.push({
          file: CSS_OUTPUT,
          line: 0,
          code: "tokens-stale",
          text: TOKENS_SOURCE,
        });
    }
  }
  return { problems, tokensChecked };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { problems, tokensChecked } = checkDesign();
  for (const problem of problems) {
    process.stdout.write(
      `APPLE_DESIGN_VIOLATION ${problem.code} ${problem.file}:${problem.line} ${problem.text}\n`,
    );
  }
  if (problems.length) {
    process.stdout.write(
      'APPLE_DESIGN_FAILED page code must follow docs/ui-ux-design-guide.md#apple-clients: DesignTokens for colors and sizes, system buttons and navigation, Dynamic Type fonts, an accessible alternative for every gesture; regenerate tokens with clients/apple/scripts/make-design-tokens.mjs. no-theme-color: there is no theme color (ADR 0352), use Color.hmText for buttons and links, the default system Toggle, Button(role: .destructive) with .foregroundStyle(Color.hmDanger) for delete on a page (system red is only 3.57:1 on white), and set no .tint at the app root (the accent comes from AccentColor.colorset); app-without-accent: every app target sets ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME = AccentColor, without it filled buttons turn the system blue; no-measured-sheet: push a scrolling page instead of a sheet sized to its content, which cuts long text off; no-hand-drawn-button: use .buttonStyle(.glass), .prominentButton(), .bordered, a toolbar Button(role: .close) or a List row instead of drawing a Capsule or Circle behind a button or a tap-sized label; label-ignores-disabled, disabled-label-contrast: the system swaps the fill of a disabled button for a grey one (secondarySystemFill), so a label color in ProminentButton.swift must change with isEnabled and still reach 4.5:1 on that grey (I-261223-2jsi); prominent-button: write .prominentButton() (.glass, .bordered, .secondary or .secondaryOn(fill)) instead of .buttonStyle(.glassProminent/.borderedProminent), so every filled button sets a label color that reads on its fill; menu-row-opens-only-on-its-words: Menu("words") in a list row opens only where the words are, so write Button(title) { choosing = true } with .confirmationDialog, or give the Menu a label that fills the row; drill-in-button: a row that opens the next page is NavigationLink(value:), which draws the system disclosure arrow; page-skeleton: every page under the main screen (ADR 0385) is GroupedPage(title) { Section { ... } } from HimawariDesign, which owns the list style, page color, row height and spacing, so do not write List, Form, ScrollView, .listStyle, a card or a minimum row height in the page; blind-pop: path.leave(page) closes only the page that asked, path.removeLast() closes whatever is on top by then or crashes on an empty path; empty-page-title-cut-short: the system keeps the title of an empty page on one line, so at the largest text size it ends in …, use UnavailableState(title, systemImage:) or Label(wholeTitle:systemImage:) from HimawariDesign; empty-before-loaded: say there is nothing only after the phase of the store is loaded, show ProgressView while loading and LoadFailedState when it failed; segments-outside-section: put a segmented Picker in its own Section { ... }, loose in the page it shares a group with rows that come and go, and on iOS 27 the first tap on it is lost (I-270101-w9zf); closes-on-failure: do { try await …; close() } catch { show why }, try? await followed by close() hides that nothing was sent; main-thread-read: reading a whole file, shrinking a picture or decoding one from base64 freezes the screen, do it in an @concurrent func or Task.detached and show ProgressView meanwhile (an answer of the server is read with gateway.snapshot(…, as:) or gateway.read(…, decode:), which decode off the main thread); switch-forgets-tap: ServerSwitch(isOn:change:) shows what was tapped until the server answers and goes back when it failed, a Toggle with its own Binding jumps back first; chat-assembled-elsewhere: iPhone and Mac share one chat page, MainChat in RootView.swift, so what is added there works on both; a second ChatView(...) in a shell misses it and the owner cannot approve or take over (I-261130-verc), so use MainChat with its own MainChatDoors; copies-by-hand: SystemCopy.write(text) copies on both iPhone and Mac, a pasteboard write behind #if os(iOS) said Copied on the Mac and copied nothing; phone-sheet-on-mac: a Mac window has no page that rises from below (ADR 0394), open it in the right inspector or push it inside its own column with PaneStack, and give a shared sheet its height with .sheetHeights([...]); mascot-over-words: on a Mac the sunflower stands in the title bar of the window, which no message can scroll under (Mac/ChatToolbar.swift, I-261230-q5js), drawn anywhere else in the chat it covers a table or an answer; phone-size-on-mac: a size meant for a finger looks oversized next to a mouse, read DesignTokens.Mac or give the token an onMac value in tokens.json; silent-copy: say that it was copied (toast, copied label or Haptics .copied); only-a-buzz: a failure that only vibrates looks like nothing happened, say why next to .taskFailed; cut-short-timer: doing it again restarts .task(id:), and the old round wakes up at once and hides what the new round just showed, so guard !Task.isCancelled right after the sleep; uncapped-loop: on a 120 Hz iPhone a bare .animation redraws twice as often as before, use TimelineView(.looping) or give a minimumInterval; wakes-stills: a view that sets \\.stillFrames keeps the stillness it was given (covered || stillFrames), otherwise what is inside starts moving again and no screenshot of it ever settles; keeps-every-picture: a dictionary of pictures grows until the system kills the app, keep them in ImageMemory; scroller-comes-back: on a Mac with a mouse .hidden still shows a scroller that takes width, and lazy rows measured again at the new width make it come and go until AppKit crashes the app, so write .scrollIndicators(.never) next to LazyVStack or LazyVGrid, or keep the scroller and put the rows of a Mac page in SteadyScroll; squeezed-buttons: two wide buttons side by side leave half a row each, so at the largest text sizes their words stand one letter per line; use ButtonPair { main } other: { other } from HimawariDesign, which puts them one above the other there; danger-on-glass: dark glass is lighter than any page, so Color.hmDanger drops to about 2.7:1 on it, and the grey fill of .bordered is darker than a light page (4.33:1); use Color.hmDangerOnGlass for red words and icons on .buttonStyle(.glass), .buttonStyle(.bordered) and .glassEffect; faded-words: words faded with staleOpacity fall below 2:1, so a control that cannot be pressed yet uses Color.hmMuted instead; squeezed-tile: FileTypeTile keeps its own size, so a smaller .frame only makes it spill over what is around it, draw Icon(FileType.icon(forName:)) where a small one is needed; chat-list-rebuilt: the page around the chat list redraws on every key, so rows are built only inside ChatTranscript, which is followed by .equatable(), and closures the rows need go in through TranscriptDoors, because a new closure in .environment above the list redraws every bubble; compared-on-main-only: SwiftUI also looks for == off the main thread, where a @MainActor Equatable view does not count as Equatable, so in some launches .equatable() skips nothing and the whole page is rebuilt with the chat under it (I-261223-lpfk), so write View, Equatable with nonisolated static func == and nonisolated let for what it compares; fixed-font, color-literal, no-hand-drawn-button and no-theme-color can only be kept in the baseline for a demo scene or a developer tool ("only": "demo" or "developer-tool")\n',
    );
    process.exit(1);
  }
  process.stdout.write(
    `APPLE_DESIGN_PASSED tokens=${tokensChecked ? "checked" : "source-not-in-repo"}\n`,
  );
}
