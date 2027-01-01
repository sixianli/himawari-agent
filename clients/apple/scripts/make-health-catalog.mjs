#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const CATALOG_PATH = "clients/apple/Sources/HimawariCore/Generated/HealthCatalog.swift";

const TYPE_FAMILIES = {
  Quantity: "quantity",
  Category: "category",
  Characteristic: "characteristic",
  ScoredAssessment: "assessment",
};
export const LEFT_OUT = {
  Correlation: "苹果不许为组合申请读取，它的每个组成部分已在数值种类里",
  Document: "临床文档属于医院就诊记录，ADR 0380 决定 4 不申请",
  visionPrescription: "苹果要求用户逐张处方授权，不能和其他种类一起申请",
  medicationDoseEvent: "苹果要求用户逐种药授权，不能和其他种类一起申请",
  userAnnotatedMedication: "苹果要求用户逐种药授权，不能和其他种类一起申请",
};

export function camel(name) {
  const run = /^[A-Z]+/u.exec(name)?.[0] ?? "";
  if (run.length < 2) return name.charAt(0).toLowerCase() + name.slice(1);
  const next = name.charAt(run.length);
  const lowered = /[a-z]/u.test(next) ? run.length - 1 : run.length;
  return name.slice(0, lowered).toLowerCase() + name.slice(lowered);
}

function withoutBlockComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//gu, "");
}

