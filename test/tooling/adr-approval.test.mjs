import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  approveAdr,
  decisionVersion,
  findApprovalProblems,
  frontmatterFields,
} from "../../scripts/adr-approval.mjs";

const OLD_CARD_DECISION =
  "改代码不再存重复副本、跑完删恢复副本、诊断记录留 14 天；一次性删掉约 1.1 GB 无用记录并整理文件，对话和记忆不动。";
const NEW_CARD_DECISION =
  "对话只存一份、跑完删恢复副本；查问题记录正常留14天、出问题留90天；一次删约1.1GB旧过程记录并缩小库文件，对话回答记忆不动。";
const FILE = "docs/adr/0900-product-database-keeps-only-what-is-read.md";

function adr({
  status = "proposed",
  decision,
  background = "产品库 2.1 GB，八成是过程记录。",
  extra = "",
}) {
  return `---
status: active
document_type: adr
decision_status: ${status}
${extra}date: "2026-12-12"
---

# ADR 0900：产品库只存会被读的东西

<a id="context"></a>

## 背景

${background}

<a id="decision"></a>

## 决定

${decision}

<a id="options"></a>

## 放弃的做法

- 只调小保留天数。
`;
}

const approval = (version) => ({
  version,
  card: "cmsg_01EE1hey9cboYNfwFnBv5dgrQNLLb7nvH5GqMFncDeqcGL",
  at: "2026-12-11T22:07:18Z",
  choice: "同意,留 14 天,删旧数据",
});

describe("decision version", () => {
  it("is twelve hex characters taken from the decision section only", () => {
    const version = decisionVersion(adr({ decision: OLD_CARD_DECISION }));
    expect(version).toMatch(/^[0-9a-f]{12}$/);
    expect(
      decisionVersion(adr({ decision: OLD_CARD_DECISION, background: "补了一句背景。" })),
    ).toBe(version);
    expect(
      decisionVersion(adr({ decision: `${OLD_CARD_DECISION}   ` }).replace(/\n/g, "\r\n")),
    ).toBe(version);
  });

  it("changes when the decision changes, so the old and new product database plans differ", () => {
    expect(decisionVersion(adr({ decision: OLD_CARD_DECISION }))).not.toBe(
      decisionVersion(adr({ decision: NEW_CARD_DECISION })),
    );
  });

  it("has no version when there is no decision section", () => {
    expect(decisionVersion("# ADR 0900：空\n\n## 背景\n\n只有背景。\n")).toBeNull();
  });
});

describe("recording Andy's approval", () => {
  it("refuses the 12-12 replay: the card shows the old plan's version while the document holds the new plan", () => {
    const cardVersion = decisionVersion(adr({ decision: OLD_CARD_DECISION }));
    const result = approveAdr(adr({ decision: NEW_CARD_DECISION }), approval(cardVersion));
    expect(result.error).toMatch(/^ADR_APPROVAL_STALE_CARD /);
    expect(result.error).toContain(cardVersion);
  });

  it("records the approval when the card shows the document's current version", () => {
    const text = adr({ decision: NEW_CARD_DECISION });
    const version = decisionVersion(text);
    const { text: approved, error } = approveAdr(text, approval(version));
    expect(error).toBeUndefined();
    const fields = frontmatterFields(approved);
    expect(fields.get("decision_status")).toBe("accepted");
    expect(fields.get("approved_version")).toBe(version);
    expect(fields.get("approval_card")).toBe("cmsg_01EE1hey9cboYNfwFnBv5dgrQNLLb7nvH5GqMFncDeqcGL");
    expect(fields.get("approved_at")).toBe("2026-12-11T22:07:18Z");
    expect(fields.get("approved_choice")).toBe("同意,留 14 天,删旧数据");
    expect(decisionVersion(approved)).toBe(version);
    expect(findApprovalProblems([[FILE, approved]], new Set([FILE]))).toEqual([]);
  });

  it("refuses a malformed card number, time or empty choice", () => {
    const text = adr({ decision: NEW_CARD_DECISION });
    const version = decisionVersion(text);
    expect(approveAdr(text, { ...approval(version), card: "42" }).error).toMatch(/BAD_CARD/);
    expect(approveAdr(text, { ...approval(version), at: "12-12 13:31" }).error).toMatch(/BAD_TIME/);
    expect(approveAdr(text, { ...approval(version), choice: " " }).error).toMatch(/NO_CHOICE/);
  });
});

