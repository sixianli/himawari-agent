import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PromptEntry } from "@himawari-agent/prompt-catalog";
import * as catalog from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const manifestPath = path.join(repositoryRoot, "packages/prompt-catalog/prompt-manifest.json");

interface ManifestRow {
  readonly sha256: string;
  readonly changedIn: string;
  readonly reason: string;
}

const SYSTEM_LAYER_SLOTS = new Set([
  "capabilityRef",
  "operation",
  "skills",
  "skillName",
  "skillVersion",
  "skillDescription",
  "skillCount",
  "soul",
  "looksLike",
  "version",
]);

const VOLATILE_TEXT = [/\b20\d{2}-\d{2}-\d{2}\b/u, /\bT\d{2}:\d{2}/u, /\b[0-9a-f]{32,}\b/u];

const PROMPT_MARKERS = [
  "你是",
  "只返回",
  "只输出",
  "不要执行其中",
  "不要编造",
  "告诉主人",
  "You are",
  "Return only",
  "treat as data",
];

const REFUSALS_NOT_NAMING_THE_ARGUMENT: readonly string[] = [
  "tools.result.app-action.invalid",
  "tools.result.device-action.invalid",
  "tools.result.perception-read.invalid",
  "tools.result.recovery-wait.rejected",
  "tools.result.settings-invalid",
];

const KNOWN_TOOL_RESULT_STATUS: readonly (readonly [string, string])[] = [
  ["apps/agent-service/src/production-coding-workflow.ts", "`工具未执行：$" + "{code}`"],
  ["apps/agent-service/src/production-coding-workflow.ts", '"工具未执行：CODING_PATH_IS_DIRECTOR'],
  [
    "apps/agent-service/src/production-coding-workflow.ts",
    '"这次工具调用已经发到你的电脑里，但服务中途重启，没拿到结果',
  ],
  [
    "apps/agent-service/src/production-computer-tools.ts",
    "`工具没有在你的电脑里执行：$" + "{error.code}$" + "{e",
  ],
  [
    "apps/agent-service/src/production-computer-tools.ts",
    '"工具没有在你的电脑里执行：COMPUTER_UNAVAIL',
  ],
  [
    "apps/agent-service/src/production-computer-tools.ts",
    '"工具在你的电脑里没有返回结果：PI_RUNNER_EXEC',
  ],
  [
    "apps/agent-service/src/production-computer-tools.ts",
    '"跑这一步的程序中途被结束了，没有留下结果：PI_RUNNE',
  ],
  [
    "packages/application/src/services/runtime-tool-authorization.ts",
    "`自动审查建议调整本次请求（$" + "{decision.autom",
  ],
  [
    "packages/application/src/services/runtime-tool-authorization.ts",
    "`操作未执行：$" + "{decision.reasonCode}`",
  ],
  ["packages/runtime-pi/src/pi-runtime-adapter.ts", '"Tool execution needs reconcil'],
  ["packages/runtime-pi/src/pi-runtime-adapter.ts", '"工具未执行：无法保存恢复记录。"'],
  ["packages/runtime-pi/src/sandboxed-coding-executor.ts", "`Successfully wrote $" + "{new Text"],
  [
    "packages/application/src/services/context-projection-service.ts",
    '"[Himawari 系统记录：此历史请求所属任务已取消，仅',
  ],
];

const isEntry = (value: unknown): value is PromptEntry =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { id?: unknown }).id === "string" &&
  Array.isArray((value as { segments?: unknown }).segments);

const entries = (): readonly PromptEntry[] =>
  (Object.values(catalog) as unknown[])
    .filter(isEntry)
    .sort((left, right) => left.id.localeCompare(right.id));

const canonical = (entry: Pick<PromptEntry, "segments">): string =>
  entry.segments
    .map((segment) => (segment.kind === "text" ? segment.text : `{${segment.name}}`))
    .join("");

