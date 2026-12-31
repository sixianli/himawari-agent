import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ members: [] }));
vi.mock("node:child_process", async (original) => {
  const actual = await original();
  return {
    ...actual,
    spawnSync: (command, args, options) =>
      command === "/synthetic/python"
        ? { status: 0, stdout: "Python 3.12.10\n" }
        : actual.spawnSync(command, args, options),
    spawn: (command, args) => {
      expect(command).toBe("/synthetic/python");
      expect(args.slice(0, 2)).toEqual(["-I", "-B"]);
      const child = new EventEmitter();
      child.stderr = Readable.from([]);
      child.stdout = Readable.from(
        boundary.members.flatMap(({ name, bytes }) => [
          Buffer.from(`${JSON.stringify({ name, size: bytes.length })}\n`),
          bytes,
        ]),
      );
      child.kill = () => child.emit("close", 0);
      child.stdout.once("end", () => setImmediate(() => child.emit("close", 0)));
      return child;
    },
  };
});

import { createContext } from "../../scripts/ci/context.mjs";
import { createPublishedFixtureReview } from "../../scripts/ci/security-published-fixtures.mjs";
import { assertPublicArtifacts } from "../../scripts/ci/security-redaction.mjs";
import { findBuildSecrets } from "../../scripts/ci/security-source.mjs";
import { isLoadedWhileRunning } from "../../scripts/package-node-runtime.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const now = new Date("2026-09-03T14:00:00Z");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const directories = [];
const json = (path, value) => writeFileSync(path, JSON.stringify(value));
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "himawari-published-fixture-"));
  directories.push(root);
  const git = (...args) =>
    execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "-q");
  git("config", "user.name", "Synthetic Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(root, "fixture.txt"), "synthetic repository\n");
  git("add", ".");
  git("commit", "-qm", "synthetic initial source");
  cpSync(join(repository, "ci"), join(root, "ci"), { recursive: true });
  const name = "runtime/node_modules/example/README.md";
  const bytes = Buffer.from(['const apiKey = "', 'HIMAWARISYNTHETICONLY_PUBLIC";\n'].join(""));
  const findings = findBuildSecrets({ name, bytes });
  const dependency = {
    version: "1.0.0",
    integrity: `sha512-${Buffer.alloc(64, 1).toString("base64")}`,
    resolved: "https://registry.npmjs.org/example/-/example-1.0.0.tgz",
  };
  const lock = { lockfileVersion: 3, packages: { "node_modules/example": dependency } };
  json(join(root, "package-lock.json"), lock);
  const entry = {
    kind: "published-synthetic-fixture",
    id: "published-synthetic-fixture",
    path: name,
    package: "example",
    version: "1.0.0",
    packageLockPath: "node_modules/example",
    integrity: dependency.integrity,
    sourceUrl: dependency.resolved,
    archiveMember: "package/README.md",
    fileSha256: sha(bytes),
    findings: findings.map(({ rule, digest }) => ({ rule, digest, count: 1 })),
    reason: "明确合成的隔离单元测试输入，只用于验证例外判定合同。",
    owner: "sixianli",
    reviewReference: `https://github.com/example/repository/commit/${git("rev-parse", "HEAD")}`,
    expiresAt: "2026-10-03T00:00:00Z",
    sourceProofSha256: "a".repeat(64),
    sourceReview: "此来源为隔离测试的合成边界，不冒充真实 npm 下载或 Owner 审阅。",
  };
  const document = {
    schemaVersion: 1,
    proposal: {
      status: "proposed_owner_review_required",
      proposedAt: "2026-09-03T00:00:00Z",
      owner: "sixianli",
      reviewEvidence: "此为仅在隔离测试使用的合成例外提案，不是真实包的来源证明。",
    },
    exceptions: [entry],
  };
  const save = () => json(join(root, "ci/security-exceptions.json"), document);
  save();
  const context = () => createContext({ root, env: {}, now: now.getTime() });
  const review = () => createPublishedFixtureReview({ root, context: context(), now });
  const accept = () => {
    const coverage = JSON.parse(readFileSync(join(root, "ci/coverage-policy.json")));
    coverage.baseline = {
      sourceSha: "a".repeat(40),
      sourceTreeSha256: "b".repeat(64),
      reportSha256: "c".repeat(64),
      groups: {
        "scripts/ci": Object.fromEntries(
          ["lines", "branches", "functions", "statements"].map((key) => [
            key,
            { total: 1, covered: 1, pct: 100 },
          ]),
        ),
      },
    };
    json(join(root, "ci/coverage-policy.json"), coverage);
    save();
    git("add", ".");
    git("commit", "-qm", "accepted synthetic policy fixture");
  };
  return { root, git, name, bytes, findings, entry, document, lock, save, context, review, accept };
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("published fixture admission", () => {
  it("初始化双缺失仅接受精确成员并保留待Owner审阅状态", () => {
    const f = fixture(),
      review = f.review();
    review.inspect(f);
    expect(review.finish()).toMatchObject({
      memberCount: 1,
      findingCount: 1,
      sourceSha: null,
      approvalBasis: "initialization_proposal",
      reviewStatus: "proposed_owner_review_required",
    });
    expect(createPublishedFixtureReview()).toBeNull();
  });
  it("已接受base阻止候选自加例外改善结果", () => {
    const f = fixture();
    f.document.exceptions = [];
    f.accept();
    f.document.exceptions = [f.entry];
    f.save();
    const review = f.review();
    expect(() => review.inspect(f)).toThrow("PUBLIC_ARTIFACT_CONTAINS_SECRET");
    expect(review.finish()).toMatchObject({
      memberCount: 0,
      candidateDiffers: true,
      approvalBasis: "accepted_base",
    });
  });
  const nextVersion = {
    version: "2.0.0",
    integrity: `sha512-${Buffer.alloc(64, 2).toString("base64")}`,
    resolved: "https://registry.npmjs.org/example/-/example-2.0.0.tgz",
  };
  const upcomingEntry = (entry) => ({
    ...entry,
    version: nextVersion.version,
    integrity: nextVersion.integrity,
    sourceUrl: nextVersion.resolved,
  });
  const upgrade = (f) =>
    json(join(f.root, "package-lock.json"), {
      ...f.lock,
      packages: { "node_modules/example": nextVersion },
    });
  it("升级依赖前先在main登记新版本的条目，升级那次构建才放行，升级前这条不起作用", () => {
    const f = fixture();
    f.document.exceptions = [];
    f.document.upcoming = [upcomingEntry(f.entry)];
    f.accept();
    expect(() => f.review().inspect(f)).toThrow("PUBLIC_ARTIFACT_CONTAINS_SECRET");
    upgrade(f);
    f.document.exceptions = [upcomingEntry(f.entry)];
    delete f.document.upcoming;
    f.save();
    const review = f.review();
    review.inspect(f);
    expect(review.finish()).toMatchObject({ memberCount: 1, approvalBasis: "accepted_base" });
    const changed = f.review();
    expect(() => changed.inspect({ ...f, bytes: Buffer.from("changed") })).toThrow(
      "PUBLIC_FIXTURE_MEMBER_CHANGED",
    );
  });
  it("升级的改动自己加upcoming不放行自己", () => {
    const f = fixture();
    f.document.exceptions = [];
    f.accept();
    upgrade(f);
    f.document.exceptions = [upcomingEntry(f.entry)];
    f.save();
    expect(() => f.review().inspect(f)).toThrow("PUBLIC_ARTIFACT_CONTAINS_SECRET");
  });
  it.each([
    ["已经装上的版本", (entry) => entry, "SECURITY_UPCOMING_ALREADY_INSTALLED"],
    [
      "锁文件里没有的包",
      (entry) => ({ ...upcomingEntry(entry), package: "other" }),
      "SECURITY_EXCEPTION_DEPENDENCY_UNKNOWN",
    ],
    [
      "别人名下的条目",
      (entry) => ({ ...upcomingEntry(entry), owner: "another-owner" }),
      "SECURITY_PROPOSAL_SCOPE_INVALID",
    ],
    [
      "通配路径",
      (entry) => ({ ...upcomingEntry(entry), path: `${entry.path}*` }),
      "SECURITY_EXCEPTION_PATH_NOT_EXACT",
    ],
  ])("upcoming不收%s", (_name, change, code) => {
    const f = fixture();
    f.document.exceptions = [];
    f.document.upcoming = [change(f.entry)];
    f.save();
    expect(f.review).toThrow(code);
  });
  it("upcoming不收重复登记", () => {
    const f = fixture();
    f.document.exceptions = [];
    f.document.upcoming = [upcomingEntry(f.entry), upcomingEntry(f.entry)];
    f.save();
    expect(f.review).toThrow("SECURITY_EXCEPTION_DUPLICATE");
  });
  it("候选扩大摘要和次数不改变已接受base", () => {
    const f = fixture();
    f.accept();
    f.entry.findings[0].count = 2;
    f.save();
    const review = f.review();
    review.inspect(f);
    expect(review.finish()).toMatchObject({
      memberCount: 1,
      candidateDiffers: true,
      reviewStatus: "accepted_base",
    });
  });
  it("候选台账删掉的条目不再算例外：成员已无命中时通过", () => {
    const f = fixture();
    f.accept();
    f.document.exceptions = [];
    f.save();
    const review = f.review();
    const bytes = Buffer.from("plain public readme\n");
    review.inspect({ name: f.name, bytes, findings: findBuildSecrets({ name: f.name, bytes }) });
    expect(review.finish()).toMatchObject({
      memberCount: 0,
      removedPublishedPaths: [f.name],
      approvalBasis: "accepted_base",
    });
  });
  it("候选台账删掉仍有命中的条目时失败", () => {
    const f = fixture();
    f.accept();
    f.document.exceptions = [];
    f.save();
    expect(() => f.review().inspect(f)).toThrow("PUBLIC_ARTIFACT_CONTAINS_SECRET");
  });
  it("候选把例外改到别的路径时，原路径按没有例外处理，新路径也不生效", () => {
    const f = fixture();
    f.accept();
    const moved = "runtime/node_modules/example/OTHER.md";
    f.document.exceptions = [{ ...f.entry, path: moved, archiveMember: "package/OTHER.md" }];
    f.save();
    const review = f.review();
    expect(() => review.inspect(f)).toThrow("PUBLIC_ARTIFACT_CONTAINS_SECRET");
    expect(() => review.inspect({ ...f, name: moved })).toThrow("PUBLIC_ARTIFACT_CONTAINS_SECRET");
    expect(review.finish()).toMatchObject({ memberCount: 0, removedPublishedPaths: [f.name] });
  });
  it("base台账结构错误时报受控错误码", () => {
    const f = fixture();
    const good = f.document.exceptions;
    f.document.exceptions = {};
    f.accept();
    f.document.exceptions = good;
    f.save();
    expect(f.review).toThrow("SECURITY_EXCEPTION_SCHEMA_INVALID");
  });
  it("初始化时没有可撤掉的例外", () => {
    const f = fixture(),
      review = f.review();
    review.inspect(f);
    expect(review.finish()).toMatchObject({
      approvalBasis: "initialization_proposal",
      removedPublishedPaths: [],
    });
  });
  it("只有例外存在的base不能冒充初始化", () => {
    const f = fixture();
    f.git("add", "ci/security-exceptions.json");
    f.git("commit", "-qm", "partial policy");
    expect(f.review).toThrow("SECURITY_PARTIAL_INITIALIZATION");
  });
  it("上下文必须绑定本次工具链和目标base", () => {
    const f = fixture();
    expect(() =>
      createPublishedFixtureReview({
        root: f.root,
        context: { ...f.context(), toolchainSha256: "0".repeat(64) },
        now,
      }),
    ).toThrow("CI_CONTEXT_MISMATCH");
  });
  it.each([
    [
      "Owner漂移",
      (e) => {
        e.owner = "another-owner";
      },
    ],
    [
      "通配路径",
      (e) => {
        e.path += "*";
      },
    ],
    [
      "非包成员",
      (e) => {
        e.archiveMember = "README.md";
      },
    ],
    [
      "路径不对应",
      (e) => {
        e.archiveMember = "package/OTHER.md";
      },
    ],
    [
      "未知依赖",
      (e) => {
        e.package = "other";
      },
    ],
    [
      "不同版本",
      (e) => {
        e.version = "2.0.0";
      },
    ],
    [
      "不同integrity",
      (e) => {
        e.integrity = `sha512-${Buffer.alloc(64, 2).toString("base64")}`;
      },
    ],
    [
      "不同官方URL",
      (e) => {
        e.sourceUrl = "https://registry.npmjs.org/other/-/other-1.0.0.tgz";
      },
    ],
    [
      "非官方URL",
      (e) => {
        e.sourceUrl = "https://example.invalid/package.tgz";
      },
    ],
    [
      "未知规则",
      (e) => {
        e.findings[0].rule = "unknown";
      },
    ],
    [
      "哨兵例外",
      (e) => {
        e.findings[0].rule = "sentinel";
      },
    ],
    [
      "重复命中",
      (e) => {
        e.findings.push({ ...e.findings[0] });
      },
    ],
  ])("拒绝非法政策：%s", (_name, mutate) => {
    const f = fixture();
    mutate(f.entry);
    f.save();
    expect(f.review).toThrow();
  });
  it.each(["2026-09-03T00:00:00Z", "2026-10-04T00:00:00Z"])(
    "绑定内容摘要的登记不受到期日 %s 影响",
    (expiresAt) => {
      const f = fixture();
      f.entry.expiresAt = expiresAt;
      f.save();
      expect(f.review).not.toThrow();
    },
  );
  it("拒绝重复成员例外", () => {
    const f = fixture();
    f.document.exceptions.push(structuredClone(f.entry));
    f.save();
    expect(f.review).toThrow("SECURITY_EXCEPTION_DUPLICATE");
  });
  it.each([
    [
      "内容变化",
      (f) => ({ ...f, bytes: Buffer.concat([f.bytes, Buffer.from("//changed")]) }),
      "PUBLIC_FIXTURE_MEMBER_CHANGED",
    ],
    [
      "未知路径",
      (f) => ({ ...f, name: "runtime/node_modules/example/OTHER.md" }),
      "PUBLIC_ARTIFACT_CONTAINS_SECRET",
    ],
    [
      "增加同一命中",
      (f) => ({ ...f, findings: [...f.findings, ...f.findings] }),
      "PUBLIC_FIXTURE_FINDINGS_CHANGED",
    ],
    ["减少命中", (f) => ({ ...f, findings: [] }), "PUBLIC_FIXTURE_FINDINGS_CHANGED"],
    [
      "换字面量",
      (f) => ({ ...f, findings: [{ ...f.findings[0], digest: "b".repeat(64) }] }),
      "PUBLIC_FIXTURE_FINDINGS_CHANGED",
    ],
    [
      "敏感哨兵",
      (f) => ({
        ...f,
        findings: [...f.findings, { rule: "sentinel", digest: "b".repeat(64), line: null }],
      }),
      "PUBLIC_ARTIFACT_CONTAINS_SECRET",
    ],
  ])("拒绝成员变化：%s", (_name, mutate, code) => {
    const f = fixture();
    expect(() => f.review().inspect(mutate(f))).toThrow(code);
  });
  it("只要求本机平台会打进产物的原生库登记", () => {
    const f = fixture();
    const dependency = {
      version: "1.30.0",
      integrity: `sha512-${Buffer.alloc(64, 2).toString("base64")}`,
      resolved: "https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.30.0.tgz",
    };
    f.lock.packages["node_modules/onnxruntime-node"] = dependency;
    json(join(f.root, "package-lock.json"), f.lock);
    const native = (arch) => {
      const archiveMember = `package/bin/napi-v6/linux/${arch}/libonnxruntime.so.1`;
      return {
        ...f.entry,
        path: `runtime/node_modules/onnxruntime-node/${archiveMember.slice(8)}`,
        package: "onnxruntime-node",
        version: dependency.version,
        packageLockPath: "node_modules/onnxruntime-node",
        integrity: dependency.integrity,
        sourceUrl: dependency.resolved,
        archiveMember,
      };
    };
    f.document.exceptions = [native("x64"), native("arm64")];
    f.save();
    const context = f.context();
    for (const [arch, other] of [
      ["x64", "arm64"],
      ["arm64", "x64"],
    ]) {
      const review = createPublishedFixtureReview({
        root: f.root,
        context,
        now,
        platform: "linux",
        arch,
      });
      review.inspect({ ...f, name: native(arch).path });
      expect(review.finish()).toMatchObject({ memberCount: 1 });
      expect(() =>
        createPublishedFixtureReview({
          root: f.root,
          context,
          now,
          platform: "linux",
          arch,
        }).inspect({
          ...f,
          name: native(other).path,
        }),
      ).toThrow("PUBLIC_ARTIFACT_CONTAINS_SECRET");
    }
  });
  it("拒绝缺失和重复成员，未知干净成员仍接受完整扫描", () => {
    const f = fixture(),
      review = f.review();
    review.inspect({ name: "runtime/clean.txt", bytes: Buffer.from("clean"), findings: [] });
    expect(() => review.finish()).toThrow("PUBLIC_FIXTURE_MEMBER_MISSING");
    review.inspect(f);
    expect(() => review.inspect(f)).toThrow("PUBLIC_FIXTURE_MEMBER_DUPLICATE");
  });
  it("公开guard传递已核验context及独立policyRoot，并输出无原文审阅元数据", async () => {
    const f = fixture();
    const output = join(f.root, ".ci-output");
    mkdirSync(output);
    const bytes = Buffer.from("synthetic archive transport");
    writeFileSync(join(output, "fixture.tar.gz"), bytes);
    const entries = [
      { path: "fixture.tar.gz", kind: "artifact", classification: "build", sha256: sha(bytes) },
    ];
    const allowed = [{ path: "fixture.tar.gz", kind: "artifact" }];
    const options = {
      root: output,
      policyRoot: f.root,
      entries,
      allowed,
      python: "/synthetic/python",
      now,
    };
    boundary.members = [f];
    await expect(assertPublicArtifacts(options)).rejects.toThrow("PUBLIC_ARTIFACT_CONTAINS_SECRET");
    const reviews = [];
    await expect(
      assertPublicArtifacts({
        ...options,
        context: f.context(),
        onReview: (review) => reviews.push(review),
      }),
    ).resolves.toEqual(entries);
    expect(reviews).toMatchObject([
      {
        path: "fixture.tar.gz",
        memberCount: 1,
        findingCount: 1,
        reviewStatus: "proposed_owner_review_required",
      },
    ]);
    expect(JSON.stringify(reviews)).not.toContain("HIMAWARISYNTHETICONLY_PUBLIC");
    await expect(
      assertPublicArtifacts({
        ...options,
        context: f.context(),
        sentinels: ["HIMAWARISYNTHETICONLY_PUBLIC"],
      }),
    ).rejects.toThrow("PUBLIC_ARTIFACT_CONTAINS_SECRET");
    await expect(
      assertPublicArtifacts({
        ...options,
        context: f.context(),
        entries: [{ ...entries[0], classification: "synthetic" }],
      }),
    ).rejects.toThrow("PUBLIC_ARTIFACT_CONTAINS_SECRET");
  });
});

const installedFileScanTimeoutMs = 60_000;

describe("真实台账和当前扫描规则一致", () => {
  it.each([
    "docs/custom-provider.md",
    "docs/extensions.md",
    "docs/mcp.md",
    "examples/extensions/custom-provider-anthropic/index.ts",
    "examples/extensions/custom-provider-gitlab-duo/index.ts",
  ])("PR 431撤掉例外的pi-coding-agent文件%s按当前扫描规则没有命中", (member) => {
    const name = `runtime/node_modules/@earendil-works/pi-coding-agent/${member}`;
    const bytes = readFileSync(join(repository, name.replace(/^runtime\//, "")));
    expect(findBuildSecrets({ name, bytes })).toEqual([]);
  });
  const syntheticFixtureEntries = JSON.parse(
    readFileSync(join(repository, "ci/security-exceptions.json"), "utf8"),
  ).exceptions.filter((entry) => entry.kind === "published-synthetic-fixture");
  const tally = (findings) =>
    [
      ...findings.reduce(
        (counts, finding) =>
          counts.set(
            `${finding.rule}:${finding.digest}`,
            (counts.get(`${finding.rule}:${finding.digest}`) ?? 0) + 1,
          ),
        new Map(),
      ),
    ].sort();
  it("台账里有published-synthetic-fixture登记", () => {
    expect(syntheticFixtureEntries.length).toBeGreaterThan(0);
  });
  it("上线包不带的文件不留在台账里，留着会让打包作业最后一步才红", () => {
    expect(isLoadedWhileRunning("dist/index.cjs.map")).toBe(false);
    expect(isLoadedWhileRunning("dist/index.cjs")).toBe(true);
    const notShipped = syntheticFixtureEntries.filter((entry) => !isLoadedWhileRunning(entry.path));
    expect(notShipped.map((entry) => entry.path)).toEqual([]);
  });
  it.each(syntheticFixtureEntries.map((entry) => [entry.path, entry]))(
    "published-synthetic-fixture登记%s的命中等于用当前扫描规则扫已安装文件的结果",
    (_path, entry) => {
      expect(entry.path).toMatch(/^runtime\/node_modules\/(?!.*(?:^|\/)\.\.?(?:\/|$))[^\\]+$/);
      expect(entry.path.startsWith(`runtime/${entry.packageLockPath}/`)).toBe(true);
      const bytes = readFileSync(join(repository, entry.path.replace(/^runtime\//, "")));
      expect(sha(bytes)).toBe(entry.fileSha256);
      expect(tally(findBuildSecrets({ name: entry.path, bytes }))).toEqual(
        entry.findings
          .map((finding) => [`${finding.rule}:${finding.digest}`, finding.count])
          .sort(),
      );
    },
    installedFileScanTimeoutMs,
  );
});
