import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = path.resolve(appleRoot, "../..");

export const TABLE_PATH = "clients/apple/information-architecture.json";
export const ENTRY_PATH = "clients/apple/Sources/HimawariManage/HerEntry.swift";
export const PAGE_PATH = "clients/apple/Sources/HimawariManage/HerPage.swift";
export const MAC_PATH = "clients/apple/Sources/HimawariManage/Mac/HerSections.swift";
export const TASKS_PAGE_PATH = "clients/apple/Sources/HimawariManage/HerTasksPage.swift";
const OWN_SOURCES = [/github\.com\/sixianli\//iu, /himawari/iu, /localhost/iu, /127\.0\.0\.1/u];
const ALLOWED_LINKS = ["NavigationLink(value: page)"];
const ALLOWED_TASKS_LINKS = [
  "NavigationLink(value: HerPage.Page.owedThing(item.itemId)",
  "NavigationLink(value: done.page)",
];

function enumBody(source, name) {
  const start = source.search(new RegExp(`enum\\s+${name}\\s*:[^{]*\\{`, "u"));
  if (start < 0) return undefined;
  let depth = 0;
  for (let index = source.indexOf("{", start); index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index);
    }
  }
  return undefined;
}

function plainCases(body) {
  return [...body.matchAll(/^ {4}case +([\w ,]+)$/gmu)].flatMap((match) =>
    match[1].split(",").map((name) => name.trim()),
  );
}

export function entriesInCode(source) {
  const groupBody = enumBody(source, "HerEntryGroup");
  const entryBody = enumBody(source, "HerEntry");
  if (!groupBody || !entryBody)
    return {
      error: `IA_CODE_UNREADABLE no HerEntryGroup or HerEntry enum in ${ENTRY_PATH}`,
    };
  const groups = plainCases(groupBody);
  const entries = plainCases(entryBody);
  const groupSwitch = entryBody.match(/var\s+group\s*:\s*HerEntryGroup\s*\{([\s\S]*?)\n\s{4}\}/u);
  const groupOf = new Map();
  const groupedTwice = [];
  if (groupSwitch) {
    for (const match of groupSwitch[1].matchAll(/case +([.\w ,]+): *\.(\w+)/gu)) {
      for (const name of match[1].split(",")) {
        const entry = name.trim().replace(/^\./u, "");
        if (groupOf.has(entry)) groupedTwice.push(entry);
        groupOf.set(entry, match[2]);
      }
    }
  }
  const pages = [
    ...groupBody.matchAll(/static let (\w+)\s*:\s*\[HerEntryGroup\]\s*=\s*\[([^\]]*)\]/gu),
  ].map((match) => ({
    page: match[1],
    groups: [...match[2].matchAll(/\.(\w+)/gu)].map((group) => group[1]),
  }));
  return { groups, entries, groupOf, groupedTwice, pages };
}

export function handWrittenRows(pageSource, allowed = ALLOWED_LINKS) {
  return [...pageSource.matchAll(/NavigationLink\s*\([^)]*\)/gu)]
    .map((match) => match[0].replace(/\s+/gu, " "))
    .filter(
      (link) => !allowed.some((one) => link === one || (one.endsWith("(") && link.startsWith(one))),
    );
}

function tasksPageLinks(code) {
  const onPage = code.pages.find(({ page }) => page === "onTasksPage")?.groups ?? [];
  const entries = [...code.groupOf].filter(([, group]) => onPage.includes(group));
  return [
    ...ALLOWED_TASKS_LINKS,
    ...entries.flatMap(([entry]) => [
      `NavigationLink(value: HerPage.Page.${entry})`,
      `NavigationLink(value: HerPage.Page.${entry}(`,
    ]),
  ];
}