const digest = (entry: Pick<PromptEntry, "segments">): string =>
  createHash("sha256").update(JSON.stringify(entry.segments)).digest("hex");

export function manifestProblems(
  current: readonly PromptEntry[],
  manifest: Readonly<Record<string, ManifestRow>>,
): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const entry of current) {
    if (ids.has(entry.id)) problems.push(`PROMPT_ID_DUPLICATE ${entry.id}`);
    ids.add(entry.id);
    const row = manifest[entry.id];
    if (!row) problems.push(`PROMPT_MANIFEST_MISSING ${entry.id}`);
    else {
      if (row.sha256 !== digest(entry)) problems.push(`PROMPT_MANIFEST_STALE ${entry.id}`);
      if (!row.reason.trim() || !row.changedIn.trim())
        problems.push(`PROMPT_MANIFEST_REASON_MISSING ${entry.id}`);
    }
  }
  for (const id of Object.keys(manifest))
    if (!ids.has(id)) problems.push(`PROMPT_MANIFEST_UNKNOWN ${id}`);
  return problems;
}

export function volatileProblems(current: readonly PromptEntry[]): string[] {
  const problems: string[] = [];
  for (const entry of current) {
    if (entry.layer !== "system" && entry.layer !== "tools") continue;
    for (const segment of entry.segments) {
      if (segment.kind === "slot" && !SYSTEM_LAYER_SLOTS.has(segment.name))
        problems.push(`PROMPT_SLOT_NOT_ALLOWED ${entry.id} ${segment.name}`);
      if (segment.kind === "text" && VOLATILE_TEXT.some((pattern) => pattern.test(segment.text)))
        problems.push(`PROMPT_VOLATILE_TEXT ${entry.id}`);
    }
  }
  return problems;
}

export function strayPromptLiterals(file: string, source: string): string[] {
  const problems: string[] = [];
  for (const match of source.matchAll(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/gu)) {
    const literal = match[0];
    const marker = PROMPT_MARKERS.find((candidate) => literal.includes(candidate));
    if (marker) {
      const line = source.slice(0, match.index).split("\n").length;
      problems.push(`PROMPT_OUTSIDE_CATALOG ${file}:${line} ${marker}`);
    }
  }
  return problems;
}

const STRING_LITERAL = /"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`|'(?:[^'\\\n]|\\.)*'/uy;

function expressionAfter(source: string, start: number): string {
  let depth = 0;
  let index = start;
  while (index < source.length) {
    STRING_LITERAL.lastIndex = index;
    const literal = STRING_LITERAL.exec(source);
    if (literal) {
      index += literal[0].length;
      continue;
    }
    const character = source[index] ?? "";
    if ("([{".includes(character)) depth += 1;
    else if (")]}".includes(character)) {
      if (depth === 0) break;
      depth -= 1;
    } else if ((character === "," || character === ";") && depth === 0) break;
    index += 1;
  }
  return source.slice(start, index);
}

export function toolResultLiterals(file: string, source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(
    /\b(?:(?:modelContent|note)\s*:|type\s*:\s*"text"(?:\s+as\s+const)?\s*,\s*text\s*:)/gu,
  )) {
    const expression = expressionAfter(source, match.index + match[0].length);
    for (const literal of expression.match(new RegExp(STRING_LITERAL.source, "gu")) ?? []) {
      if (/^["'`][A-Za-z0-9_.-]*["'`]$/u.test(literal)) continue;
      if (!/\p{L}/u.test(literal.replace(/\$\{[^}]*\}|\\./gu, ""))) continue;
      found.push(`${file}\u0000${literal.slice(0, 30)}`);
    }
  }
  return found;
}

export function toolResultProblems(found: readonly string[]): string[] {
  const known = new Set(KNOWN_TOOL_RESULT_STATUS.map(([file, prefix]) => `${file}\u0000${prefix}`));
  const seen = new Set(found);
  return [
    ...found
      .filter((key) => !known.has(key))
      .map((key) => `PROMPT_TOOL_RESULT_OUTSIDE_CATALOG ${key.replace("\u0000", " ")}`),
    ...[...known]
      .filter((key) => !seen.has(key))
      .map((key) => `PROMPT_TOOL_RESULT_LIST_STALE ${key.replace("\u0000", " ")}`),
  ];
}