function readNamesKeptByRenamedKinds(header) {
  return new Map(
    [
      ...header.matchAll(
        /^HK_EXTERN HK\w+TypeIdentifier const (HK\w+TypeIdentifier\w+) +API_DEPRECATED_WITH_REPLACEMENT\("(HK\w+TypeIdentifier\w+)"/gmu,
      ),
    ].map(([, before, now]) => [now, before]),
  );
}

export function readIdentifiers(header) {
  const kinds = [];
  const kept = readNamesKeptByRenamedKinds(header);
  for (const line of withoutBlockComments(header).split("\n")) {
    const declared =
      /^HK_EXTERN HK(\w+)TypeIdentifier const (HK\1TypeIdentifier(\w+)) +(API_\w+).*?;\s*(?:\/\/\s*(.*))?$/u.exec(
        line,
      );
    if (!declared) continue;
    const [, family, identifier, suffix, availability, note = ""] = declared;
    if (family in LEFT_OUT || availability.startsWith("API_DEPRECATED")) continue;
    const shape = TYPE_FAMILIES[family];
    if (!shape) throw new Error(`苹果新增了一族健康种类 ${family}，先决定怎么读再登记`);
    kinds.push({
      id: camel(suffix),
      identifier: kept.get(identifier) ?? identifier,
      shape,
      ...(shape === "category" ? { values: note.trim() } : {}),
    });
  }
  return kinds;
}

export function readFactories(header) {
  return [
    ...withoutBlockComments(header).matchAll(
      /^\+ \((?:instancetype|HK\w+Type \*)\)(\w+?)Type(?: API_AVAILABLE\(.*\))?;/gmu,
    ),
  ]
    .map(([, name]) => name)
    .filter((name) => !(name in LEFT_OUT));
}

export function readEnumeration(header, name) {
  const body = new RegExp(
    `^typedef (?:NS|HK)_ENUM\\(NSU?Integer, ${name}\\) \\{([\\s\\S]*?)^\\}`,
    "mu",
  ).exec(withoutBlockComments(header));
  if (!body) {
    const mentions = header.split("\n").filter((line) => line.includes(name) && /ENUM/u.test(line));
    throw new Error(`苹果的头文件里找不到 ${name}，写着它的行：\n${mentions.join("\n")}`);
  }
  const values = new Map();
  let next = 0;
  for (const raw of body[1].split("\n")) {
    const line = raw.replace(/\/\/.*$/u, "").trim();
    const member = new RegExp(`^${name}(\\w+)`, "u").exec(line);
    if (!member) continue;
    const assigned = /=\s*(\w+)\s*,?$/u.exec(line)?.[1];
    if (assigned !== undefined && !/^\d+$/u.test(assigned)) continue;
    const value = assigned === undefined ? next : Number(assigned);
    next = value + 1;
    if (!values.has(value)) values.set(value, camel(member[1]));
  }
  if (values.size === 0) throw new Error(`${name} 里一个取值都没读到`);
  return [...values].sort(([left], [right]) => left - right);
}

export function readCatalog(read) {
  const kinds = readIdentifiers(read("HKTypeIdentifiers.h"));
  const specials = readFactories(read("HKObjectType.h"));
  if (kinds.length < 150 || specials.length === 0)
    throw new Error(`只读到 ${kinds.length} 种，头文件的写法可能变了`);
  const ids = [...kinds.map(({ id }) => id), ...specials];
  const repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
  if (repeated.length > 0) throw new Error(`种类名重复：${repeated.join("、")}`);
  const categoryValues = read("HKCategoryValues.h");
  const sets = [...new Set(kinds.flatMap(({ values }) => (values ? [values] : [])))].sort();
  return {
    kinds,
    specials,
    values: sets.map((name) => [name, readEnumeration(categoryValues, name)]),
    workouts: readEnumeration(read.all(), "HKWorkoutActivityType"),
    moodLabels: readEnumeration(read("HKStateOfMind.h"), "HKStateOfMindLabel"),
    moodAssociations: readEnumeration(read("HKStateOfMind.h"), "HKStateOfMindAssociation"),
    moodValences: readEnumeration(read("HKStateOfMind.h"), "HKStateOfMindValenceClassification"),
    moodKinds: readEnumeration(read("HKStateOfMind.h"), "HKStateOfMindKind"),
  };
}

const quoted = (text) => JSON.stringify(text);
const table = (rows, indent) =>
  `[\n${rows.map(([value, name]) => `${indent}    ${value}: ${quoted(name)},\n`).join("")}${indent}]`;

export function render(catalog) {
  const shape = (kind) =>
    kind.shape === "category" ? `.category(${quoted(kind.values)})` : `.${kind.shape}`;
  const maps = [
    ["workouts", catalog.workouts],
    ["moodLabels", catalog.moodLabels],
    ["moodAssociations", catalog.moodAssociations],
    ["moodValences", catalog.moodValences],
    ["moodKinds", catalog.moodKinds],
  ];
  return `public enum HealthSpecialKind: String, Sendable, CaseIterable {
${catalog.specials.map((name) => `    case ${name}\n`).join("")}}

public enum HealthCatalog {
    public static let typed: [HealthKind] = [
${catalog.kinds
  .map(
    (kind) =>
      `        HealthKind(${quoted(kind.id)}, identifier: ${quoted(kind.identifier)}, shape: ${shape(kind)}),\n`,
  )
  .join("")}    ]

    public static let categoryValues: [String: [Int: String]] = [
${catalog.values.map(([name, rows]) => `        ${quoted(name)}: ${table(rows, "        ")},\n`).join("")}    ]

${maps.map(([name, rows]) => `    public static let ${name}: [Int: String] = ${table(rows, "    ")}\n`).join("\n")}}
`;
}

export function linesOnlyIn(text, other) {
  const known = new Set(other.split("\n"));
  const lines = text.split("\n");
  return lines.flatMap((line, index) => {
    if (known.has(line)) return [];
    const before = lines[index - 1];
    return index > 0 && known.has(before) ? [`（接在 ${before.trim()} 后面）`, line] : [line];
  });
}

export function linesOutOfOrder(text, other) {
  const before = (lines) => new Map(lines.map((line, index) => [line, lines[index - 1] ?? ""]));
  const kept = before(other.split("\n").filter((line) => line.trim().startsWith("HealthKind(")));
  const made = before(text.split("\n").filter((line) => line.trim().startsWith("HealthKind(")));
  return [...made].flatMap(([line, above]) =>
    kept.has(line) && kept.get(line) !== above
      ? [`${line.trim()}（该接在 ${above.trim() || "最前面"} 后面）`]
      : [],
  );
}

function headerDirectory(argument) {
  if (argument) return argument;
  const sdk = execFileSync("xcrun", ["--sdk", "iphoneos", "--show-sdk-path"], {
    encoding: "utf8",
  }).trim();
  return path.join(sdk, "System/Library/Frameworks/HealthKit.framework/Headers");
}

function main() {
  const arguments_ = process.argv.slice(2);
  const check = arguments_.includes("--check");
  const headers = headerDirectory(arguments_.find((argument) => !argument.startsWith("--")));
  const read = (name) => readFileSync(path.join(headers, name), "utf8");
  read.all = () =>
    readdirSync(headers)
      .filter((name) => name.endsWith(".h"))
      .map(read)
      .join("\n");
  const made = render(readCatalog(read));
  const target = path.join(repositoryRoot, CATALOG_PATH);
  if (check) {
    const kept = existsSync(target) ? readFileSync(target, "utf8") : "";
    if (kept === made) return console.log("健康种类清单和这台机器的苹果开发包一致");
    const missing = linesOnlyIn(made, kept);
    const extra = linesOnlyIn(kept, made);
    console.error(
      `健康种类清单和苹果开发包不一致，在装着这版 Xcode 的机器上运行 node clients/apple/scripts/make-health-catalog.mjs 重新生成，再给新种类补名字。\n开发包里多的：\n${missing.join("\n")}\n清单里多的：\n${extra.join("\n")}\n先后不对的：\n${linesOutOfOrder(made, kept).join("\n")}`,
    );
    process.exitCode = 1;
    return;
  }
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, made);
  console.log(`写好 ${CATALOG_PATH}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
