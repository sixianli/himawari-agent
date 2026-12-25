import * as application from "@himawari-agent/application";
import { fixedTimeZone } from "@himawari-agent/application";
import type { PromptEntry } from "@himawari-agent/prompt-catalog";
import * as catalog from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import * as mentions from "../src/production-chat-mentions.js";
import { parseFileLabels } from "../src/production-file-labels.js";
import * as capture from "../src/production-memory-candidates.js";
import * as cascade from "../src/production-memory-cascade.js";
import * as classification from "../src/production-memory-classification.js";
import * as dream from "../src/production-memory-dream.js";

const message = "我下周三要去大阪出差，记得提醒我前一天订酒店。";
const memory = {
  kind: "commitment",
  decision: "create",
  text: "主人下周三去大阪出差，前一天要订酒店",
  classification: "private",
  confidence: 950,
  category: "plan",
  importance: 600,
  entities: ["大阪"],
  quote: "我下周三要去大阪出差",
};

const captured = (output: string) =>
  capture.parseMemoryCandidates({
    timeZone: fixedTimeZone("UTC"),
    output,
    sourceRef: "payload-source",
    sourceClassification: "private",
    existingIds: new Set(),
    ownerMessage: message,
  });

const isEntry = (value: unknown): value is PromptEntry =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { id?: unknown }).id === "string" &&
  Array.isArray((value as { segments?: unknown }).segments);

const PARSERS: Readonly<Record<string, unknown>> = {
  parseMemoryCandidates: capture.parseMemoryCandidates,
  parseSupportVerdict: capture.parseSupportVerdict,
  parseMemoryClassifications: classification.parseMemoryClassifications,
  parseImportSplit: classification.parseImportSplit,
  parseChatMentions: mentions.parseChatMentions,
  parseCascade: cascade.parseCascade,
  parseDream: dream.parseDream,
  parseJudgment: application.parseJudgment,
  parseAutomaticReviewDecision: application.parseAutomaticReviewDecision,
  parseGeneratedQuestion: application.parseGeneratedQuestion,
  parseJudgeVerdict: application.parseJudgeVerdict,
  parseLeakVerdict: application.parseLeakVerdict,
  parsePrereview: application.parsePrereview,
  parsePerceptionExtraction: application.parsePerceptionExtraction,
  parseRuleReviewAnswer: application.parseRuleReviewAnswer,
  parseFileLabels,
  parsePhoneDraft: application.parsePhoneDraft,
};

