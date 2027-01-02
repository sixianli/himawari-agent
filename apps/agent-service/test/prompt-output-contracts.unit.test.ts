import * as application from "@himawari-agent/application";
import type { PromptEntry } from "@himawari-agent/prompt-catalog";
import * as catalog from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import { parseAppToolWords } from "../src/app-tool-words.js";
import * as mentions from "../src/production-chat-mentions.js";
import { parseFileLabels } from "../src/production-file-labels.js";
import * as cascade from "../src/production-memory-cascade.js";
import * as classification from "../src/production-memory-classification.js";
import * as dream from "../src/production-memory-dream.js";
import { parseStepResults } from "../src/production-step-results.js";

const isEntry = (value: unknown): value is PromptEntry =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { id?: unknown }).id === "string" &&
  Array.isArray((value as { segments?: unknown }).segments);

const PARSERS: Readonly<Record<string, unknown>> = {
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
  parsePerceptionExtraction: application.parsePerceptionExtraction,
  parseAppToolWords,
  parseFileLabels,
  parseStepResults,
  parsePhoneDraft: application.parsePhoneDraft,
  readPhoneErrandDecision: application.readPhoneErrandDecision,
  readPhoneErrandCheck: application.readPhoneErrandCheck,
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
        "apps.tool-words",
        "authorization.memory-meaning-question",
        "authorization.memory-passage-question",
        "authorization.memory-store-file-question",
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
        "authorization.standing-request-question",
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
        "chat.message-effort-question",
        "chat.said-while-working.question",
        "chat.sent-away.question",
        "eval.real-memory.judge",
        "eval.real-memory.leak-judge",
        "eval.real-memory.question",
        "files.labels",
        "judgment.app-tool",
        "judgment.app-tool-call",
        "judgment.one-of-several",
        "judgment.opening-words",
        "judgment.opening-words-covered",
        "judgment.own-record",
        "judgment.recall-pick",
        "judgment.recall-pick-each",
        "judgment.recall-use",
        "looks.allowed-question",
        "memory.cascade",
        "memory.cascade.imported",
        "memory.classification",
        "memory.dream",
        "memory.import-conflict-question",
        "memory.import-duplicate-question",
        "memory.import.split",
        "perception.extract",
        "phone-errand.check",
        "phone-errand.eye",
        "phone.agreement-question",
        "phone.confirmation-question",
        "phone.facts-question",
        "phone.talk-rules",
        "run-ending.claim-question",
        "run-ending.proof-question",
        "run-ending.question",
        "steps.results",
        "view.danger-question",
        "view.watch-doing-question",
        "view.watch-waiting-question",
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

  it("app tool words: accepts the example JSON the prompt shows, and rejects plain text and program words", () => {
    const example = catalog.APP_TOOL_WORDS.text.match(/(\{"action":\{.*\}\]\})/u)?.[1];
    expect(example).toBeDefined();
    const said = { zh: "...", ja: "...", en: "..." };
    expect(parseAppToolWords(`\`\`\`json\n${example}\n\`\`\``)).toEqual({
      action: said,
      object: { path: "...", kind: said },
      shown: [{ path: "...", label: said }],
    });
    expect(() => parseAppToolWords("新建页面。")).toThrow("APP_TOOL_WORDS_RESPONSE_INVALID");
    expect(() =>
      parseAppToolWords(
        JSON.stringify({ action: { zh: "create_page", ja: "作る", en: "Create" }, shown: [] }),
      ),
    ).toThrow("APP_TOOL_WORDS_RESPONSE_INVALID");
  });

  it("phone errand: accepts the example JSON the prompt shows and rejects plain text", () => {
    const example = catalog.PHONE_ERRAND_EYE.text.split("\n")[2] ?? "";
    const word = { text: "通用", x: 10, y: 20, width: 40, height: 20 };
    const view = {
      width: 100,
      height: 200,
      words: Array.from({ length: 12 }, () => word),
      done: [],
    };
    expect(application.readPhoneErrandDecision(`\`\`\`json\n${example}\n\`\`\``, view)).toEqual({
      decision: {
        kind: "steps",
        last: "worked",
        risky: [[0.1, 0.1, 0.5, 0.2]],
        steps: [{ do: "tap", at: [0.3, 0.15] }],
        note: "点了“通用”",
        weight: "same_every_time",
      },
      checkFirst: null,
    });
    const follow = catalog.PHONE_ERRAND_EYE.text.match(/"follow":\{.*?\}/u)?.[0];
    const routes = [[{ do: "tap" }, { do: "type" }, { do: "enter" }, { do: "swipe" }]] as const;
    expect(
      application.readPhoneErrandDecision(`{"last":"none","note":"照走",${follow}}`, {
        ...view,
        routes,
      }).decision,
    ).toMatchObject({ kind: "follow", route: 0, count: 4, typed: ["美式"] });
    expect(() => application.readPhoneErrandDecision("点一下通用。", view)).toThrow(
      "PHONE_ERRAND_UNREADABLE",
    );
  });

  it("phone errand check: accepts the example JSON the prompt shows and rejects plain text", () => {
    const example = catalog.PHONE_ERRAND_CHECK.text.match(/(\{"commits".*?\})/u)?.[1];
    expect(application.readPhoneErrandCheck(example ?? "")).toEqual({
      commits: false,
      why: "只是放进购物车，还没到付款页",
    });
    expect(() => application.readPhoneErrandCheck("应该没事")).toThrow("PHONE_ERRAND_UNREADABLE");
  });

  it("step results: accepts the example JSON the prompt shows, keeps only steps it was asked about, and rejects plain text", () => {
    const example = catalog.STEP_RESULTS.text.match(/(\{"steps":\[\{.*?\}\]\})/u)?.[1];
    expect(example).toBeDefined();
    expect([...parseStepResults(`\`\`\`json\n${example}\n\`\`\``, ["1"])]).toEqual([
      ["1", { title: null, result: "..." }],
    ]);
    expect(() => parseStepResults(example ?? "", ["2"])).toThrow("STEP_RESULTS_RESPONSE_INVALID");
    expect(() => parseStepResults("都做完了。", ["1"])).toThrow("STEP_RESULTS_RESPONSE_INVALID");
  });

  it("dream: accepts the example JSON the prompt shows, also inside a Markdown fence, and rejects plain text", () => {
    const example = catalog.MEMORY_DREAM.text.match(/(\{"changes":\[\{.*?\}\]\})。/u)?.[1];
    expect(example).toBeDefined();
    const shown = { memories: [{ number: 3 }, { number: 5 }, { number: 7, check: true as const }] };
    const parsed = dream.parseDream({ output: example ?? "", ...shown });
    expect(parsed.changes.map(({ action, ordinal }) => [action, ordinal])).toEqual([
      ["save", 0],
      ["update", 1],
      ["void", 3],
      ["forget", 2],
    ]);
    expect(parsed.invalid).toBe(0);
    expect(
      dream.parseDream({ output: `\`\`\`json\n${example}\n\`\`\``, ...shown }).changes,
    ).toHaveLength(4);
    expect(
      dream.parseDream({
        output: JSON.stringify({ changes: [{ action: "void", number: 3 }] }),
        ...shown,
      }),
    ).toMatchObject({ changes: [], invalid: 1 });
    const nothing = { memories: [] };
    expect(dream.parseDream({ output: '{"changes":[]}', ...nothing }).changes).toEqual([]);
    expect(() => dream.parseDream({ output: "好的，整理完了。", ...nothing })).toThrow(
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
        memories: [{ number: 3 }, { number: 5 }],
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

  it("[ADR-0318-import] import split: reads the memories JSON the prompt shows, takes the words it came from out of the text by line number, drops empty, overlong or unplaced items, files unknown kinds as other, and rejects plain text", () => {
    const example = catalog.MEMORY_IMPORT_SPLIT.text.match(/(\{"memories":\[\{.*?\}\]\})。/u)?.[1];
    expect(example).toBeDefined();
    expect(classification.parseImportSplit(example ?? "", "原文第一行")).toEqual([
      { text: "...", category: "identity", passage: "原文第一行" },
    ]);
    const answer = JSON.stringify({
      memories: [
        { text: " 主人住在东京 ", category: "identity", lines: [1] },
        { text: "主人喜欢抹茶", category: "favorite-drink", lines: [3, 4] },
        { text: "", category: "preference", lines: [1] },
        {
          text: "长".repeat(classification.IMPORT_SPLIT_TEXT_MAXIMUM + 1),
          category: "other",
          lines: [1],
        },
        { text: "主人养狗", category: "other" },
        { text: "主人会滑雪", category: "other", lines: [5] },
        { text: "主人会潜水", category: "other", lines: [2] },
        "主人养猫",
      ],
    });
    const source = "- 现住东京\n\n- 饮料：抹茶\n  （每天一杯）";
    expect(classification.parseImportSplit(`\`\`\`json\n${answer}\n\`\`\``, source)).toEqual([
      { text: "主人住在东京", category: "identity", passage: "- 现住东京" },
      { text: "主人喜欢抹茶", category: "other", passage: "- 饮料：抹茶\n（每天一杯）" },
    ]);
    expect(classification.parseImportSplit('{"memories":[]}', source)).toEqual([]);
    expect(() => classification.parseImportSplit("好的", source)).toThrow(
      "MEMORY_IMPORT_SPLIT_RESPONSE_INVALID",
    );
    expect(() => classification.parseImportSplit('{"items":[]}', source)).toThrow(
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

  it("[ADR-0396] lists and trusts every prompt the catalog exports", () => {
    const listed = new Set(catalog.promptCatalogEntries().map(({ id }) => id));
    const exported = Object.values(catalog).flatMap((value) =>
      typeof value === "object" && "segments" in value ? [value as PromptEntry] : [],
    );
    const untrusted = exported.filter((entry) =>
      catalog
        .trustedPromptTexts([entry])
        .some((text) => !catalog.TRUSTED_PROMPT_TEXTS.includes(text)),
    );
    expect(exported.map(({ id }) => id)).toContain(catalog.MESSAGE_EFFORT_QUESTION.id);
    expect(exported.filter(({ id }) => !listed.has(id)).map(({ id }) => id)).toEqual([]);
    expect(untrusted.map(({ id }) => id)).toEqual([]);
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
