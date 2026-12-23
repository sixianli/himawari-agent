import {
  IMPORT_DUPLICATE_DEFAULTS,
  type MemoryEvidenceQuestion,
  memoryEvidenceConfirmer,
  type StandingRequestQuestion,
  standingRequestConfirmer,
} from "@himawari-agent/application";
import {
  MEMORY_IMPORT_CONFLICT_QUESTION,
  MEMORY_IMPORT_DUPLICATE_QUESTION,
  MEMORY_MEANING_QUESTION,
  MEMORY_PASSAGE_QUESTION,
  MEMORY_STORE_FILE_QUESTION,
  STANDING_REQUEST_QUESTION,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import { productionImportDuplicateChecker } from "../../apps/agent-service/src/production-memory-import-duplicates.js";
import { type JudgmentService, startJudgmentService } from "../fixtures/judgment-service.js";

let service: JudgmentService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
});

const SECRET = "Qz7mWx42Lp";
const MEANING: MemoryEvidenceQuestion = {
  asks: "meaning",
  ownerMessage: "我对花生过敏，昨晚又起疹子了。",
  saidOn: "2026-12-22",
  quote: "我对花生过敏",
  himawariBefore: null,
  memory: "用户对花生过敏",
};
const STORE_FILE: MemoryEvidenceQuestion = {
  asks: "store_file",
  conversation: [{ from: "user", text: "把这份存起来 [附件：memories.md]" }],
  fileName: "memories.md",
  passage: null,
};
const PASSAGE: MemoryEvidenceQuestion = {
  asks: "passage",
  fileName: "memories.md",
  fileStart: "# 关于用户",
  passage: `- 路由器密码是 ${SECRET}\n- 住在大阪`,
  memory: "用户住在大阪",
};
const RULE: StandingRequestQuestion = {
  change: "add",
  ownerMessage: "以后发票都转给会计。",
  quote: "以后发票都转给会计。",
  himawariBefore: null,
  rule: "收到发票就转给会计",
  existing: null,
};

describe("[ADR-0378] whether a memory is really what the source says", () => {
  it.each([
    ["the owner's words", MEANING, MEMORY_MEANING_QUESTION.text],
    ["a request to keep the file", STORE_FILE, MEMORY_STORE_FILE_QUESTION.text],
    ["a passage of the file", PASSAGE, MEMORY_PASSAGE_QUESTION.text],
  ])("asks about %s with its own question and masks secrets", async (_, question, instructions) => {
    service = await startJudgmentService({
      kinds: ["memoryEvidence"],
      answer: () => ({ choice: "yes", confidence: 80 }),
    });

    expect(await memoryEvidenceConfirmer(service.judge)?.(question)).toBe("confirmed");

    expect(service.asked).toHaveLength(1);
    expect(service.asked[0]?.system.startsWith(instructions)).toBe(true);
    const { asks: _asks, ...given } = question;
    expect(Object.keys(service.asked[0]?.data ?? {}).sort()).toEqual(Object.keys(given).sort());
    expect(JSON.stringify(service.asked)).not.toContain(SECRET);
  });

  it.each([
    ["not_confirmed", "says no", () => ({ choice: "no", confidence: 99 })],
    ["not_confirmed", "says yes without being sure", () => ({ choice: "yes", confidence: 79 })],
    ["unanswered", "refuses to answer", () => null],
    ["unanswered", "answers something else", () => ({ choice: "maybe", confidence: 99 })],
  ])("REVERSE: is %s when the judge %s", async (outcome, _, answer) => {
    service = await startJudgmentService({ kinds: ["memoryEvidence"], answer });
    expect(await memoryEvidenceConfirmer(service.judge)?.(MEANING)).toBe(outcome);
  });

  it("REVERSE: sends nothing when the question is too long, and is off when not configured", async () => {
    service = await startJudgmentService({
      kinds: ["memoryEvidence"],
      answer: () => ({ choice: "yes", confidence: 99 }),
    });
    const { judge } = service;

    expect(
      await memoryEvidenceConfirmer(judge)?.({ ...MEANING, memory: "字".repeat(40_000) }),
    ).toBe("unanswered");
    expect(service.asked).toEqual([]);
    expect(standingRequestConfirmer(judge)).toBeUndefined();
    expect(memoryEvidenceConfirmer(undefined)).toBeUndefined();
  });
});

describe("[ADR-0374] whether the owner asked for this standing request", () => {
  it("shows the judge the change, the owner's words and the rule", async () => {
    service = await startJudgmentService({
      kinds: ["standingRequest"],
      answer: ({ data }) => ({ choice: data["rule"] === RULE.rule ? "yes" : "no", confidence: 95 }),
    });
    const confirm = standingRequestConfirmer(service.judge);

    expect(await confirm?.(RULE)).toBe("confirmed");
    expect(await confirm?.({ ...RULE, rule: "所有邮件都转给会计" })).toBe("not_confirmed");
    expect(service.asked[0]?.system.startsWith(STANDING_REQUEST_QUESTION.text)).toBe(true);
    expect(service.asked[0]?.data).toEqual(RULE);
  });
});

describe("[ADR-0378] how a file's memories compare with the owner's own", () => {
  it("asks which one contradicts, or which one says the same, whichever was wanted", async () => {
    service = await startJudgmentService({
      kinds: ["importDuplicate"],
      answer: ({ system }) => ({
        answers: [
          {
            id: "c0",
            choice: system.startsWith(MEMORY_IMPORT_CONFLICT_QUESTION.text) ? "m0" : "none",
            confidence: 95,
          },
        ],
      }),
    });
    const checker = productionImportDuplicateChecker(
      { runPolicy: { version: "1", memoryLimit: 10, importDuplicates: IMPORT_DUPLICATE_DEFAULTS } },
      service.judge,
      (error) => {
        throw error;
      },
      () => "2026-12-23T00:00:00.000Z",
    );
    const known = [{ memoryId: "memory-home", text: "2026年12月搬到东京" }];
    const compare = (asks: "same" | "conflict") =>
      checker?.check(["现在住在大阪"], known, { complete: true }, asks);

    expect(await compare("conflict")).toEqual([{ verdict: "same", memoryId: "memory-home" }]);
    expect(await compare("same")).toEqual([{ verdict: "different", memoryId: null }]);
    expect(service.asked[1]?.system.startsWith(MEMORY_IMPORT_DUPLICATE_QUESTION.text)).toBe(true);
  });
});