function twice(ids) {
  return [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
}

function checkQuestions({ table, code }) {
  const errors = [];
  const questions = new Set((table.questions ?? []).map((question) => question.id));
  const groups = new Map((table.groups ?? []).map((group) => [group.id, group]));
  for (const question of table.questions ?? []) {
    if (!question.text?.trim()) errors.push(`IA_QUESTION_WITHOUT_TEXT ${question.id}`);
  }
  for (const group of table.groups ?? []) {
    if (!questions.has(group.question))
      errors.push(
        `IA_GROUP_QUESTION_MISSING ${group.id}: name the one question it answers (${[...questions].join(", ")})`,
      );
  }
  for (const entry of table.entries ?? []) {
    const group = groups.get(entry.group);
    if (!questions.has(entry.question))
      errors.push(
        `IA_ENTRY_QUESTION_MISSING ${entry.id}: name the question the owner has when looking for it (${[...questions].join(", ")})`,
      );
    else if (group && questions.has(group.question) && group.question !== entry.question)
      errors.push(
        `IA_QUESTION_MISMATCH ${entry.id}: it answers ${entry.question}, but ${entry.group} answers ${group.question}; put it with the entries that answer the same question (ADR 0419)`,
      );
  }
  const entryIds = (table.entries ?? []).map((entry) => entry.id);
  for (const id of new Set([...twice(entryIds), ...code.groupedTwice]))
    errors.push(`IA_ENTRY_TWICE ${id}: one entry belongs to one group`);
  const placed = code.pages.flatMap((page) => page.groups);
  for (const group of twice(placed)) errors.push(`IA_GROUP_TWICE ${group}: it is on two pages`);
  for (const group of code.groups) {
    if (!placed.includes(group))
      errors.push(`IA_GROUP_ON_NO_PAGE ${group}: put it in one of the page lists in ${ENTRY_PATH}`);
  }
  return errors;
}

export function macPlaces(source) {
  const sections = enumBody(source, "HerSection");
  const tabs = enumBody(source, "HerSettingsTab");
  if (!sections || !tabs)
    return { error: `IA_CODE_UNREADABLE no HerSection or HerSettingsTab enum in ${MAC_PATH}` };
  const entryOf =
    sections.match(/var\s+entry\s*:\s*HerEntry\?\s*\{([\s\S]*?)\n\s{4}\}/u)?.[1] ?? "";
  return {
    sidebar: [...entryOf.matchAll(/case +\.(\w+): *\.(\w+)/gu)].map((match) => ({
      section: match[1],
      entry: match[2],
    })),
    tabs: plainCases(tabs),
  };
}

export function checkMacPlaces({ table, mac }) {
  if (mac.error) return [mac.error];
  const errors = [];
  const entries = table.entries ?? [];
  for (const { id, mac: at } of entries) {
    const shown = mac.sidebar.filter(({ entry }) => entry === id).map(({ section }) => section);
    const promised = at?.place === "sidebar" ? (at.sections ?? [id]) : [];
    if (shown.length !== promised.length || promised.some((section) => !shown.includes(section)))
      errors.push(
        `IA_MAC_SIDEBAR_MISMATCH ${id}: ${MAC_PATH} shows it in the sidebar as ${shown.join(", ") || "nothing"}, the table says ${promised.join(", ") || (at?.place ?? "nothing")}`,
      );
    else if (at?.place === "settings" && !mac.tabs.includes(at.tab))
      errors.push(`IA_MAC_TAB_GONE ${id}: the settings window has no ${at.tab ?? "(none)"} page`);
    else if (at?.place === "none" && !at.why?.trim())
      errors.push(`IA_MAC_LEFT_OUT ${id}: say in ${TABLE_PATH} why the Mac does not have it`);
    else if (!["sidebar", "settings", "none"].includes(at?.place))
      errors.push(
        `IA_MAC_PLACE_MISSING ${id}: say in ${TABLE_PATH} whether the Mac has it in the sidebar, on a settings page, or not at all and why`,
      );
  }
  for (const tab of mac.tabs) {
    if (!entries.some((entry) => entry.mac?.place === "settings" && entry.mac.tab === tab))
      errors.push(`IA_MAC_TAB_EMPTY ${tab}: no entry in ${TABLE_PATH} is on this settings page`);
  }
  return errors;
}

function externalSource(url) {
  return (
    typeof url === "string" &&
    /^https:\/\/[^\s/]+\.[^\s/]+/u.test(url) &&
    !OWN_SOURCES.some((own) => own.test(url))
  );
}

export function checkTable({ table, code, pageSource, tasksPageSource = "" }) {
  if (code.error) return [code.error];
  const errors = checkQuestions({ table, code });
  const goals = new Set((table.goals ?? []).map((goal) => goal.id));
  const tableGroups = new Map((table.groups ?? []).map((group) => [group.id, group]));
  const tableEntries = new Map((table.entries ?? []).map((entry) => [entry.id, entry]));
  for (const goal of table.goals ?? []) {
    if (!goal.text?.trim()) errors.push(`IA_GOAL_WITHOUT_TEXT ${goal.id}`);
  }
  for (const group of code.groups) {
    if (!tableGroups.has(group))
      errors.push(
        `IA_GROUP_NOT_IN_TABLE ${group}: add it to ${TABLE_PATH} with why its entries belong together`,
      );
    else if (!tableGroups.get(group).why?.trim()) errors.push(`IA_GROUP_WITHOUT_WHY ${group}`);
  }
  for (const group of tableGroups.keys()) {
    if (!code.groups.includes(group))
      errors.push(`IA_GROUP_GONE ${group}: it is no longer a HerEntryGroup case`);
  }
  for (const entry of code.entries) {
    const row = tableEntries.get(entry);
    if (!row) {
      errors.push(
        `IA_ENTRY_NOT_IN_TABLE ${entry}: add it to ${TABLE_PATH} with the user goal, why it sits in its group, and a first-party benchmark`,
      );
      continue;
    }
    const group = code.groupOf.get(entry);
    if (!group) errors.push(`IA_ENTRY_WITHOUT_GROUP ${entry}: HerEntry.group has no case for it`);
    else if (row.group !== group)
      errors.push(
        `IA_GROUP_MISMATCH ${entry}: code puts it in ${group}, the table says ${row.group}`,
      );
    if (!row.goal || !goals.has(row.goal))
      errors.push(`IA_GOAL_MISSING ${entry}: goal ${row.goal ?? "(none)"} is not in the goal list`);
    if (!row.why?.trim()) errors.push(`IA_WHY_MISSING ${entry}`);
    const links = Array.isArray(row.benchmark) ? row.benchmark : [];
    if (!links.some(externalSource))
      errors.push(`IA_BENCHMARK_MISSING ${entry}: name a first-party source outside this project`);
    for (const link of links) {
      if (!externalSource(link))
        errors.push(
          `IA_BENCHMARK_OWN_SOURCE ${entry}: ${link} is not an outside first-party source`,
        );
    }
  }
  for (const entry of tableEntries.keys()) {
    if (!code.entries.includes(entry))
      errors.push(`IA_ENTRY_GONE ${entry}: it is no longer a HerEntry case`);
  }
  for (const link of handWrittenRows(pageSource)) {
    errors.push(`IA_HAND_WRITTEN_ROW ${PAGE_PATH}: ${link}; Himawari page rows come from HerEntry`);
  }
  for (const link of handWrittenRows(tasksPageSource, tasksPageLinks(code))) {
    errors.push(
      `IA_HAND_WRITTEN_ROW ${TASKS_PAGE_PATH}: ${link}; tasks page rows come from HerEntry`,
    );
  }
  return errors;
}

function read(relative) {
  return readFileSync(path.join(repositoryRoot, relative), "utf8");
}

export function checkRepository() {
  const table = JSON.parse(read(TABLE_PATH));
  return [
    ...checkTable({
      table,
      code: entriesInCode(read(ENTRY_PATH)),
      pageSource: read(PAGE_PATH).split(/\n\s*private func destination/u)[0],
      tasksPageSource: read(TASKS_PAGE_PATH),
    }),
    ...checkMacPlaces({ table, mac: macPlaces(read(MAC_PATH)) }),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = checkRepository();
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    console.error(`IA_FAILED ${errors.length}`);
    process.exit(1);
  }
  const table = JSON.parse(read(TABLE_PATH));
  console.log(`IA_PASSED entries=${table.entries.length} groups=${table.groups.length}`);
}