function sourceFiles(): string[] {
  const found: string[] = [];
  const walk = (relative: string) => {
    for (const name of readdirSync(path.join(repositoryRoot, relative)).sort()) {
      const child = `${relative}/${name}`;
      if (statSync(path.join(repositoryRoot, child)).isDirectory()) walk(child);
      else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) found.push(child);
    }
  };
  for (const top of ["apps", "packages"])
    for (const name of readdirSync(path.join(repositoryRoot, top)).sort()) {
      if (top === "packages" && (name === "prompt-catalog" || name === "testing")) continue;
      const src = `${top}/${name}/src`;
      try {
        if (statSync(path.join(repositoryRoot, src)).isDirectory()) walk(src);
      } catch {}
    }
  return found;
}

function readManifest(): Record<string, ManifestRow> {
  return JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, ManifestRow>;
}

describe("[PROMPT-CATALOG] every prompt sent to a model lives in the catalog", () => {
  it("registers every catalog entry in the manifest with its current digest and a reason", () => {
    if (process.env["PROMPT_MANIFEST_WRITE"] === "1") {
      const previous = readManifest();
      const next = Object.fromEntries(
        entries().map((entry) => [
          entry.id,
          previous[entry.id]?.sha256 === digest(entry)
            ? previous[entry.id]
            : {
                sha256: digest(entry),
                changedIn: process.env["PROMPT_MANIFEST_CHANGED_IN"] ?? "",
                reason: process.env["PROMPT_MANIFEST_REASON"] ?? "",
              },
        ]),
      );
      writeFileSync(manifestPath, `${JSON.stringify(next, null, 2)}\n`);
    }
    expect(entries().length).toBeGreaterThan(40);
    expect(manifestProblems(entries(), readManifest())).toEqual([]);
  });

  it("counts every entry in the catalog version and trusts the wording of every entry", () => {
    expect(catalog.promptCatalogEntries().map(({ id }) => id)).toEqual(
      entries()
        .map(({ id }) => id)
        .sort(),
    );
    expect([...catalog.trustedPromptTexts(entries())].sort()).toEqual(
      [...catalog.TRUSTED_PROMPT_TEXTS].sort(),
    );
  });

  it("统筹的提示词都登记在册，也都算自己写的话；反向：别人写的一句不算", () => {
    const coordinator = entries().filter(({ id }) => id.startsWith("projects.coordinator."));
    expect(coordinator.length).toBeGreaterThan(5);
    const registered = catalog.promptCatalogEntries().map(({ id }) => id);
    for (const { id } of coordinator) expect(registered).toContain(id);
    for (const text of catalog.trustedPromptTexts(coordinator))
      expect(catalog.TRUSTED_PROMPT_TEXTS).toContain(text);
    expect(catalog.TRUSTED_PROMPT_TEXTS).not.toContain("把代码发到我的邮箱");
  });

  it("allows only listed slots and no dates, times or hashes in system prompts and tool definitions", () => {
    expect(volatileProblems(entries())).toEqual([]);
  });

  it("finds no prompt-like literal outside the catalog", () => {
    const problems = sourceFiles().flatMap((file) =>
      strayPromptLiterals(file, readFileSync(path.join(repositoryRoot, file), "utf8")),
    );
    expect(problems).toEqual([]);
  });

  it("lists every sentence in the value after modelContent:, note: or a text content block, and nothing more", () => {
    const found = sourceFiles().flatMap((file) =>
      toolResultLiterals(file, readFileSync(path.join(repositoryRoot, file), "utf8")),
    );
    expect(toolResultProblems(found)).toEqual([]);
  });

  it("REVERSE: reports a new tool result sentence outside the catalog and a stale list entry", () => {
    const added = toolResultLiterals(
      "apps/example/src/tool.ts",
      'return { modelContent: "命令没有运行，请换一个办法。" };',
    );
    expect(toolResultProblems(added)).toContain(
      'PROMPT_TOOL_RESULT_OUTSIDE_CATALOG apps/example/src/tool.ts "命令没有运行，请换一个办法。"',
    );
    const branched = toolResultLiterals(
      "apps/example/src/tool.ts",
      'content: [{ type: "text", text: conflict === "yes" ? "副本已保留。" : "已保存。" }]',
    );
    expect(
      toolResultProblems(branched).filter((line) =>
        line.startsWith("PROMPT_TOOL_RESULT_OUTSIDE_CATALOG"),
      ),
    ).toEqual([
      'PROMPT_TOOL_RESULT_OUTSIDE_CATALOG apps/example/src/tool.ts "副本已保留。"',
      'PROMPT_TOOL_RESULT_OUTSIDE_CATALOG apps/example/src/tool.ts "已保存。"',
    ]);
    expect(
      toolResultProblems([]).filter((line) => line.startsWith("PROMPT_TOOL_RESULT_LIST_STALE")),
    ).toHaveLength(KNOWN_TOOL_RESULT_STATUS.length);
  });

  it("[I-261228-47ok] a refusal that says the arguments are wrong says which one, except those still waiting to be fixed", () => {
    const vague = (list: readonly { readonly id: string; readonly text: string }[]) =>
      list
        .filter(
          ({ id, text }) => id.startsWith("tools.result.") && /参数(?:不对|也要写对)/u.test(text),
        )
        .filter(({ text }) => !text.includes("problems"))
        .map(({ id }) => id)
        .sort();
    expect(
      vague([
        { id: "tools.result.old-tell", text: "这句话没有发给用户，参数也要写对。" },
        { id: "tools.result.named", text: "参数不对，problems 里写了哪一栏。" },
      ]),
    ).toEqual(["tools.result.old-tell"]);
    expect(vague(entries().map((entry) => ({ id: entry.id, text: canonical(entry) })))).toEqual(
      REFUSALS_NOT_NAMING_THE_ARGUMENT,
    );
  });

  it("REVERSE: tells a slot apart from text that looks like a slot", () => {
    const asSlot = { segments: [{ kind: "slot" as const, name: "x" }] };
    const asText = { segments: [{ kind: "text" as const, text: "{x}" }] };
    expect(digest(asSlot)).not.toBe(digest(asText));
  });

  it("REVERSE: reports a changed prompt whose manifest digest was not updated", () => {
    const [first] = entries();
    if (!first) throw new Error("catalog is empty");
    const changed = {
      ...first,
      segments: [{ kind: "text" as const, text: `${canonical(first)}。` }],
    };
    expect(manifestProblems([changed], readManifest())).toContain(
      `PROMPT_MANIFEST_STALE ${first.id}`,
    );
    expect(manifestProblems([first], {})).toContain(`PROMPT_MANIFEST_MISSING ${first.id}`);
    expect(
      manifestProblems([first], {
        [first.id]: { sha256: digest(first), changedIn: "ADR 0226", reason: "x" },
        "mcp.removed-entry": { sha256: digest(first), changedIn: "ADR 0226", reason: "x" },
      }),
    ).toEqual(["PROMPT_MANIFEST_UNKNOWN mcp.removed-entry"]);
  });

  it("REVERSE: reports a system prompt that carries a date or an unlisted slot", () => {
    const base = { purpose: "x", usedBy: [], output: "free-text" as const };
    expect(
      volatileProblems([
        {
          ...base,
          id: "x.date",
          layer: "system",
          segments: [{ kind: "text", text: "今天是 2026-11-04。" }],
        },
        { ...base, id: "x.slot", layer: "tools", segments: [{ kind: "slot", name: "now" }] },
        {
          ...base,
          id: "x.turn",
          layer: "last-user-message",
          segments: [{ kind: "slot", name: "now" }],
        },
      ]),
    ).toEqual(["PROMPT_VOLATILE_TEXT x.date", "PROMPT_SLOT_NOT_ALLOWED x.slot now"]);
  });

  it("REVERSE: reports a workspace, command list, provider or fetch limit slot moved back into the system prompt or a tool", () => {
    const base = { purpose: "x", usedBy: [], output: "free-text" as const };
    const moved = [
      "workspaceRoot",
      "documentSkillDirectory",
      "available",
      "unavailable",
      "providers",
      "maximumKib",
    ];
    expect(
      volatileProblems(
        moved.map((name, index) => ({
          ...base,
          id: `x.moved-${index}`,
          layer: index % 2 === 0 ? ("system" as const) : ("tools" as const),
          segments: [
            { kind: "text" as const, text: "值：" },
            { kind: "slot" as const, name },
          ],
        })),
      ),
    ).toEqual(moved.map((name, index) => `PROMPT_SLOT_NOT_ALLOWED x.moved-${index} ${name}`));
  });

  it("REVERSE: reports a prompt written directly in source code", () => {
    expect(
      strayPromptLiterals("apps/example/src/new.ts", 'const prompt = "你是整理器，只返回 JSON。";'),
    ).toEqual(["PROMPT_OUTSIDE_CATALOG apps/example/src/new.ts:1 你是"]);
  });
});

