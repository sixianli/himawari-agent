import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIRECTORIES = ["Sources", "App", "Tests"];
const TYPE = /\b(struct|class|actor|enum|protocol|extension)\s+([A-Z][\w.]*)/gu;
const GIVEN_BY_SWIFT = new Set([
  "rawValue",
  "from",
  "allCases",
  "self",
  "init",
  "Type",
  "none",
  "some",
  "RawValue",
  "AllCases",
  "ID",
  "main",
]);
const PHONE_ONLY = new Set(["UIKit", "ActivityKit", "HealthKit", "WatchConnectivity"]);
const MAC_ONLY = new Set(["AppKit", "Cocoa", "Sparkle"]);
const REGEX_LITERAL = /^\/(?![\s/*])(?:\\.|[^\\/\n])+\//u;
const FENCED_REGEX_LITERAL = /^(#+)\/[\s\S]*?\/\1/u;
const PLATFORMS = ["iOS", "macOS"];
const FILLED_IN_BY_SWIFTUI =
  /@(?:Environment|EnvironmentObject|FocusState|GestureState|AppStorage|SceneStorage|Namespace|ScaledMetric|AccessibilityFocusState|PhysicalMetric)\b/u;

function swiftFiles(directory, found = []) {
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) swiftFiles(full, found);
    else if (name.endsWith(".swift")) found.push(full);
  }
  return found;
}

export function codeOnly(source) {
  const out = [];
  const blank = (text) => out.push(text.replace(/[^\n]/gu, " "));
  const readString = (start, hashes, quote) => {
    const close = quote + "#".repeat(hashes);
    const interpolation = `\\${"#".repeat(hashes)}(`;
    let index = start;
    while (index < source.length) {
      if (source.startsWith(close, index)) {
        out.push('"'.padEnd(close.length, " "));
        return index + close.length;
      }
      if (source.startsWith(interpolation, index)) {
        blank(interpolation.slice(0, -1));
        out.push("(");
        index = readCode(index + interpolation.length, true);
        continue;
      }
      if (hashes === 0 && source[index] === "\\") {
        blank(source.slice(index, index + 2));
        index += 2;
        continue;
      }
      blank(source[index]);
      index += 1;
    }
    return index;
  };
  const readCode = (start, inside) => {
    let index = start;
    let depth = 0;
    while (index < source.length) {
      if (source.startsWith("//", index)) {
        const end = source.indexOf("\n", index);
        const stop = end < 0 ? source.length : end;
        blank(source.slice(index, stop));
        index = stop;
        continue;
      }
      if (source.startsWith("/*", index)) {
        const end = source.indexOf("*/", index);
        const stop = end < 0 ? source.length : end + 2;
        blank(source.slice(index, stop));
        index = stop;
        continue;
      }
      const fenced = FENCED_REGEX_LITERAL.exec(source.slice(index, index + 2000));
      if (fenced) {
        blank(fenced[0]);
        index += fenced[0].length;
        continue;
      }
      const pattern = REGEX_LITERAL.exec(source.slice(index, index + 2000));
      if (pattern && /[(,=:[!&|{;]\s*$/u.test(source.slice(Math.max(0, index - 40), index))) {
        blank(pattern[0]);
        index += pattern[0].length;
        continue;
      }
      const opening = /^(#*)("""|")/u.exec(source.slice(index, index + 12));
      if (opening) {
        out.push('"'.padStart(opening[0].length, " "));
        index = readString(index + opening[0].length, opening[1].length, opening[2]);
        continue;
      }
      if (inside && source[index] === "(") depth += 1;
      if (inside && source[index] === ")") {
        if (depth === 0) {
          out.push(")");
          return index + 1;
        }
        depth -= 1;
      }
      out.push(source[index]);
      index += 1;
    }
    return index;
  };
  readCode(0, false);
  return out.join("");
}

function holds(condition, platform, debug) {
  const words = condition
    .replace(/\bDEBUG\b/gu, String(debug))
    .replace(/\bos\((\w+)\)/gu, (_, name) => String(name === platform))
    .replace(/\btargetEnvironment\(\w+\)/gu, "false")
    .replace(/\bcanImport\((\w+)\)/gu, (_, name) =>
      String(!(platform === "iOS" ? MAC_ONLY : PHONE_ONLY).has(name)),
    )
    .replace(/\b(?!true\b|false\b)\w+(?:\([^)]*\))?/gu, "true");
  const either = (text) => text.split("||").some((part) => part.split("&&").every(single));
  const single = (text) => {
    const value = text.replace(/[()\s]/gu, "");
    return value.startsWith("!") ? value.slice(1) === "false" : value === "true";
  };
  return either(words);
}

export function codeOn(platform, code, { debug = true } = {}) {
  const open = [];
  return code
    .split("\n")
    .map((line) => {
      const directive = /^\s*#(if|elseif|else|endif)\b(.*)$/u.exec(line);
      if (!directive) return open.every(({ taken }) => taken) ? line : "";
      const [, word, condition] = directive;
      if (word === "if") {
        const taken = holds(condition, platform, debug);
        open.push({ taken, done: taken });
      } else if (word === "endif") open.pop();
      else {
        const level = open.at(-1);
        level.taken = !level.done && (word === "else" || holds(condition, platform, debug));
        level.done ||= level.taken;
      }
      return "";
    })
    .join("\n");
}

function matching(code, open) {
  let depth = 0;
  for (let index = open; index < code.length; index += 1) {
    if ("([{".includes(code[index])) depth += 1;
    else if (")]}".includes(code[index])) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return code.length;
}

function topLevelParts(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if ("([{".includes(text[index])) depth += 1;
    else if (")]}".includes(text[index])) depth -= 1;
    else if (text[index] === "," && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function splitGenericSafe(text) {
  const parts = [];
  let carried = "";
  for (const part of topLevelParts(text)) {
    carried = carried ? `${carried}, ${part}` : part;
    const opens = (carried.match(/</gu) ?? []).length;
    const closes = (carried.replace(/->/gu, "").match(/>/gu) ?? []).length;
    if (opens > closes) continue;
    parts.push(carried);
    carried = "";
  }
  if (carried) parts.push(carried);
  return parts;
}

function parameters(text) {
  return splitGenericSafe(text).map((part) => {
    const named = /^(?:@\w+(?:\([^)]*\))?\s+)*(`?\w+`?)(?:\s+`?\w+`?)?\s*:/u.exec(part);
    const label = named?.[1].replaceAll("`", "") ?? "_";
    const afterColon = part.slice(named?.[0].length ?? 0);
    const variadic = /\.\.\.\s*$/u.test(part);
    return {
      label,
      variadic,
      optional: variadic || /(?<![=!<>])=(?!=)/u.test(afterColon.replace(/\([^()]*\)/gu, "")),
    };
  });
}

function bodyAtDepthOne(body) {
  let depth = 0;
  let out = "";
  for (const char of body) {
    if (char === "}") depth -= 1;
    out += depth === 0 || char === "\n" || (char === "{" && depth === 0) ? char : " ";
    if (char === "{") depth += 1;
    if (char === "}" && depth === 0) out = `${out.slice(0, -1)}}`;
  }
  return out;
}

const STORED =
  /^[ \t]*((?:@\w+(?:\([^)\n]*\))?\s+)*)((?:(?:public|private|fileprivate|internal|package|static|class|final|lazy|weak|unowned|nonisolated|override|private\(set\)|fileprivate\(set\)|public\(set\)|internal\(set\)|unowned\(\w+\)|nonisolated\(unsafe\))\s+)*)(var|let)\s+([^\n]*)/gmu;

function memberwise(shallow) {
  const list = [];
  for (const [, attributes, modifiers, kind, rest] of shallow
    .replaceAll(";", "\n")
    .matchAll(STORED)) {
    if (/\b(?:static|class|lazy)\b/u.test(modifiers)) continue;
    if (FILLED_IN_BY_SWIFTUI.test(attributes)) continue;
    const computed = /^[^=]*\{/u.test(rest) && !/\b(?:willSet|didSet)\b/u.test(rest);
    if (computed) continue;
    for (const part of splitGenericSafe(rest)) {
      const label = /^`?(\w+)/u.exec(part)?.[1];
      if (!label) continue;
      const given = /(?<![=!<>])=(?!=)/u.test(part);
      if (kind === "let" && given) continue;
      const optional = given || (kind === "var" && /\?\s*(?:\{.*)?$/u.test(part));
      const hidden = /\bprivate\b|\bfileprivate\b/u.test(modifiers.replace(/\w+\(set\)/gu, ""));
      if (hidden && (optional || attributes.trim())) continue;
      list.push({ label, optional });
    }
  }
  return list;
}

const STATIC_MEMBER = /\b(?:static|class)\s+(?:\w+(?:\(\w+\))?\s+)*?(?:var|let|func)\s+`?(\w+)/gu;
const NESTED_TYPE = /\b(?:struct|class|actor|enum|typealias|associatedtype)\s+(\w+)/gu;
const DECLARES_IT =
  /\b(?:struct|class|enum|actor|extension|protocol|func|case|typealias|macro)\s+$/u;
const BARE_NAME =
  /(?<![.\w$@#`\\])(?<!@convention\()\$?([a-z]\w*)\b(?!`)(?!\s*:(?!:))(?!\s+`?\w+`?\s*:)/gu;

const SHOWN_TO_OTHER_MODULES = /\b(?:public|open|package)\b(?!\()/u;
const STATIC_OR_NESTED =
  /^[ \t]*((?:@\w+(?:\([^)\n]*\))?\s+|\w+(?:\(\w+\))?[ \t]+)*?)(?:(?:static|class)[ \t]+((?:\w+(?:\(\w+\))?[ \t]+)*?)(?:var|let|func)|struct|class|actor|enum|typealias)[ \t]+`?(\w+)/gmu;

function hiddenFromOtherModules(shallow) {
  const hidden = new Set();
  const shown = new Set();
  for (const [, before, after = "", name] of shallow.matchAll(STATIC_OR_NESTED))
    (SHOWN_TO_OTHER_MODULES.test(`${before} ${after}`) ? shown : hidden).add(name);
  for (const name of shown) hidden.delete(name);
  return hidden;
}

function enumCases(shallow) {
  return [...shallow.matchAll(/^[ \t]*(?:indirect\s+)?case\s+(.*)$/gmu)].flatMap(([, list]) =>
    topLevelParts(list).map((part) => /^`?(\w+)/u.exec(part)?.[1]),
  );
}

function casePayloads(body, shallow) {
  const payloads = new Map();
  for (const line of shallow.matchAll(/^[ \t]*(?:indirect\s+)?case\s+/gmu)) {
    let cursor = line.index + line[0].length;
    for (;;) {
      const named = /^\s*`?(\w+)`?\s*(\()?/u.exec(body.slice(cursor));
      if (!named) break;
      cursor += named[0].length;
      let count = 0;
      if (named[2]) {
        const close = matching(body, cursor - 1);
        count = splitGenericSafe(body.slice(cursor, close)).length;
        cursor = close + 1;
      }
      payloads.set(named[1], new Set([...(payloads.get(named[1]) ?? []), count]));
      const next = /^\s*,/u.exec(body.slice(cursor));
      if (!next) break;
      cursor += next[0].length;
    }
  }
  return payloads;
}

function namesDeclaredIn(shallow) {
  const names = new Set(enumCases(shallow));
  for (const [, list] of shallow.matchAll(/\b(?:let|var|func)\s+([^\n{=(:]*)/gu)) {
    for (const word of list.match(/\w+/gu) ?? []) names.add(word);
  }
  return names;
}

function depthAt(code, index) {
  let depth = 0;
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (code[cursor] === "{") depth += 1;
    else if (code[cursor] === "}") depth -= 1;
  }
  return depth;
}

const moduleOf = (file) => file.split("/").slice(0, 2).join("/");

function typeBodies(code) {
  const bodies = [];
  for (const match of code.matchAll(TYPE)) {
    if (/[.\w@]/u.test(code[match.index - 1] ?? "")) continue;
    const open = code.indexOf("{", match.index + match[0].length);
    if (open < 0) continue;
    const heading = code.slice(match.index + match[0].length, open);
    if (/[;}]/u.test(heading)) continue;
    bodies.push({
      kind: match[1],
      name: match[2].split(".").at(-1),
      heading,
      start: match.index,
      open,
      end: matching(code, open),
    });
  }
  return bodies;
}

function describe(files) {
  const types = new Map();
  for (const { file, code } of files) {
    const bodies = typeBodies(code);
    for (const { kind, name, heading, start, open, end } of bodies) {
      const body = code.slice(open + 1, end);
      const shallow = bodyAtDepthOne(body);
      const lineBefore = (text, index) => text.slice(text.lastIndexOf("\n", index) + 1, index);
      const extendsForAll =
        kind === "extension" && SHOWN_TO_OTHER_MODULES.test(lineBefore(code, start));
      const inits = [];
      const shownInits = new Set();
      for (const init of shallow.matchAll(/(?<![\w.])init[?!]?\s*(?:<[^>(]*>)?\s*\(/gu)) {
        const opening = init.index + init[0].length - 1;
        const written = parameters(body.slice(opening + 1, matching(body, opening)));
        inits.push(written);
        if (extendsForAll || SHOWN_TO_OTHER_MODULES.test(lineBefore(shallow, init.index)))
          shownInits.add(written);
      }
      if (kind === "struct" && inits.length === 0) inits.push(memberwise(shallow));
      const conformances = heading.replace(/<[^>]*>/gu, "").split(/\bwhere\b/u)[0];
      const parents = conformances.match(/[A-Z]\w*/gu) ?? [];
      if (kind === "class" || kind === "actor") {
        const givenBySwift = [];
        inits.push(givenBySwift);
        if (kind === "class" && parents.length > 0) shownInits.add(givenBySwift);
      }
      const members = new Set();
      for (const [, member] of shallow.matchAll(STATIC_MEMBER)) members.add(member);
      for (const [, nested] of shallow.matchAll(NESTED_TYPE)) members.add(nested);
      for (const member of enumCases(shallow)) members.add(member);
      const parts = types.get(name) ?? [];
      types.set(name, parts);
      parts.push({
        kind,
        file,
        nested: depthAt(code, start) > 0,
        owner: bodies.findLast((outer) => outer.open < start && end < outer.end)?.name,
        inits,
        hiddenInits: new Set(inits.filter((init) => !shownInits.has(init))),
        members,
        hidden: extendsForAll ? new Set() : hiddenFromOtherModules(shallow),
        payloads: kind === "enum" ? casePayloads(body, shallow) : new Map(),
        names: namesDeclaredIn(shallow),
        parents,
      });
    }
  }
  return types;
}

function resolve(types, name, file) {
  const parts = types.get(name) ?? [];
  const declares = ({ kind }) => kind !== "extension";
  const visible = parts.filter((part) => declares(part) && (!part.nested || part.file === file));
  if (visible.length === 0) return null;
  const inThisFile = visible.filter((part) => part.file === file);
  const inThisModule = visible.filter((part) => moduleOf(part.file) === moduleOf(file));
  const declared = [inThisFile, inThisModule, visible].find((list) => list.length > 0);
  const modules = new Set(declared.map((part) => moduleOf(part.file)));
  const otherOwners = new Set(
    visible.map((part) => moduleOf(part.file)).filter((module) => !modules.has(module)),
  );
  const extensions = parts.filter(
    (part) => !declares(part) && !otherOwners.has(moduleOf(part.file)),
  );
  const all = [...declared, ...extensions];
  const namesakes = parts.filter((part) => otherOwners.has(moduleOf(part.file)));
  return {
    membersOfNamesakes: new Set(namesakes.flatMap(({ members }) => [...members])),
    kinds: new Set(declared.map(({ kind }) => kind)),
    inits: all.flatMap(({ inits }) => inits),
    hiddenInits: new Map(
      all.flatMap(({ file, hiddenInits }) =>
        [...hiddenInits].map((init) => [init, moduleOf(file)]),
      ),
    ),
    members: new Set(all.flatMap(({ members }) => [...members])),
    payloads: all.map(({ payloads }) => payloads),
    names: new Set(all.flatMap(({ names }) => [...names])),
    parents: new Set(all.flatMap(({ parents }) => parents)),
  };
}

function inheritsUnseen(types, name, file, seen = new Set()) {
  if (seen.has(name)) return false;
  seen.add(name);
  const type = resolve(types, name, file);
  if (!type) return true;
  return (
    type.kinds.has("class") &&
    [...type.parents].some((parent) => inheritsUnseen(types, parent, file, seen))
  );
}

function fits(call, init) {
  const accepted = new Set(init.map(({ label }) => label));
  if (call.labels.some((label) => !accepted.has(label))) return false;
  const missing = init.filter(({ label, optional }) => !optional && !call.labels.includes(label));
  const unlabelled = init.filter(({ label }) => label === "_").length;
  const takesAnyNumber = init.some(({ variadic }) => variadic);
  if (!takesAnyNumber && call.labels.filter((label) => label === "_").length > unlabelled)
    return false;
  return missing.length <= call.trailing;
}

function trailingClosures(code, from) {
  let cursor = from;
  let count = 0;
  for (;;) {
    const next = /^\s*(?:\w+:\s*)?\{/u.exec(code.slice(cursor, cursor + 200));
    if (!next || (count === 0 && /^\s*\w+:/u.test(next[0]))) return count;
    cursor = matching(code, cursor + next[0].length - 1) + 1;
    count += 1;
  }
}

const SWIFT_KEYWORDS = new Set(
  "if else for in while repeat switch case default let var func return guard where self super init deinit true false nil try await async throws rethrows some any as is import struct class enum extension protocol static private public internal fileprivate final override mutating nonmutating lazy weak unowned break continue fallthrough defer do catch throw inout get set willSet didSet operator associatedtype typealias subscript convenience required indirect open nonisolated isolated actor consuming borrowing package macro each unavailable available sending newValue oldValue error unchecked escaping autoclosure Sendable of".split(
    " ",
  ),
);

const GLOBAL_IN_SWIFT = new Set(
  "abs assert ceil dump fatalError floor free malloc max memcpy min numericCast pow precondition print repeatElement round sequence sqrt stride swap type zip".split(
    " ",
  ),
);

function boundNames(code) {
  const names = new Set();
  const add = (text) => {
    for (const name of text.match(/[A-Za-z_]\w*/gu) ?? []) names.add(name);
  };
  for (const [, name] of code.matchAll(/\b(?:let|var)\s+`?(\w+)/gu)) names.add(name);
  for (const [, list] of code.matchAll(/\b(?:let|var)\s+(\([^)]*\)|\w+(?:\s*,\s*\w+)+)/gu))
    add(list);
  for (const [, name] of code.matchAll(/,\s*`?(\w+)`?\s*=(?!=)/gu)) names.add(name);
  for (const [, name] of code.matchAll(/,\s*`?(\w+)`?\s*:[^,=\n]*=(?!=)/gu)) names.add(name);
  for (const [, pattern] of code.matchAll(/\b(?:case|catch)\s+(?:let|var)\s+([^\n{=]*)/gu))
    add(pattern);
  for (const [text] of code.matchAll(/\b(?:let|var)\b[^\n{=]*/gu)) {
    for (const [, name] of text.matchAll(/(?:^|,)\s*(?:(?:let|var)\s+)?(\w+)\s*:/gu))
      names.add(name);
  }
  for (const [, name] of code.matchAll(/\b(?:func|subscript|typealias|macro)\s+`?(\w+)/gu))
    names.add(name);
  for (const [, list] of code.matchAll(
    /\bfor\s+(?:try\s+)?(?:await\s+)?(?:case\s+)?(\([^)]*\)|\w+)/gu,
  ))
    add(list);
  for (const match of code.matchAll(
    /\b(?:func\s+[^\s(<]+\s*(?:<[^>]*>)?|init[?!]?\s*(?:<[^>]*>)?|subscript)\s*\(/gu,
  )) {
    const open = match.index + match[0].length - 1;
    for (const [, name] of code.slice(open + 1, matching(code, open)).matchAll(/(\w+)\s*:/gu))
      names.add(name);
  }
  for (const [, list] of code.matchAll(
    /\{\s*(?:@\w+\s+)*(?:\[[^\]]*\]\s*)?(\([^)]*\)|[\w\s,$]+?)(?:\s*(?:async|throws))*(?:\s*->\s*[^\n]*?)?\s+in\b/gu,
  ))
    add(list);
  for (const [, list] of code.matchAll(/\{\s*(?:@\w+\s+)*\[([^\]]*)\]/gu)) add(list);
  for (const match of code.matchAll(/\{\s*(?:@\w+\s+)*(?:\[[^\]]*\]\s*)?\(/gu)) {
    const open = match.index + match[0].length - 1;
    const close = matching(code, open);
    if (
      /^\s*(?:(?:async|throws)\s*)*(?:->[^\n]*?)?\s*\bin\b/u.test(
        code.slice(close + 1, close + 200),
      )
    )
      add(code.slice(open, close));
  }
  for (const [, list] of code.matchAll(/\bcase\s+(?:let|var)\s+[\w.]*\(([^)]*)\)/gu)) add(list);
  return names;
}

const MEMBER = /\b(let|var|func)(\s+)([^\n{=(:<]*)/gu;

function membersHidden(code) {
  const chars = [...code];
  for (const { open, end } of typeBodies(code)) {
    for (const match of bodyAtDepthOne(code.slice(open + 1, end)).matchAll(MEMBER)) {
      const from = open + 1 + match.index + match[1].length + match[2].length;
      for (let index = from; index < from + match[3].length; index += 1)
        if (/\w/u.test(chars[index])) chars[index] = "_";
    }
  }
  return chars.join("");
}

const MATCHES_A_CASE = /(?<![\w.)\]?])([A-Z]\w*)?\.(\w+)\(/gu;
const IN_A_PATTERN = /\b(?:case|catch)\b(?:(?!\bwhere\b)[^\n:{}=])*$/u;

function wrongPatterns({ file, code }, types) {
  const renamed = renamedIn(code);
  const everyEnum = [...types.values()].flat().map(({ payloads }) => payloads);
  const problems = [];
  for (const match of code.matchAll(MATCHES_A_CASE)) {
    const [, owner, name] = match;
    const lineStart = code.lastIndexOf("\n", match.index) + 1;
    if (!IN_A_PATTERN.test(code.slice(lineStart, match.index))) continue;
    if (owner && renamed.has(owner)) continue;
    const enums = owner ? (resolve(types, owner, file)?.payloads ?? []) : everyEnum;
    const declared = new Set(enums.flatMap((payloads) => [...(payloads.get(name) ?? [])]));
    const open = match.index + match[0].length - 1;
    const written = topLevelParts(code.slice(open + 1, matching(code, open))).length;
    if (declared.size === 0 || written < 2 || declared.has(written)) continue;
    problems.push({
      index: match.index,
      kind: "pattern",
      text: `${owner ?? ""}.${name}(${Array.from({ length: written }, () => "_").join(", ")})`,
    });
  }
  return problems;
}

const NAMES_ADDED =
  /^\+[ \t]*(?:(?:@\w+(?:\([^)]*\))?|\w+(?:\(set\))?)\s+)*?(?:func|var)\s+`?([a-z]\w*)/gmu;

function namesOutOfScope({ file, code }, types, { everyone, globals }) {
  const local = boundNames(membersHidden(code));
  const reachable = [];
  const beyondOurCode = [...code.matchAll(/\bextension\s+\[[^{]*\{/gu)].map((match) => {
    const open = match.index + match[0].length - 1;
    return [open, matching(code, open)];
  });
  for (const { name, heading, open, end } of typeBodies(code)) {
    if (inheritsUnseen(types, name, file)) beyondOurCode.push([open, end]);
    const known = new Set();
    reachable.push({ open, end, known });
    for (const near of [name, ...(heading.match(/[A-Z]\w*/gu) ?? [])]) {
      const type = resolve(types, near, file);
      for (const reached of [near, ...(type?.parents ?? [])]) {
        for (const member of resolve(types, reached, file)?.names ?? []) known.add(member);
      }
      for (const part of types.get(near) ?? []) for (const member of part.names) known.add(member);
    }
  }
  const problems = [];
  for (const match of code.matchAll(BARE_NAME)) {
    const name = match[1];
    if (
      !everyone.has(name) ||
      SWIFT_KEYWORDS.has(name) ||
      GLOBAL_IN_SWIFT.has(name) ||
      local.has(name) ||
      globals.has(name)
    )
      continue;
    if (
      reachable.some(
        ({ open, end, known }) => match.index > open && match.index < end && known.has(name),
      )
    )
      continue;
    if (beyondOurCode.some(([start, end]) => match.index > start && match.index < end)) continue;
    problems.push({ index: match.index, kind: "scope", text: name });
  }
  return problems;
}

function renamedIn(code) {
  return new Set(
    [...code.matchAll(/\b(?:typealias|associatedtype)\s+(\w+)/gu)].map(([, name]) => name),
  );
}

function modulesSeenFrom({ file, code }) {
  const opened = new Set(
    [...code.matchAll(/@testable\s+import\s+(\w+)/gu)].map(([, name]) => name),
  );
  return (module) => module === moduleOf(file) || opened.has(path.basename(module));
}

function wrongCalls({ file, code }, types) {
  const renamed = renamedIn(code);
  const seesInto = modulesSeenFrom({ file, code });
  const problems = [];
  const bodies = typeBodies(code);
  for (const match of code.matchAll(
    /(?<![\w@.])(?:([A-Z]\w*)(?:<[^>()\n]*>)?|self\s*\.\s*init)\(/gu,
  )) {
    const name =
      match[1] ?? bodies.findLast(({ open, end }) => open < match.index && match.index < end)?.name;
    const type = renamed.has(name) ? null : resolve(types, name, file);
    if (!type || type.kinds.has("enum") || type.kinds.has("protocol")) continue;
    if (DECLARES_IT.test(code.slice(Math.max(0, match.index - 24), match.index))) continue;
    const open = match.index + match[0].length - 1;
    const close = matching(code, open);
    const labels = topLevelParts(code.slice(open + 1, close)).map(
      (part) => /^`?(\w+)`?\s*:(?!:)/u.exec(part)?.[1] ?? "_",
    );
    if (labels.some((label) => GIVEN_BY_SWIFT.has(label))) continue;
    if (inheritsUnseen(types, name, file) && type.inits.every((init) => init.length === 0))
      continue;
    const inherited = [...type.parents].flatMap(
      (parent) => resolve(types, parent, file)?.inits ?? [],
    );
    const call = { labels, trailing: trailingClosures(code, close + 1) };
    const fitting = [...type.inits, ...inherited].filter((init) => fits(call, init));
    const outOfSight = (init) =>
      type.hiddenInits.has(init) && !seesInto(type.hiddenInits.get(init));
    if (fitting.length > 0 && !fitting.every(outOfSight)) continue;
    problems.push({
      index: match.index,
      kind: fitting.length > 0 ? "hidden" : "call",
      text: `${match[1] ? name : `${name}.self.init`}(${labels.map((label) => `${label}:`).join("")})`,
    });
  }
  return problems;
}

function methodsDeclared(files) {
  const declared = new Map();
  for (const { code } of files) {
    for (const match of code.matchAll(/\bfunc\s+`?(\w+)`?\s*(?:<[^>(]*>)?\s*\(/gu)) {
      const open = match.index + match[0].length - 1;
      const written = parameters(code.slice(open + 1, matching(code, open)));
      declared.set(match[1], [...(declared.get(match[1]) ?? []), written]);
    }
  }
  return declared;
}

const LABELS_THAT_MAKE_IT_OURS = 2;

function wrongOwnCalls({ code }, methods) {
  const here = methodsDeclared([{ code }]);
  const problems = [];
  for (const match of code.matchAll(/(?<![\w.@`$#\\])([a-z]\w*)\(/gu)) {
    if (!here.has(match[1])) continue;
    if (DECLARES_IT.test(code.slice(Math.max(0, match.index - 24), match.index))) continue;
    const open = match.index + match[0].length - 1;
    const close = matching(code, open);
    const labels = topLevelParts(code.slice(open + 1, close)).map(
      (part) => /^`?(\w+)`?\s*:(?!:)/u.exec(part)?.[1] ?? "_",
    );
    const ours = new Set(here.get(match[1]).flatMap((list) => list.map(({ label }) => label)));
    if (!labels.some((label) => label !== "_" && ours.has(label))) continue;
    const call = { labels, trailing: trailingClosures(code, close + 1) };
    if ((methods.get(match[1]) ?? here.get(match[1])).some((list) => fits(call, list))) continue;
    problems.push({
      index: match.index,
      kind: "call",
      text: `${match[1]}(${labels.map((label) => `${label}:`).join("")})`,
    });
  }
  return problems;
}

function wrongMethodCalls({ code }, methods) {
  const problems = [];
  for (const match of code.matchAll(/\.\s*`?([a-z]\w*)`?\(/gu)) {
    const declared = methods.get(match[1]);
    if (!declared) continue;
    const open = match.index + match[0].length - 1;
    const close = matching(code, open);
    const labels = topLevelParts(code.slice(open + 1, close)).map(
      (part) => /^`?(\w+)`?\s*:(?!:)/u.exec(part)?.[1] ?? "_",
    );
    const ours = new Set(declared.flatMap((list) => list.map(({ label }) => label)));
    const known = new Set(labels.filter((label) => label !== "_" && ours.has(label)));
    if (known.size < LABELS_THAT_MAKE_IT_OURS) continue;
    const call = { labels, trailing: trailingClosures(code, close + 1) };
    if (declared.some((list) => fits(call, list))) continue;
    problems.push({
      index: match.index,
      kind: "call",
      text: `.${match[1]}(${labels.map((label) => `${label}:`).join("")})`,
    });
  }
  return problems;
}

const CLOSURE_HEAD =
  /^\{\s*(?:@\w+\s+)*(?:\[[^\]]*\]\s*)?(\([^()]*\)|\w+(?:\s*,\s*\w+)*)\s*(?:async\s*)?(?:throws\s*)?(?:->[^\n{]*?)?\s*\bin\b/u;

function valuesHandedOver(type) {
  for (let open = type.indexOf("("); open >= 0; open = type.indexOf("(", open + 1)) {
    const close = matching(type, open);
    if (/^\s*(?:async\s+)?(?:throws\s+)?->/u.test(type.slice(close + 1)))
      return splitGenericSafe(type.slice(open + 1, close)).length;
  }
  return undefined;
}

function closureEntries(files) {
  const entries = new Map();
  for (const { code } of files) {
    for (const [, name, type] of code.matchAll(/@Entry\s+(?:\w+\s+)*var\s+(\w+)\s*:([^\n]*)/gu)) {
      const taken = valuesHandedOver(type);
      if (taken !== undefined) entries.set(name, taken);
    }
  }
  return entries;
}

function wrongStoredClosures({ code }, entries) {
  const problems = [];
  for (const { open, end } of typeBodies(code)) {
    const body = code.slice(open, end);
    const stored = new Map();
    for (const [, name, type] of body.matchAll(/\b(?:var|let)\s+(\w+)\s*:([^\n]*)/gu)) {
      const given = valuesHandedOver(type);
      if (given !== undefined) stored.set(name, given);
    }
    for (const match of body.matchAll(/\.environment\(\s*\\\.(\w+)\s*,\s*(\w+)\s*\)/gu)) {
      const wanted = entries.get(match[1]);
      const given = stored.get(match[2]);
      if (wanted === undefined || given === undefined || given === wanted) continue;
      problems.push({
        index: open + match.index,
        kind: "closure",
        text: `${match[1]} takes=${wanted} written=${given}`,
      });
    }
  }
  return problems;
}

function wrongClosures({ code }, entries) {
  const problems = [];
  for (const match of code.matchAll(/\.environment\(\s*\\\.(\w+)\s*(?:,\s*|\)\s*)(?=\{)/gu)) {
    const wanted = entries.get(match[1]);
    if (wanted === undefined) continue;
    const head = CLOSURE_HEAD.exec(code.slice(match.index + match[0].length));
    if (!head) continue;
    const given = splitGenericSafe(head[1].replace(/^\(|\)$/gu, "")).length;
    if (given === wanted) continue;
    problems.push({
      index: match.index,
      kind: "closure",
      text: `${match[1]} takes=${wanted} written=${given}`,
    });
  }
  return problems;
}

const LIST_OF_ONE_TYPE = /^\[\s*(?:[A-Z]\w*\.)*([A-Z]\w*)\s*\]\??$/u;

function listParameters(files) {
  const wanted = new Map();
  const remember = (callee, text) => {
    for (const part of splitGenericSafe(text)) {
      const named = /^(?:@\w+(?:\([^)]*\))?\s+)*`?(\w+)`?(?:\s+`?\w+`?)?\s*:\s*/u.exec(part);
      if (!named) continue;
      const type = part
        .slice(named[0].length)
        .split(/(?<![=!<>])=(?!=)/u)[0]
        .trim();
      const key = `${callee} ${named[1]}`;
      wanted.set(key, [...(wanted.get(key) ?? []), LIST_OF_ONE_TYPE.exec(type)?.[1]]);
    }
  };
  for (const { code } of files) {
    for (const match of code.matchAll(/\bfunc\s+`?(\w+)`?\s*(?:<[^>(]*>)?\s*\(/gu)) {
      const open = match.index + match[0].length - 1;
      remember(match[1], code.slice(open + 1, matching(code, open)));
    }
    for (const { name, open, end } of typeBodies(code)) {
      const body = code.slice(open + 1, end);
      for (const init of bodyAtDepthOne(body).matchAll(/(?<![\w.])init[?!]?\s*\(/gu)) {
        const opening = init.index + init[0].length - 1;
        remember(name, body.slice(opening + 1, matching(body, opening)));
      }
    }
  }
  return wanted;
}

function isTuple(text) {
  return (
    text.startsWith("(") &&
    matching(text, 0) === text.length - 1 &&
    topLevelParts(text.slice(1, -1)).length > 1
  );
}

const LAST_MAPPING = /\.(?:map|compactMap)\s*\{(?:[^{}()]*\bin\b)?([^{}]*)\}$/u;

function listsTuples(value) {
  if (value.startsWith("["))
    return (
      matching(value, 0) === value.length - 1 && topLevelParts(value.slice(1, -1)).some(isTuple)
    );
  const mapped = LAST_MAPPING.exec(value);
  return mapped !== null && isTuple(mapped[1].trim());
}

function wrongElements({ file, code }, types, lists) {
  const problems = [];
  for (const match of code.matchAll(/(?<![\w@])`?(\w+)`?\(/gu)) {
    if (DECLARES_IT.test(code.slice(Math.max(0, match.index - 24), match.index))) continue;
    const open = match.index + match[0].length - 1;
    for (const part of topLevelParts(code.slice(open + 1, matching(code, open)))) {
      const written = /^`?(\w+)`?\s*:\s*/u.exec(part);
      if (!written) continue;
      const wanted = lists.get(`${match[1]} ${written[1]}`);
      if (!wanted?.every((name) => name && resolve(types, name, file))) continue;
      if (!listsTuples(part.slice(written[0].length).trim())) continue;
      problems.push({
        index: match.index,
        kind: "element",
        text: `${match[1]}(${written[1]}:) takes=[${[...new Set(wanted)].join("|")}] written=[(…)]`,
      });
    }
  }
  return problems;
}

const TEST_MACRO = /#(require|expect)\(/gu;

function macrosInsideThemselves({ code }) {
  const problems = [];
  for (const match of code.matchAll(TEST_MACRO)) {
    const open = match.index + match[0].length - 1;
    const inside = code.slice(open + 1, matching(code, open));
    for (const inner of inside.matchAll(TEST_MACRO)) {
      if (inner[1] !== match[1]) continue;
      problems.push({
        index: open + 1 + inner.index,
        kind: "macro",
        text: `#${inner[1]}(… #${inner[1]}(…))`,
      });
    }
  }
  return problems;
}

function missingMembers({ file, code }, types) {
  const renamed = renamedIn(code);
  const problems = [];
  for (const match of code.matchAll(/(?<![\w@.])([A-Z]\w*)\.`?(\w+)`?/gu)) {
    const [, name, member] = match;
    const type = renamed.has(name) ? null : resolve(types, name, file);
    if (!type || GIVEN_BY_SWIFT.has(member) || type.members.has(member)) continue;
    if (type.kinds.has("class") && !type.membersOfNamesakes.has(member)) continue;
    if ([...type.parents].some((parent) => resolve(types, parent, file)?.members.has(member)))
      continue;
    problems.push({ index: match.index, kind: "member", text: `${name}.${member}` });
  }
  return problems;
}

function hiddenMembers({ file, code }, types) {
  const renamed = renamedIn(code);
  const seesInto = modulesSeenFrom({ file, code });
  return [...code.matchAll(/(?<![\w@.])([A-Z]\w*)\.`?(\w+)`?/gu)].flatMap((match) => {
    const [, name, member] = match;
    if (renamed.has(name) || !resolve(types, name, file)) return [];
    const holders = types.get(name).filter(({ members }) => members.has(member));
    const outOfSight = (part) => part.hidden.has(member) && !seesInto(moduleOf(part.file));
    if (holders.length === 0 || !holders.every(outOfSight)) return [];
    return [{ index: match.index, kind: "hidden", text: `${name}.${member}` }];
  });
}

function missingNestedMembers({ file, code }, types) {
  const renamed = renamedIn(code);
  const problems = [];
  for (const match of code.matchAll(/(?<![\w@.])([A-Z]\w*)\.([A-Z]\w*)\.`?(\w+)`?/gu)) {
    const [, owner, name, member] = match;
    const outer = renamed.has(owner) ? null : resolve(types, owner, file);
    if (!outer?.members.has(name) || GIVEN_BY_SWIFT.has(member)) continue;
    const parts = types.get(name) ?? [];
    const declared = parts.filter((part) => part.kind !== "extension" && part.owner === owner);
    if (
      declared.length === 0 ||
      declared.some(({ kind, parents }) => kind === "class" || parents.length > 0)
    )
      continue;
    const known = parts.filter((part) => part.kind === "extension" || part.owner === owner);
    if (known.some(({ members }) => members.has(member))) continue;
    problems.push({ index: match.index, kind: "member", text: `${owner}.${name}.${member}` });
  }
  return problems;
}

const OUR_COLOURS = /\bstatic\s+(?:let|var)\s+(hm[A-Z]\w*)\s*:\s*Color\b/gu;
const USES_OUR_COLOUR = /\bColor\.(hm[A-Z]\w*)/gu;

function coloursDeclared(files) {
  return new Set(
    files.flatMap(({ code }) => [...code.matchAll(OUR_COLOURS)].map(([, name]) => name)),
  );
}

function missingColours({ code }, declared) {
  if (declared.size === 0) return [];
  return [...code.matchAll(USES_OUR_COLOUR)]
    .filter(([, name]) => !declared.has(name))
    .map(({ index, 1: name }) => ({ index, kind: "member", text: `Color.${name}` }));
}

const NAMES_A_TYPE =
  /\b(?:struct|class|actor|enum|protocol|typealias|associatedtype|macro|precedencegroup|import|let|var|func|case)\s+`?([A-Z]\w*)/gu;
const GENERIC_NAMES =
  /\b(?:(?:struct|class|actor|enum|protocol|typealias|func)\s+`?[^\s<({]+|init[?!]?|subscript)\s*<([^>({]*)>/gu;
const USES_A_TYPE = /(?<![\w$.`#\\])([A-Z]\w*)/gu;
const DECLARED_AT_TOP_LEVEL =
  /^\+(?:(?:@\w+(?:\([^)]*\))?|public|private|fileprivate|internal|package|final|indirect|open|nonisolated)\s+)*(?:struct|class|actor|enum|protocol|typealias)\s+([A-Z]\w*)/gmu;

const APPLE_TYPES_WE_ONCE_NAMED_OURS_AFTER = ["Layout"];

function typesGone(files, onceDeclared) {
  const gone = new Set(onceDeclared);
  for (const name of APPLE_TYPES_WE_ONCE_NAMED_OURS_AFTER) gone.delete(name);
  for (const { code } of files) {
    for (const [, name] of code.matchAll(NAMES_A_TYPE)) gone.delete(name);
    for (const [, list] of code.matchAll(GENERIC_NAMES))
      for (const name of list.match(/\w+/gu) ?? []) gone.delete(name);
  }
  if (gone.size === 0) return [];
  return files.flatMap(({ file, code }) =>
    [...code.matchAll(USES_A_TYPE)]
      .filter(([, name]) => gone.has(name))
      .map(({ index, 1: text }) => ({
        file,
        line: code.slice(0, index).split("\n").length,
        kind: "gone",
        text,
      })),
  );
}

function builtFor(platform, file) {
  if (file.startsWith("App/")) return (platform === "macOS") === file.startsWith("App/macOS/");
  return platform === "macOS" || !file.startsWith("Tests/");
}

function typesMissingOn(platform, files, declaredAnywhere) {
  return typesGone(files, declaredAnywhere)
    .filter(({ file }) => builtFor(platform, file))
    .map((problem) => ({ ...problem, kind: `not_on_${platform}` }));
}

const ENUM_CASES_ADDED = /^\+[ \t]*(?:indirect\s+)?case\s+(?!let\b|var\b)(`?[a-z][^\n]*)$/gmu;
const LEADING_DOT_NAME = /(?<![\w.)\]}?!>"`])\.`?([a-z]\w*)/gu;

function enumCasesNamed(list) {
  const parts = topLevelParts(list);
  if (parts.some((part) => /^[^(]*:/u.test(part.replace(/\([^)]*\)/gu, "")))) return [];
  return parts.flatMap((part) => /^`?([a-z]\w*)/u.exec(part)?.[1] ?? []);
}

function casesTakenIn(code, open) {
  const body = code.slice(open + 1, matching(code, open));
  const shallow = bodyAtDepthOne(body);
  return [...shallow.matchAll(/\bcase\b/gu)].flatMap(({ index }) => {
    const pattern = /^(?:(?!\bwhere\b)[^:=])*/u.exec(shallow.slice(index))[0];
    return [...pattern.matchAll(LEADING_DOT_NAME)].map((match) => ({
      index: open + 1 + index + match.index,
      name: match[1],
    }));
  });
}

function casesGone(files, onceCases) {
  const gone = new Set(onceCases);
  const enums = files.flatMap(({ code }) =>
    typeBodies(code)
      .filter(({ kind }) => kind === "enum")
      .map(({ open, end }) => new Set(enumCases(bodyAtDepthOne(code.slice(open + 1, end))))),
  );
  for (const cases of enums) for (const name of cases) gone.delete(name);
  if (gone.size === 0) return [];
  return files.flatMap(({ file, code }) =>
    [...code.matchAll(/\bswitch\b[^\n{]*\{/gu)].flatMap((found) => {
      const taken = casesTakenIn(code, found.index + found[0].length - 1);
      const others = new Set(taken.map(({ name }) => name).filter((name) => !gone.has(name)));
      if (others.size < 2 || !enums.some((cases) => [...others].every((name) => cases.has(name))))
        return [];
      return taken
        .filter(({ name }) => gone.has(name))
        .map(({ index, name }) => ({
          file,
          line: code.slice(0, index).split("\n").length,
          kind: "case",
          text: `.${name}`,
        }));
    }),
  );
}

export function declaredInHistory(root = appleRoot, revision = "HEAD") {
  const changes = execFileSync(
    "git",
    [
      "-C",
      root,
      "log",
      "--format=",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--no-merges",
      "--patch",
      "--unified=0",
      revision,
      "--",
      ...DIRECTORIES,
    ],
    { encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 },
  );
  return {
    onceDeclared: new Set([...changes.matchAll(DECLARED_AT_TOP_LEVEL)].map(([, name]) => name)),
    onceCases: new Set(
      [...changes.matchAll(ENUM_CASES_ADDED)].flatMap(([, list]) => enumCasesNamed(list)),
    ),
    onceNamed: new Set([...changes.matchAll(NAMES_ADDED)].map(([, name]) => name)),
  };
}

function problemsIn(files, onceNamed, looked = () => true) {
  const types = describe(files);
  const parts = [...types.values()].flat();
  const entries = closureEntries(files);
  const lists = listParameters(files);
  const methods = methodsDeclared(files);
  const colours = coloursDeclared(files);
  for (const { payloads } of parts) for (const name of payloads.keys()) methods.delete(name);
  const everywhere = {
    everyone: new Set([
      ...onceNamed,
      ...parts.flatMap(({ kind, names, members }) =>
        kind === "enum" ? [...names].filter((name) => !members.has(name)) : [...names],
      ),
    ]),
    globals: new Set(files.flatMap(({ code }) => [...namesDeclaredIn(bodyAtDepthOne(code))])),
  };
  return files.filter(looked).flatMap((read) =>
    [
      ...wrongPatterns(read, types),
      ...namesOutOfScope(read, types, everywhere),
      ...wrongCalls(read, types),
      ...wrongOwnCalls(read, methods),
      ...wrongMethodCalls(read, methods),
      ...wrongClosures(read, entries),
      ...wrongStoredClosures(read, entries),
      ...wrongElements(read, types, lists),
      ...macrosInsideThemselves(read),
      ...missingMembers(read, types),
      ...missingNestedMembers(read, types),
      ...hiddenMembers(read, types),
      ...missingColours(read, colours),
    ].map(({ index, kind, text }) => ({
      file: read.file,
      line: read.code.slice(0, index).split("\n").length,
      kind,
      text,
    })),
  );
}

const SHIPPED = /^(?:Sources|App\/(?!UITests\/))/u;

function onlyInDebug(debugTypes, releaseTypes, debugFiles, releaseFiles) {
  const globals = (files) =>
    new Set(files.flatMap(({ code }) => [...namesDeclaredIn(bodyAtDepthOne(code))]));
  const kept = globals(releaseFiles);
  const names = new Set([...globals(debugFiles)].filter((name) => !kept.has(name)));
  const members = new Map();
  for (const [type, parts] of debugTypes) {
    const release = releaseTypes.get(type) ?? [];
    if (release.length < parts.length) names.add(type);
    const has = (list, field) => new Set(list.flatMap((part) => [...part[field]]));
    const stillNamed = has(release, "names");
    for (const name of has(parts, "names")) if (!stillNamed.has(name)) names.add(name);
    const stillThere = has(release, "members");
    const gone = [...has(parts, "members")].filter((name) => !stillThere.has(name));
    for (const name of gone) names.add(name);
    if (release.length > 0) members.set(type, new Set(gone));
  }
  return { names, members };
}

function debugOnlyMembers({ file, code }, members) {
  return [...code.matchAll(/(?<![\w@.])([A-Z]\w*)\.`?(\w+)`?/gu)]
    .filter(([, type, member]) => members.get(type)?.has(member))
    .map((match) => ({
      file,
      line: code.slice(0, match.index).split("\n").length,
      text: `${match[1]}.${match[2]}`,
    }));
}

function missingInRelease(platform, read, onceNamed) {
  const shipped = read.filter(({ file }) => SHIPPED.test(file));
  const viewed = (debug) =>
    shipped.map(({ file, code }) => ({ file, code: codeOn(platform, code, { debug }) }));
  const debugFiles = viewed(true);
  const releaseFiles = viewed(false);
  const debugTypes = describe(debugFiles);
  const { names, members } = onlyInDebug(
    debugTypes,
    describe(releaseFiles),
    debugFiles,
    releaseFiles,
  );
  const declared = [...debugTypes].flatMap(([name, parts]) =>
    parts.some(({ kind, nested }) => kind !== "extension" && !nested) ? [name] : [],
  );
  const mentions = ({ code }) => (code.match(/\w+/gu) ?? []).some((word) => names.has(word));
  return [
    ...problemsIn(releaseFiles, onceNamed, mentions),
    ...typesGone(releaseFiles, declared).filter(({ file }) => builtFor(platform, file)),
    ...releaseFiles.filter(mentions).flatMap((file) => debugOnlyMembers(file, members)),
  ].map((problem) => ({ ...problem, kind: "debug_only" }));
}

export function findSwiftNameProblems(
  sources,
  { onceDeclared = [], onceCases = [], onceNamed = [] } = {},
) {
  const read = sources.map(({ file, source }) => ({ file, code: codeOnly(source) }));
  const found = new Map(
    [...typesGone(read, onceDeclared), ...casesGone(read, onceCases)].map((problem) => [
      `${problem.file}:${problem.line} ${problem.text}`,
      problem,
    ]),
  );
  const declaredAnywhere = new Set(
    read.flatMap(({ code }) =>
      typeBodies(code).flatMap(({ kind, name }) => (kind === "extension" ? [] : [name])),
    ),
  );
  for (const platform of PLATFORMS) {
    const files = read.map(({ file, code }) => ({ file, code: codeOn(platform, code) }));
    for (const problem of [
      ...problemsIn(files, onceNamed),
      ...typesMissingOn(platform, files, declaredAnywhere),
    ]) {
      found.set(`${problem.file}:${problem.line} ${problem.text}`, problem);
    }
    for (const problem of missingInRelease(platform, read, onceNamed)) {
      const key = `${problem.file}:${problem.line} ${problem.text}`;
      if (!found.has(key)) found.set(key, problem);
    }
  }
  return [...found.values()];
}

export function appleSources(root = appleRoot) {
  return DIRECTORIES.flatMap((directory) => swiftFiles(path.join(root, directory))).map((full) => ({
    file: path.relative(root, full).split(path.sep).join("/"),
    source: readFileSync(full, "utf8"),
  }));
}

const WHAT_IT_MEANS = {
  call: "这样的参数和它现在的声明对不上（多传、少传或改了名）",
  closure:
    "给这个环境值的闭包收的参数个数，和 @Entry 现在声明的不一样（多半是别的 PR 给它加了或减了一个）",
  debug_only:
    "这个名字（或这种写法）只写在 #if DEBUG 里，TestFlight 出包编的是 Release，编到这里就失败；只给示例用的文件整个放进 #if DEBUG",
  element:
    "这个参数现在收的是一列我们自己的类型，这里写的还是一列圆括号（多半是别的 PR 把它从圆括号换成了那个类型）",
  macro:
    "#require 里又套了一个 #require（#expect 同理），编译器报 recursive expansion；先把里面那个存成常量",
  hidden:
    "这个名字在另一个模块里，没有写 public，这里看不见（编译器报 inaccessible due to 'internal' protection level）；在声明的地方加 public；struct 自动得到的 init 不会跟着 public，要自己写一个 public init",
  member: "这个类型里现在没有这个名字",
  pattern: "这里拆开的个数和这个枚举项现在声明的不一样（多半是别的 PR 给它加了或减了一项）",
  gone: "这个类型以前在这里声明过，现在没有一处声明它（多半是搬家时只删没带走，或被别的 PR 删了；要是苹果也有同名的类型、这里用的是苹果的，把名字加进 APPLE_TYPES_WE_ONCE_NAMED_OURS_AFTER）",
  case: "这个枚举项以前在这里声明过，现在没有一处声明它，这个 switch 别的项都还在（多半是别的 PR 删了它，合并时又带了回来）",
  not_on_iOS: "这个类型只写在 iPhone 编不到的 #if 里，用它的地方 iPhone 也要编",
  not_on_macOS: "这个类型只写在 Mac 编不到的 #if 里，用它的地方 Mac 也要编",
  scope: "这个名字在这个类型里看不见（可能挪走了，或属于另一个类型）",
};

function main(root) {
  const sources = appleSources(root);
  const history = declaredInHistory(root);
  const problems = findSwiftNameProblems(sources, history);
  for (const { file, line, kind, text } of problems)
    console.error(
      `SWIFT_NAMES_${kind.toUpperCase()} ${file}:${line} ${text} ${WHAT_IT_MEANS[kind]}`,
    );
  if (problems.length > 0)
    console.error(
      "SWIFT_NAMES_HELP 苹果代码在 Mac 上一定编不过。常见原因是合进来的另一个 PR 改了声明，git 不报冲突，搬家时删了旧的、没带到新文件，或者示例代码漏了 #if DEBUG（事故 I-112）；照现在的声明改用的地方",
    );
  console.log(
    `SWIFT_NAMES ${problems.length === 0 ? "passed" : "failed"} files=${sources.length} once-declared=${history.onceDeclared.size} once-cases=${history.onceCases.size} once-named=${history.onceNamed.size} errors=${problems.length}`,
  );
  if (problems.length > 0) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]))
  main(process.argv[2]);