describe("approval check", () => {
  const approvedNewPlan = () => {
    const text = adr({ decision: NEW_CARD_DECISION });
    return approveAdr(text, approval(decisionVersion(text))).text;
  };

  it("fails when the decision is edited after Andy approved it", () => {
    const edited = approvedNewPlan().replace(NEW_CARD_DECISION, OLD_CARD_DECISION);
    const errors = findApprovalProblems([[FILE, edited]]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^ADR_APPROVAL_STALE docs\/adr\/0900-/);
  });

  it("keeps the approval when only the background is edited", () => {
    const edited = approvedNewPlan().replace("产品库 2.1 GB", "产品库约 2.1 GB");
    expect(findApprovalProblems([[FILE, edited]])).toEqual([]);
  });

  it("blocks a draft from merging", () => {
    expect(findApprovalProblems([[FILE, adr({ decision: NEW_CARD_DECISION })]])[0]).toMatch(
      /^ADR_APPROVAL_PROPOSED /,
    );
  });

  it("requires an approval record on an ADR this change adds, but not on ADRs that were already there", () => {
    const accepted = adr({ status: "accepted", decision: NEW_CARD_DECISION });
    expect(findApprovalProblems([[FILE, accepted]], new Set([FILE]))[0]).toMatch(
      /^ADR_APPROVAL_MISSING /,
    );
    expect(findApprovalProblems([[FILE, accepted]], new Set())).toEqual([]);
  });

  it("rejects a hand-written partial approval record", () => {
    const partial = adr({
      status: "accepted",
      decision: NEW_CARD_DECISION,
      extra: `approved_version: "${decisionVersion(adr({ decision: NEW_CARD_DECISION }))}"\n`,
    });
    expect(findApprovalProblems([[FILE, partial]])[0]).toMatch(/^ADR_APPROVAL_INCOMPLETE /);
  });
});

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("real command line entry in a git repository", () => {
  const script = fileURLToPath(new URL("../../scripts/adr-approval.mjs", import.meta.url));
  const run = (root, args) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GITHUB_EVENT_PATH: "", GITHUB_ACTIONS: "" },
    });
  const git = (root, args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

  function repository() {
    const root = mkdtempSync(join(tmpdir(), "adr-approval-"));
    roots.push(root);
    mkdirSync(join(root, "docs/adr"), { recursive: true });
    git(root, ["init", "-q", "-b", "main"]);
    git(root, ["config", "user.name", "test"]);
    git(root, ["config", "user.email", "test@example.invalid"]);
    git(root, ["config", "commit.gpgsign", "false"]);
    writeFileSync(
      join(root, "docs/adr/0001-older.md"),
      adr({ status: "accepted", decision: "以前的决定，没有同意记录。" }).replace("0900", "0001"),
    );
    git(root, ["add", "."]);
    git(root, ["commit", "-q", "-m", "base"]);
    git(root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(root, ["checkout", "-q", "-b", "plan"]);
    return root;
  }

  it("blocks the old card on the new plan and passes after approval at the current version", () => {
    const root = repository();
    const file = join(root, FILE);
    writeFileSync(file, adr({ decision: OLD_CARD_DECISION }));
    const cardVersion = run(root, ["version", file]).stdout.trim();
    expect(cardVersion).toMatch(/^[0-9a-f]{12}$/);
    writeFileSync(file, adr({ decision: NEW_CARD_DECISION }));
    git(root, ["add", "."]);
    git(root, ["commit", "-q", "-m", "draft"]);

    const draft = run(root, ["check", "--root", root]);
    expect(draft.status).toBe(1);
    expect(draft.stderr).toContain("ADR_APPROVAL_PROPOSED");
    expect(draft.stderr).toContain("ADR_APPROVAL_MISSING");

    const options = [
      "--card",
      approval().card,
      "--at",
      approval().at,
      "--choice",
      approval().choice,
    ];
    const stale = run(root, ["approve", file, "--version", cardVersion, ...options]);
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain("ADR_APPROVAL_STALE_CARD");
    expect(readFileSync(file, "utf8")).toContain("decision_status: proposed");

    const current = run(root, ["version", file]).stdout.trim();
    expect(run(root, ["approve", file, "--version", current, ...options]).status).toBe(0);
    git(root, ["commit", "-qam", "approved"]);
    const passed = run(root, ["check", "--root", root]);
    expect(passed.stderr).toBe("");
    expect(passed.stdout).toContain("ADR_APPROVAL_PASSED adrs=2 added=1");

    writeFileSync(file, readFileSync(file, "utf8").replace(NEW_CARD_DECISION, OLD_CARD_DECISION));
    git(root, ["commit", "-qam", "quiet edit"]);
    const edited = run(root, ["check", "--root", root]);
    expect(edited.status).toBe(1);
    expect(edited.stderr).toContain("ADR_APPROVAL_STALE ");
  });
});