describe("[PROMPT-CONTRACT] background prompts and the parsers that read their answers", () => {
  it("names a real parser for every catalog prompt that asks for a structured answer", () => {
    const structured = (Object.values(catalog) as unknown[])
      .filter(isEntry)
      .filter((entry) => entry.output === "json" || entry.output === "structured-choice");
    const problems = structured.flatMap((entry) => {
      if (entry.parser === undefined) return [`NO_PARSER ${entry.id}`];
      return typeof PARSERS[entry.parser] === "function"
        ? []
        : [`UNKNOWN_PARSER ${entry.id} ${entry.parser}`];
    });
    expect(problems).toEqual([]);
    expect(structured.map(({ id }) => id).sort()).toEqual(
      [
        "authorization.outbound-content-question",
        "authorization.outside-effect-question",
        "authorization.owner-intent-question",
        "authorization.purchase-details-question",
        "authorization.purchase-goods-question",
        "authorization.purchase-items-question",
        "authorization.purchase-now-question",
        "authorization.purchase-once-question",
        "authorization.purchase-open-question",
        "authorization.purchase-order-question",
        "authorization.purchase-plain-question",
        "authorization.purchase-stored-question",
        "authorization.purchase-terms-question",
        "authorization.purchase-total-question",
        "authorization.signed-in-site-question",
        "authorization.submission-plain-question",
        "authorization.submission-ready-question",
        "authorization.submission-same-question",
        "authorization.submission-sign-up-note",
        "authorization.submission-sign-up-question",
        "authorization.submission-sign-up-unsaid-question",
        "authorization.submission-step-question",
        "authorization.submission-unsaid-question",
        "authorization.task-brief-question",
        "authorization.web-request-question",
        "chat.mentions",
        "eval.real-memory.judge",
        "eval.real-memory.leak-judge",
        "eval.real-memory.question",
        "files.labels",
        "judgment.one-of-several",
        "memory.cascade",
        "memory.cascade.imported",
        "memory.cascade.rules",
        "perception.extract",
        "memory.classification",
        "memory.confirmation-judge",
        "memory.dream",
        "memory.import-duplicate-question",
        "memory.import.split",
        "phone.agreement-question",
        "phone.confirmation-question",
        "phone.facts-question",
        "phone.talk-rules",
        "review.prereview",
        "rule.review",
        "run-ending.proof-question",
        "run-ending.question",
        "voice.sight-question",
      ].sort(),
    );
  });

  it("file labels: accepts the example JSON the prompt shows, keeps only files it was asked about, and rejects plain text", () => {
    const example = catalog.FILE_LABELS.text.match(/(\{"files":\[\{.*?\}\]\})/u)?.[1];
    expect(example).toBeDefined();
    expect([...parseFileLabels(`\`\`\`json\n${example}\n\`\`\``, ["..."])]).toEqual([
      ["...", { title: "...", role: "result" }],
    ]);
    expect(() => parseFileLabels(example ?? "", ["other"])).toThrow("FILE_LABELS_RESPONSE_INVALID");
    expect(() => parseFileLabels("都是成品。", ["..."])).toThrow("FILE_LABELS_RESPONSE_INVALID");
  });

  it("dream: accepts the example JSON the prompt shows, also inside a Markdown fence, and rejects plain text", () => {
    const example = catalog.MEMORY_DREAM.text.match(/(\{"changes":\[\{.*?\}\]\})。/u)?.[1];
    expect(example).toBeDefined();
    const shown = { numbers: new Set([3, 5, 7]), checks: new Set([7]) };
    const parsed = dream.parseDream({ output: example ?? "", ...shown });
    expect(parsed.changes.map(({ action }) => action)).toEqual([
      "check",
      "save",
      "update",
      "forget",
    ]);
    expect(parsed.invalid).toBe(0);
    expect(
      dream.parseDream({ output: `\`\`\`json\n${example}\n\`\`\``, ...shown }).changes,
    ).toHaveLength(4);
    expect(
      dream.parseDream({
        output: JSON.stringify({ changes: [{ action: "check", number: 3, supported: true }] }),
        ...shown,
      }),
    ).toMatchObject({ changes: [], invalid: 1 });
    expect(dream.parseDream({ output: '{"changes":[]}', numbers: new Set() }).changes).toEqual([]);
    expect(() => dream.parseDream({ output: "好的，整理完了。", numbers: new Set() })).toThrow(
      "MEMORY_DREAM_RESPONSE_INVALID",
    );
    expect(
      dream.parseDream({
        output: JSON.stringify({
          changes: [
            { action: "forget", number: 3, duplicateOf: 5 },
            { action: "forget", number: 5, duplicateOf: 3 },
            { action: "update", number: 9, text: "x", quote: "主人说的原话" },
          ],
        }),
        numbers: new Set([3, 5]),
      }),
    ).toMatchObject({ changes: [], invalid: 3 });
  });

  it("cascade: accepts the example JSON the prompt shows, keeps each action to its kind of memory, and rejects plain text", () => {
    const example = catalog.MEMORY_CASCADE.text.match(/(\{"changes":\[\{.*?\}\]\})。/u)?.[1];
    expect(example).toBeDefined();
    const sets = { derived: new Set([7, 9]), related: new Set([12]) };
    const parsed = cascade.parseCascade({ output: example ?? "", ...sets });
    expect(parsed.changes.map(({ action }) => action)).toEqual(["update", "stale", "unsure"]);
    expect(parsed.invalid).toBe(0);
    expect(
      cascade.parseCascade({ output: `\`\`\`json\n${example}\n\`\`\``, ...sets }).changes,
    ).toHaveLength(3);
    expect(() => cascade.parseCascade({ output: "都不用改。", ...sets })).toThrow(
      "MEMORY_CASCADE_RESPONSE_INVALID",
    );
    expect(
      cascade.parseCascade({
        output: JSON.stringify({
          changes: [
            { number: 12, action: "stale" },
            { number: 9, action: "unsure" },
            { number: 7, action: "update", text: " " },
            { number: 3, action: "update", text: "x" },
            { number: 9, action: "stale" },
            { number: 9, action: "stale" },
          ],
        }),
        ...sets,
      }),
    ).toMatchObject({ changes: [{ number: 9, action: "stale" }], invalid: 5 });
  });

  it("[ADR-0318-rules] cascade: reads the rule items the rules section shows, only for rules it was given, once each", () => {
    const shown = catalog.MEMORY_CASCADE_RULES.text.match(
      /(\{"rule":"R1".*?\}) 或 (\{"rule":"R2".*?\})。/u,
    );
    expect(shown).not.toBeNull();
    const update = {
      rule: "R1",
      action: "update",
      type: "mail_must_notify",
      params: { senderDomains: ["new.example"] },
      summary: "新公司的来信要提醒我",
    };
    const parsed = cascade.parseCascade({
      output: JSON.stringify({
        changes: [
          update,
          JSON.parse(shown?.[2] ?? "{}"),
          { rule: "R3", action: "unsure" },
          { rule: "R1", action: "unsure" },
          { rule: "R2", action: "stale" },
        ],
      }),
      derived: new Set(),
      related: new Set(),
      rules: new Set(["R1", "R2"]),
      restore: (text) => text.replace("new.example", "tokyo.example"),
    });
    expect(parsed.rules).toEqual([
      {
        action: "update",
        rule: "R1",
        proposal: {
          type: "mail_must_notify",
          params: { senderDomains: ["tokyo.example"] },
          summary: "新公司的来信要提醒我",
        },
      },
      { action: "unsure", rule: "R2" },
    ]);
    expect(parsed.invalid).toBe(3);
    expect(
      cascade.parseCascade({
        output: JSON.stringify({ changes: [update] }),
        derived: new Set(),
        related: new Set(),
      }),
    ).toMatchObject({ rules: [], invalid: 1 });
  });

  it("memory capture: accepts the JSON the prompt asks for, also inside a Markdown fence", () => {
    expect(captured(JSON.stringify({ memories: [memory] })).candidates).toHaveLength(1);
    expect(
      captured(`\`\`\`json\n${JSON.stringify({ memories: [memory] })}\n\`\`\``).candidates,
    ).toHaveLength(1);
    expect(captured(JSON.stringify({ memories: [] })).returnedNone).toBe(true);
  });

  it("memory capture: rejects a renamed top-level key, a missing field and plain text", () => {
    expect(() => captured(JSON.stringify({ items: [memory] }))).toThrow(
      "MEMORY_CAPTURE_RESPONSE_INVALID",
    );
    const { text: _text, ...withoutText } = memory;
    const missing = captured(JSON.stringify({ memories: [withoutText] }));
    expect(missing.candidates).toHaveLength(0);
    expect(missing.invalidCandidates).toBe(1);
    expect(() => captured("好的，我记下了。")).toThrow("MEMORY_CAPTURE_RESPONSE_INVALID");
  });

  it("memory classification: accepts the items JSON the prompt asks for and rejects anything else", () => {
    const example = JSON.stringify({
      items: [{ id: "0", category: "preference" }],
    });
    expect(classification.parseMemoryClassifications(example, ["0"]).get("0")).toEqual({
      category: "preference",
      failed: false,
    });
    expect(
      classification.parseMemoryClassifications(`\`\`\`json\n${example}\n\`\`\``, ["0"]).size,
    ).toBe(1);
    expect(
      classification
        .parseMemoryClassifications(
          JSON.stringify({
            items: [{ id: "0", category: "health", classification: "sensitive", topic: "health" }],
          }),
          ["0"],
        )
        .get("0"),
    ).toEqual({ category: "health", failed: false });
    expect(() => classification.parseMemoryClassifications("好的", ["0"])).toThrow(
      "MEMORY_CLASSIFICATION_RESPONSE_INVALID",
    );
    expect(
      classification.parseMemoryClassifications(
        JSON.stringify({ items: [{ id: "9", category: "preference" }] }),
        ["0"],
      ).size,
    ).toBe(0);
  });

  it("[ADR-0318-import] import split: reads the memories JSON the prompt shows, drops empty or overlong items, files unknown kinds as other, and rejects plain text", () => {
    const example = catalog.MEMORY_IMPORT_SPLIT.text.match(/(\{"memories":\[\{.*?\}\]\})。/u)?.[1];
    expect(example).toBeDefined();
    expect(classification.parseImportSplit(example ?? "")).toEqual([
      { text: "...", category: "identity" },
    ]);
    const answer = JSON.stringify({
      memories: [
        { text: " 主人住在东京 ", category: "identity" },
        { text: "主人喜欢抹茶", category: "favorite-drink" },
        { text: "", category: "preference" },
        { text: "长".repeat(classification.IMPORT_SPLIT_TEXT_MAXIMUM + 1), category: "other" },
        "主人养猫",
      ],
    });
    expect(classification.parseImportSplit(`\`\`\`json\n${answer}\n\`\`\``)).toEqual([
      { text: "主人住在东京", category: "identity" },
      { text: "主人喜欢抹茶", category: "other" },
    ]);
    expect(classification.parseImportSplit('{"memories":[]}')).toEqual([]);
    expect(() => classification.parseImportSplit("好的")).toThrow(
      "MEMORY_IMPORT_SPLIT_RESPONSE_INVALID",
    );
    expect(() => classification.parseImportSplit('{"items":[]}')).toThrow(
      "MEMORY_IMPORT_SPLIT_RESPONSE_INVALID",
    );
  });

  it("[ADR-0318-import] import split: cuts a long paste at line ends, cuts a line longer than a piece, and drops blank pieces", () => {
    expect(classification.importSplitChunks("一二三\n四五六\n七八九", 8)).toEqual([
      "一二三\n四五六",
      "七八九",
    ]);
    expect(classification.importSplitChunks("一二三四五六七", 3)).toEqual([
      "一二三",
      "四五六",
      "七",
    ]);
    expect(classification.importSplitChunks("\n  \n", 10)).toEqual([]);
  });

  it("[P4-5] real eval question: accepts the JSON the prompt asks for, also inside a Markdown fence", () => {
    const sources = { memory: "主人住在大阪市北区。", quote: "我家在大阪北区" };
    const answer = JSON.stringify({
      question: "我现在住在哪个城市？",
      kind: "fact",
      abstainQuestion: "我妹妹住在哪个城市？",
    });
    expect(application.parseGeneratedQuestion(answer, sources)).toMatchObject({ kind: "fact" });
    expect(
      application.parseGeneratedQuestion(`\`\`\`json\n${answer}\n\`\`\``, sources),
    ).toMatchObject({
      kind: "fact",
    });
    expect(
      application.parseGeneratedQuestion(
        JSON.stringify({ question: null, kind: null, abstainQuestion: null }),
        sources,
      ),
    ).toEqual({ rejected: "declined" });
  });

  it("[P4-5] real eval question and judge: reject a renamed key and plain text", () => {
    const sources = { memory: "主人住在大阪市北区。", quote: "我家在大阪北区" };
    expect(
      application.parseGeneratedQuestion(JSON.stringify({ q: "我住哪？", kind: "fact" }), sources),
    ).toEqual({ rejected: "question_invalid" });
    expect(application.parseGeneratedQuestion("我住哪？", sources)).toEqual({
      rejected: "response_invalid",
    });
    expect(application.parseJudgeVerdict(JSON.stringify({ verdict: "correct" }))).toBe("correct");
    expect(application.parseJudgeVerdict(JSON.stringify({ result: "correct" }))).toBeNull();
    expect(application.parseJudgeVerdict("答对了")).toBeNull();
  });

  it("[iOS-5] perception extraction: accepts the JSON the prompt asks for and rejects a renamed list", () => {
    const answer = {
      candidates: [
        {
          text: "主人不吃香菜",
          category: "preference",
          confidence: 900,
          about: "owner",
          quote: "我不吃香菜",
          recordIds: ["perception:a"],
        },
      ],
      proposals: [{ what: "周六前替主人订位", quote: "得提前订位", recordIds: ["perception:b"] }],
      doneHints: [{ id: "reminder:a", quote: "已经发了", recordIds: ["perception:c"] }],
    };
    const parsed = application.parsePerceptionExtraction(JSON.stringify(answer), 12);
    expect(parsed).toMatchObject({ dropped: 0 });
    expect(parsed?.candidates).toHaveLength(1);
    expect(parsed?.proposals).toHaveLength(1);
    expect(parsed?.doneHints).toHaveLength(1);
    expect(
      application.parsePerceptionExtraction(JSON.stringify({ memories: answer.candidates }), 12)
        ?.candidates,
    ).toEqual([]);
    expect(application.parsePerceptionExtraction("没有值得记的。", 12)).toBeNull();
  });

  it("later mentions: keeps only rounds it was shown and quotes that were really said", () => {
    const later = [
      { id: "1", text: "围巾到货了，颜色比照片深" },
      { id: "2", text: "今天东京几度" },
    ];
    const answer = (found: unknown) => JSON.stringify({ mentions: found });
    const read = (output: string) => [...mentions.parseChatMentions(output, later)];
    expect(read(`\`\`\`json\n${answer([{ id: "1", quote: "围巾到货了" }])}\n\`\`\``)).toEqual([
      ["1", "围巾到货了"],
    ]);
    expect(
      read(
        answer([
          { id: "1", quote: "围巾是红的" },
          { id: "1", quote: "围巾到货了" },
          { id: "3", quote: "没有这一轮" },
          "不成形",
        ]),
      ),
    ).toEqual([["1", "围巾到货了，颜色比照片深"]]);
    expect(read(answer([]))).toEqual([]);
    expect(() => read("一轮都没有")).toThrow("CHAT_MENTIONS_RESPONSE_INVALID");
    expect(() => read('{"found":[]}')).toThrow("CHAT_MENTIONS_RESPONSE_INVALID");
  });
});

describe("[ADR-0376] prompts about the online computer", () => {
  it("are listed in the catalog and count as Himawari's own words", () => {
    expect(catalog.promptCatalogEntries()).toContain(catalog.ONLINE_PI_INSTRUCTIONS);
    expect(catalog.TRUSTED_PROMPT_TEXTS).toContain(catalog.ONLINE_PI_INSTRUCTIONS.text);
  });

  it("tell the model to go back through the tool that opened the computer", () => {
    expect(
      catalog.renderPrompt(catalog.PROJECT_LINE_FAILED, { times: "3", tool: "online_computer" }),
    ).toContain("用 online_computer 的 change");
    expect(catalog.TOOL_RESULT_SUBTHREAD_REJECTED.text).toContain(
      "project_manage 或 online_computer",
    );
  });
});