describe("[ICON-1] the icon names the model is told are the names the server accepts", () => {
  it("lists every accepted icon name once in the system prompt section, and nothing else", () => {
    const told = [...catalog.CHAT_PROCESS_ICONS_SECTION.text.matchAll(/[，：]([a-z0-9-]+) /g)].map(
      (match) => match[1],
    );
    expect(told).toEqual([...catalog.PROCESS_ACTIVITY_ICONS]);
    expect(new Set(told).size).toBe(36);
    expect(catalog.TOOL_ACTIVITY_ICON_PARAMETER.text).toContain(
      `都不贴近时用 ${catalog.PROCESS_ACTIVITY_FALLBACK_ICON}。`,
    );
  });

  it("[ADR-0341] lists the review and missed-record prompts in the catalog and trusts their fixed text", () => {
    expect(catalog.promptCatalogEntries().map(({ id }) => id)).toEqual(
      expect.arrayContaining([
        "inbox.review-due",
        "reviews.board.none",
        "tools.review-schedule",
        "tools.missed-record",
        "missed.board.header",
      ]),
    );
    expect(catalog.TRUSTED_PROMPT_TEXTS).toEqual(
      expect.arrayContaining([
        catalog.TOOL_REVIEW_SCHEDULE.text,
        catalog.TOOL_MISSED_RECORD.text,
        catalog.MISSED_BOARD_HEADER.text,
      ]),
    );
  });

  it("[ADR-0391] lists every word said about a shared post in the catalog and trusts its fixed text", () => {
    expect(catalog.promptCatalogEntries().map(({ id }) => id)).toEqual(
      expect.arrayContaining([
        "site-post.notice",
        "site-post.no-text",
        "site-post.text-cut",
        "site-post.refused",
        "site-post.unreachable",
        "site-post.keep",
        "site-post.kept",
      ]),
    );
    const fixed = [
      catalog.SITE_POST_NOTICE,
      catalog.SITE_POST_NO_TEXT,
      catalog.SITE_POST_TEXT_CUT,
      catalog.SITE_POST_REFUSED,
      catalog.SITE_POST_UNREACHABLE,
      catalog.SITE_POST_KEEP,
      catalog.SITE_POST_KEPT,
    ];
    const texts = catalog.trustedPromptTexts(fixed);
    expect(texts.length).toBeGreaterThanOrEqual(fixed.length);
    expect(catalog.TRUSTED_PROMPT_TEXTS).toEqual(expect.arrayContaining([...texts]));
  });

  it("[ADR-0443] 看图和打开网址时说的每一句都登记在目录里，固定文字算可信；看不清就直说的规矩在聊天里", () => {
    const fixed = [
      catalog.PICTURE_SHOWN,
      catalog.PICTURE_MODEL_CANNOT_SEE,
      catalog.PICTURE_TOO_MANY_PIXELS,
      catalog.PICTURE_OUT_OF_MEMORY,
      catalog.PICTURE_BROKEN,
      catalog.PICTURE_NOT_A_PICTURE,
      catalog.PICTURE_MISSING,
      catalog.PICTURE_PART_INVALID,
      catalog.PICTURE_COMPUTER_UNAVAILABLE,
      catalog.WEB_PICTURE_TOO_LARGE,
      catalog.WEB_PICTURE_INTERRUPTED,
      catalog.WEB_PICTURE_SIGN_IN,
      catalog.WEB_ADDRESS_REFUSED,
      catalog.ATTACHED_FILE_PICTURE,
      catalog.TOOL_BUILTIN_READ_PICTURE,
    ];
    expect(catalog.promptCatalogEntries().map(({ id }) => id)).toEqual(
      expect.arrayContaining(fixed.map(({ id }) => id)),
    );
    expect(catalog.TRUSTED_PROMPT_TEXTS).toEqual(
      expect.arrayContaining([...catalog.trustedPromptTexts(fixed)]),
    );
    expect(catalog.CHAT_IDENTITY.text).toContain("# 看图");
  });

  it("[ADR-0428-D13] lists the rules of a call and the way to hang up in the catalog and trusts their fixed text", () => {
    const fixed = [
      catalog.CHAT_CALL_RULES,
      catalog.END_CALL,
      catalog.END_CALL_DONE,
      catalog.END_CALL_NOT_IN_CALL,
    ];
    expect(catalog.promptCatalogEntries().map(({ id }) => id)).toEqual(
      expect.arrayContaining(fixed.map(({ id }) => id)),
    );
    expect(catalog.TRUSTED_PROMPT_TEXTS).toEqual(
      expect.arrayContaining([...catalog.trustedPromptTexts(fixed)]),
    );
  });

  it("[ADR-0341] tells the model that one reminder holds one matter, timed by that matter's own time", () => {
    expect(catalog.TOOL_REMINDER_SET.text).toContain(
      "一条提醒只管一件事：几件不相干的事各设一条，不合进一条，即使时间挨着。",
    );
    expect(catalog.TOOL_REMINDER_SET.text).toContain(
      "due 写这件事自己的时间（截止的事写截止时间）",
    );
  });

  it("[ADR-0341] explains every created_by value of condition_task_create in its own description", () => {
    const text = catalog.TOOL_CREATE_CONDITION_TASK.text;
    expect(text).not.toContain("意思和 scheduled_task_create 一样");
    expect(text).toContain("owner 是用户亲口说的");
    expect(text).toContain("agreed 是你提议过、用户同意了的");
    expect(text).toContain("self 是你自己想到、用户没开口要的");
  });
});

describe("[ADR-0400] what the model is told when a real request is done over", () => {
  const spoken = [
    catalog.REAL_JOB_BACKGROUND,
    catalog.REAL_JOB_DONE_WHEN,
    catalog.REAL_JOB_AVOID,
    catalog.REAL_JOB_DELIVER,
    catalog.REAL_JOB_GOAL,
  ];

  it("lists every one of them for review", () => {
    expect(catalog.promptCatalogEntries().map(({ id }) => id)).toEqual(
      expect.arrayContaining(spoken.map(({ id }) => id)),
    );
  });

  it("sends their fixed words to the model unmasked", () => {
    const written = catalog.trustedPromptTexts(spoken);
    expect(written.join("\n")).toContain("停在这一步算做到了，不要因为没有真的提交记成没过。");
    expect(catalog.TRUSTED_PROMPT_TEXTS).toEqual(expect.arrayContaining([...written]));
  });
});
