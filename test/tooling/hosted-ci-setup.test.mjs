import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { needsIphoneEndToEnd } from "../../scripts/ci/apple-scope.mjs";
import {
  validateAppleAuditSchedule,
  validateAppleIphoneDaily,
  validateAppleMacSlots,
  validateApplePrStopsAfterFirstRed,
  validateHostedRunners,
  validateMacReleaseNightly,
  validateManualMacRunsSupersede,
} from "../../scripts/ci/check-policy.mjs";
import {
  githubExpression,
  linuxRunnerLabel,
  macRunnerLabel,
  repositoryRoot,
} from "../../scripts/ci/contracts.mjs";

const script = path.join(repositoryRoot, "scripts/ci/prepare-hosted.sh");
const run = (args, env = {}) =>
  spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });

describe("托管机器的准备脚本", () => {
  it("不给 node 路径时以 64 退出，什么都不装", () => {
    const result = run([]);
    expect(result.status).toBe(64);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("usage: prepare-hosted.sh <node>");
  });
  it.each([
    ["ci.yml", ["static", "tests", "tooling"]],
    ["main.yml", ["confirm"]],
  ])("%s 里要沙箱或浏览器的作业都先跑准备脚本", (file, jobs) => {
    const workflow = parse(
      readFileSync(path.join(repositoryRoot, ".github/workflows", file), "utf8"),
    );
    for (const id of jobs) {
      const runs = workflow.jobs[id].steps.map((step) => String(step.run ?? ""));
      const prepare = runs.findIndex((run) =>
        run.startsWith("sudo bash scripts/ci/prepare-hosted.sh "),
      );
      const firstUse = runs.findIndex(
        (run) =>
          run.includes("scripts/ci/run.mjs") ||
          run.includes("scripts/ci/main-confirm.mjs") ||
          run.includes("playwright/cli.js install"),
      );
      expect(prepare, `${file}/${id}`).toBeGreaterThanOrEqual(0);
      expect(firstUse, `${file}/${id}`).toBeGreaterThan(prepare);
    }
  });
  it("node 不可执行时以 64 退出并说明原因", () => {
    const result = run(["/nonexistent/node"]);
    expect(result.status).toBe(64);
    expect(result.stderr).toContain("CI_HOSTED_PREPARE_NODE_MISSING /nonexistent/node");
  });
  it("装沙箱测试要的包、只放宽 bwrap 的 AppArmor 限制，并装三种浏览器的系统依赖", () => {
    const text = readFileSync(script, "utf8");
    expect(text).toMatch(/apt-get install .*\bbubblewrap socat ripgrep apparmor-utils\b/u);
    expect(text).toContain("profile bwrap /usr/bin/bwrap flags=(unconfined) {");
    expect(text).toContain("install-deps chromium");
  });
  it("更新软件源时不下载翻译索引，镜像同步到一半对不上时隔一会儿重试，几次都不行才失败", () => {
    const text = readFileSync(script, "utf8");
    const updates = text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes("apt-get update"));
    expect(updates.length).toBe(1);
    expect(updates[0]).toContain("-o Acquire::Languages=none");
    expect(updates[0]).toMatch(/&& break$/u);
    expect(text).toMatch(/for attempt in 1 2 3 4; do\n\s+timeout .*apt-get update/u);
    expect(text).toContain("CI_HOSTED_PREPARE_APT_UPDATE_FAILED");
  });
  it("装沙箱测试要的包时镜像卡住超时就隔一会儿重试，几次都不行才失败，不再一次超时整个作业就红", () => {
    const text = readFileSync(script, "utf8");
    const installs = text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes("apt-get install"));
    expect(installs.length).toBe(1);
    expect(installs[0]).toMatch(/&& break$/u);
    expect(text).toMatch(/for attempt in 1 2 3; do\n\s+timeout .*apt-get install/u);
    expect(text).toContain("CI_HOSTED_PREPARE_APT_INSTALL_FAILED");
  });
  it("装系统包的每一次 apt-get 都有总时限，镜像卡住不回话时几分钟内放弃重试，不占满作业的一小时", () => {
    const text = readFileSync(script, "utf8");
    const apt = text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /\bapt-get (update|install)\b/u.test(line));
    expect(apt.length).toBeGreaterThanOrEqual(2);
    for (const line of apt) {
      const limit = /^timeout -k \d+ (\d+) apt-get /u.exec(line);
      expect(limit, line).not.toBeNull();
      expect(Number(limit[1]), line).toBeLessThanOrEqual(600);
      expect(line).toMatch(/-o Acquire::http::Timeout=\d+ -o Acquire::https::Timeout=\d+/u);
    }
  });
  it("装浏览器系统依赖时自带的 apt 也有总时限，卡住就重试，几次都不行才失败", () => {
    const text = readFileSync(script, "utf8");
    const lines = text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes("install-deps chromium"));
    expect(lines.length).toBe(1);
    const limit =
      /^timeout -k \d+ (\d+) "\$node_bin" node_modules\/playwright\/cli\.js install-deps chromium && break$/u.exec(
        lines[0],
      );
    expect(limit, lines[0]).not.toBeNull();
    expect(Number(limit[1])).toBeLessThanOrEqual(600);
    expect(text).toMatch(/for attempt in 1 2 3; do\n\s+timeout .*install-deps chromium/u);
    expect(text).toContain("CI_HOSTED_PREPARE_BROWSER_DEPS_FAILED");
    expect(text).toMatch(/Acquire::https?::Timeout "\d+";/u);
  });
});

describe("Mac 安装包发布工作流", () => {
  const text = readFileSync(path.join(repositoryRoot, ".github/workflows/mac-release.yml"), "utf8");
  const workflow = parse(text);
  const { publish, check, finish } = workflow.jobs;
  const releaseScript = readFileSync(
    path.join(repositoryRoot, "clients/apple/scripts/mac-release.sh"),
    "utf8",
  );
  it("只在 main 上、免费的标准机器上跑；查公证状态用 Linux 机器，只有出包和收尾用 Mac 机器", () => {
    expect(Object.keys(workflow.jobs)).toEqual(["changes", "publish", "check", "finish"]);
    expect(workflow.jobs.changes["runs-on"]).toBe(linuxRunnerLabel);
    expect(workflow.on.push).toBeUndefined();
    expect(workflow.on.pull_request).toBeUndefined();
    expect(publish["runs-on"]).toBe(macRunnerLabel);
    expect(finish["runs-on"]).toBe(macRunnerLabel);
    expect(check["runs-on"]).toBe(linuxRunnerLabel);
    expect(publish.if).toContain("github.ref == 'refs/heads/main'");
    expect(publish.if).toContain("github.event.schedule == '0 18 * * *'");
    expect(check.if).toContain("inputs.mode == 'check'");
    expect(publish.if).toContain("inputs.mode != 'check'");
    expect(workflow.on.workflow_dispatch.inputs.mode.options).toEqual(["build", "check"]);
    expect(workflow.on.workflow_dispatch.inputs.mode.default).toBe("build");
    expect(finish.needs).toBe("check");
    expect(finish.if).toContain("needs.check.outputs.outcome == 'accepted'");
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(check.permissions).toEqual({ contents: "read", actions: "read" });
    expect(() => validateHostedRunners({ "mac-release.yml": text })).not.toThrow();
  });
  it("缺任何一把密钥就只警告、不出包", () => {
    const keys = publish.steps.find((step) => step.id === "keys");
    for (const name of [
      "ASC_KEY_ID",
      "ASC_ISSUER_ID",
      "ASC_KEY_P8",
      "MAC_DEVELOPER_ID_P12",
      "MAC_DEVELOPER_ID_P12_PASSWORD",
      "SPARKLE_PRIVATE_KEY",
      "HIMAWARI_UPDATE_KEY",
      "HIMAWARI_SERVER_ORIGIN",
    ]) {
      expect(keys.run).toContain(name);
      expect(Object.keys(keys.env)).toContain(name);
    }
    for (const step of publish.steps.slice(publish.steps.indexOf(keys) + 1)) {
      expect(step.if).toContain("steps.keys.outputs.ready == 'true'");
    }
  });
  it("[I-261214-kokt] 出包写进服务器地址、带上通行密钥要的关联域名，出完包检查这两样都在", () => {
    const build = publish.steps.find((step) => step.id === "build");
    expect(build.env.HIMAWARI_SERVER_ORIGIN).toMatch(/^\$\{\{ vars\.HIMAWARI_SERVER_ORIGIN \}\}$/u);
    expect(releaseScript).toMatch(/server_settings\(\) \{\n\s+need HIMAWARI_SERVER_ORIGIN/u);
    expect(releaseScript).toContain('HIMAWARI_SERVER_ORIGIN="$server_origin"');
    expect(releaseScript).toContain('HIMAWARI_SERVER_HOST="$server_host"');
    expect(releaseScript).toContain("HIMAWARI_MAC_ENTITLEMENTS=macOS/HimawariMac.entitlements");
    expect(releaseScript).toContain("MAC_RELEASE_SERVER_MISMATCH");
    expect(releaseScript).toContain('check_passkey_domain "$export_dir/$app_name"');
    expect(releaseScript).toMatch(/export_app\(\) \{\n\s+install_profile\n/u);
    expect(releaseScript).toContain('node "$here/mac-profile.mjs" "$mac_bundle_id" "$serial"');
    expect(releaseScript).toContain("<string>manual</string>");
    expect(releaseScript).not.toContain("<string>automatic</string>");
    const entitlements = readFileSync(
      path.join(repositoryRoot, "clients/apple/App/macOS/HimawariMac.entitlements"),
      "utf8",
    );
    expect(entitlements).toContain("com.apple.developer.associated-domains");
    expect(entitlements).toContain("webcredentials:$(HIMAWARI_SERVER_HOST)");
  });
  it("Mac 机器上最多等公证 15 分钟；没好就把签好的 App 存起来，不再占着机器干等", () => {
    expect(releaseScript).not.toContain("--wait");
    expect(releaseScript).toContain("HIMAWARI_NOTARY_WAIT_SECONDS:-900");
    expect(publish["timeout-minutes"]).toBeLessThanOrEqual(90);
    const park = publish.steps.find((step) =>
      String(step.uses ?? "").startsWith("actions/upload-artifact@"),
    );
    expect(park.if).toContain("steps.build.outputs.notarized == 'false'");
    expect(park.with.name).toContain("env.HIMAWARI_PENDING_ARTIFACT");
    const status = check.steps.find((step) => step.id === "status");
    expect(status.run).toBe("node clients/apple/scripts/notary-status.mjs");
    expect(workflow.on.schedule).toEqual([{ cron: "0 18 * * *" }, { cron: "7,37 * * * *" }]);
    expect(check.if).toContain("github.event.schedule == '7,37 * * * *'");
  });
  it("直接发布和收尾发布用同一个脚本，App 读的更新清单地址就是它上传 appcast.xml 的那个 release", () => {
    expect(workflow.env.HIMAWARI_UPDATE_FEED).toContain(
      "/releases/download/mac-updates/appcast.xml",
    );
    for (const job of [publish, finish]) {
      expect(job.steps.at(-1).run).toBe("clients/apple/scripts/mac-publish.sh");
      expect(Object.keys(job.steps.at(-1).env)).toContain("SUPERSEDES_RUN");
    }
    const publishScript = readFileSync(
      path.join(repositoryRoot, "clients/apple/scripts/mac-publish.sh"),
      "utf8",
    );
    expect(publishScript).toContain("gh release upload mac-updates");
    expect(publishScript).toContain('gh release create "mac-$BUILD"');
    expect(releaseScript).toContain(
      'url="$HIMAWARI_RELEASE_BASE/mac-$HIMAWARI_BUILD_NUMBER/$zip_name"',
    );
    const plist = readFileSync(
      path.join(repositoryRoot, "clients/apple/App/macOS/Info.plist"),
      "utf8",
    );
    expect(plist).toContain("<string>$(HIMAWARI_UPDATE_FEED)</string>");
    expect(plist).toContain("<string>$(HIMAWARI_UPDATE_KEY)</string>");
  });
});

describe("iPhone 工作流", () => {
  const workflow = parse(
    readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8"),
  );
  it("main 上同时只跑一次，排队的只留最新一次；定时那次从 iPhone 全套上次全部通过的提交算改动，跳过的那几天不会漏测", () => {
    const group = workflow.concurrency.group;
    expect(group).toContain("github.event_name");
    expect(group).toContain("github.event.pull_request.number || github.ref");
    expect(group).not.toContain("github.sha");
    expect(workflow.concurrency["cancel-in-progress"]).toBe(
      githubExpression(
        "github.event_name == 'pull_request' || github.event_name == 'workflow_dispatch' && github.ref != 'refs/heads/main'",
      ),
    );
    const scope = workflow.jobs.changes.steps.at(-1);
    expect(scope.run).toContain('apple-scope.mjs --since-green "$GITHUB_SHA"');
    expect(scope.env.BASE).not.toContain("github.event.before");
    expect(scope.env.GH_TOKEN).toContain("github.token");
    expect(scope.env.PR_BASE).toBe(githubExpression("github.event.pull_request.base.sha || ''"));
    expect(scope.run).toContain('apple-scope.mjs --pull-request "$PR_BASE" "$GITHUB_SHA"');
    expect(workflow.jobs.changes.permissions).toEqual({
      contents: "read",
      actions: "read",
      checks: "read",
    });
    const mark = workflow.jobs.changes.steps.at(-2).run;
    expect(mark).toBe('echo "::notice title=apple-tested::APPLE_TESTED $GITHUB_SHA"');
  });

  it("只在免费的标准机器上跑，只读权限，跳过草稿，没碰 iPhone 客户端时不占 Mac 机器", () => {
    expect(Object.keys(workflow.jobs)).toEqual([
      "changes",
      "iphone",
      "iphone-accessibility-build",
      "iphone-accessibility",
      "scroll",
      "claim",
    ]);
    const { changes, claim, ...macJobs } = workflow.jobs;
    expect(claim["runs-on"]).toBe("ubuntu-24.04");
    expect(changes["runs-on"]).toBe("ubuntu-24.04");
    expect(changes.if).toContain("github.event.pull_request.draft != true");
    expect(changes.steps.at(-1).run).toContain("scripts/ci/apple-scope.mjs");
    for (const [, job] of Object.entries(macJobs)) {
      expect(job["runs-on"]).toBe(macRunnerLabel);
      expect([job.needs].flat()).toContain("changes");
      expect(job.if).toMatch(/needs\.changes\.outputs\.(audit_)?client == 'true'/u);
    }
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(Object.values(macJobs).every((job) => job.permissions === undefined)).toBe(true);
    expect(() =>
      validateHostedRunners({
        "apple.yml": readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8"),
      }),
    ).not.toThrow();
  });

  it("PR 上只开一台 Mac：单元测试、iPhone 和 Mac 两个 App 的编译都在 apple/iphone 里，审计和测速只在 main 和手动触发时跑", () => {
    const macJobs = Object.entries(workflow.jobs).filter(
      ([, job]) => job["runs-on"] === macRunnerLabel,
    );
    const onPullRequest = macJobs.filter(
      ([, job]) => !job.if.includes("github.event_name != 'pull_request'"),
    );
    expect(onPullRequest.map(([id]) => id)).toEqual(["iphone"]);
    expect(onPullRequest[0][1].strategy).toBeUndefined();
    for (const id of ["iphone-accessibility", "scroll"]) {
      expect(workflow.jobs[id].if).toContain("github.event_name != 'pull_request'");
    }
    expect(Object.keys(workflow.on)).toContain("workflow_dispatch");
    const builds = workflow.jobs.iphone.steps
      .map((step) => step.run ?? "")
      .filter((run) => run.startsWith("xcodebuild build"));
    expect(builds.some((run) => run.includes("-scheme Himawari "))).toBe(true);
    expect(builds.some((run) => run.includes("-scheme HimawariMac"))).toBe(true);
  });

  it("每天定时那次的 iPhone 全套、审计、测速或编译失败时，自动在改了苹果客户端的 PR 上留言请它的线程认领", () => {
    const claim = workflow.jobs.claim;
    expect(claim["runs-on"]).toBe("ubuntu-24.04");
    expect(claim.needs).toEqual([
      "iphone",
      "iphone-accessibility-build",
      "iphone-accessibility",
      "scroll",
    ]);
    expect(claim.if).toContain("failure()");
    expect(claim.if).toContain("github.event_name == 'schedule'");
    expect(claim.if).toContain("refs/heads/main");
    expect(claim.permissions).toEqual({
      contents: "read",
      actions: "read",
      "pull-requests": "write",
    });
    const claimRun = claim.steps.at(-1).run;
    expect(claimRun).toContain(
      "node scripts/ci/main-claim.mjs apple.yml apple apple/iphone apple/iphone-accessibility-build apple/iphone-accessibility apple/scroll",
    );
  });
  it("滚动测速作业用开了优化的调试版跑长对话滚动脚本，并上传结果", () => {
    const steps = workflow.jobs.scroll.steps;
    const build =
      steps.find((step) => step.run?.includes("xcodebuild build") && !step.if)?.run ?? "";
    expect(build).toContain("-scheme Himawari ");
    expect(build).toContain("SWIFT_OPTIMIZATION_LEVEL=-O");
    expect(build).toContain("CODE_SIGNING_ALLOWED=NO");
    const bench = steps.find((step) =>
      step.run?.startsWith("bash clients/apple/scripts/scroll-bench.sh"),
    );
    expect(bench?.run).toContain('--loads "$LOADS"');
    expect(bench?.run).toContain(`--profile "$PROFILE"`);
    expect(bench?.env.PROFILE).toContain("realistic");
    expect(bench?.env.LOADS).toContain("'baseline,realistic,");
    expect(bench?.env.LOADS).toContain(",plain,");
    expect(bench?.env.LOADS).toContain("idle-realistic-still");
    expect(steps.some((step) => step.with?.name === "scroll-bench")).toBe(true);
  });
  it("手动只跑滚动时可以指定被测提交和对照提交，在同一台机器上对照", () => {
    const inputs = workflow.on.workflow_dispatch.inputs;
    expect(Object.keys(inputs)).toEqual(expect.arrayContaining(["app_ref", "compare_to", "loads"]));
    expect(inputs.compare_to.default).toBe("origin/main");
    const steps = workflow.jobs.scroll.steps;
    const compare = steps.find((step) => step.env?.COMPARE_TO);
    expect(compare?.run).toContain('git worktree add "$RUNNER_TEMP/main-src"');
    expect(compare?.run).toContain('"$COMPARE_TO^{commit}"');
    const build = steps.find((step) => step.env?.APP_REF !== undefined);
    expect(build?.run).toContain('"$APP_REF^{commit}"');
    expect(build?.run).toContain('-derivedDataPath "$RUNNER_TEMP/dd"');
  });
  it("iPhone 作业的滚动门槛数卡顿病根、对照同机简单列表看掉帧，并给静止场景的主线程 CPU 设上限", () => {
    const gate =
      workflow.jobs.iphone.steps.find((step) =>
        step.run?.startsWith("bash clients/apple/scripts/scroll-bench.sh"),
      )?.run ?? "";
    expect(gate).toContain("--baseline baseline");
    expect(gate).toMatch(/--loads baseline,/);
    expect(gate).toMatch(/--max-over-baseline realistic=\d+/);
    expect(gate).toMatch(/--loads [^\n]*sheet-models-still/);
    expect(gate).toMatch(/--max-over-baseline [^\n]*sheet-models-still=\d+/);
    expect(gate).toMatch(/--max-main-cpu idle-realistic-still=\d+/);
    expect(gate).toMatch(/--loads [^\n]*sheet-memory,/);
    expect(gate).toContain("realistic.answerLayoutsBuiltWhileShowing=0");
    expect(gate).toContain("realistic.mostSizingsOfOneRow=1");
    expect(gate).toContain("sheet-memory.cellConfigures=0");
    expect(gate).toContain("sheet-memory.cellSizings=0");
  });
  it("编完 iPhone App 就拿它生成一份函数名和行号表，并和苹果的 dwarfdump 抽样对照，TestFlight 送服务器的表用的是同一个脚本", () => {
    const steps = workflow.jobs.iphone.steps;
    const build = steps.findIndex((step) => step.id === "build");
    const index = steps.findIndex((step) => step.run?.includes("app-symbols.py check"));
    expect(index).toBeGreaterThan(build);
    const run = steps[index].run;
    expect(steps[index].if).toContain("env.CLIENT == 'true'");
    expect(run).toContain('xcrun dsymutil "$binary" -o "$archive/dSYMs/Himawari.app.dSYM"');
    expect(run.indexOf('app-symbols.py "$archive"')).toBeGreaterThan(-1);
    expect(run.indexOf('app-symbols.py "$archive"')).toBeLessThan(
      run.indexOf("app-symbols.py check"),
    );
  });
  it("跑 HimawariCore 单元测试，用本机临时签名、不用苹果证书编译 iPhone 的 Himawari scheme", () => {
    const steps = workflow.jobs.iphone.steps;
    expect(steps.find((step) => step.run === "swift test")?.["working-directory"]).toBe(
      "clients/apple",
    );
    const build = steps.find((step) => step.run?.startsWith("xcodebuild build"))?.run ?? "";
    expect(build).toContain("-scheme Himawari ");
    expect(build).toContain("generic/platform=iOS Simulator");
    expect(build).toContain("CODE_SIGN_IDENTITY=- ");
    expect(build).toContain("DEVELOPMENT_TEAM= ");
    expect(
      readFileSync(
        path.join(
          repositoryRoot,
          "clients/apple/App/Himawari.xcodeproj/xcshareddata/xcschemes/Himawari.xcscheme",
        ),
        "utf8",
      ).length,
    ).toBeGreaterThan(0);
  });
  it("main 上的苹果检查排成一条队，同时只占一台 Mac，其余留给 PR 的 apple/iphone", () => {
    const text = readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8");
    expect(() => validateAppleMacSlots(text)).not.toThrow();
    const chain = ["iphone", "iphone-accessibility-build", "iphone-accessibility", "scroll"];
    for (const [index, id] of chain.entries()) {
      if (index === 0) continue;
      expect([workflow.jobs[id].needs].flat()).toContain(chain[index - 1]);
      expect(workflow.jobs[id].if).toContain("!cancelled()");
    }
    expect(workflow.jobs["iphone-accessibility"].strategy["max-parallel"]).toBe(1);
    expect(workflow.jobs["iphone-accessibility"].if).toContain(
      "needs.iphone-accessibility-build.result == 'success'",
    );
  });
  it.each([
    [
      "合并前的写法：编译、测速和 apple/iphone 同时开跑",
      (jobs) => {
        jobs["iphone-accessibility-build"].needs = "changes";
        jobs.scroll.needs = "changes";
      },
      "main starts 3 Mac jobs at once",
    ],
    [
      "三份审计同时跑",
      (jobs) => {
        delete jobs["iphone-accessibility"].strategy["max-parallel"];
      },
      "set max-parallel: 1",
    ],
    [
      "前一个 Mac 作业失败就把后面的检查跳过",
      (jobs) => {
        jobs.scroll.if = jobs.scroll.if.replace("!cancelled() && ", "");
      },
      "add !cancelled()",
    ],
    [
      "PR 上开第二台 Mac",
      (jobs) => {
        jobs.scroll.if = jobs.scroll.if.replace("github.event_name != 'pull_request' && ", "");
      },
      "a pull request starts 2 Mac jobs",
    ],
  ])("拒绝%s", (_label, change, message) => {
    const changed = structuredClone(workflow);
    change(changed.jobs);
    expect(() => validateAppleMacSlots(stringify(changed))).toThrow(message);
  });
  it("无障碍审计每天凌晨 3 点（JST）跑一次，上次审计以后没有新提交就跳过，推送和 PR 都不跑", () => {
    const text = readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8");
    expect(() => validateAppleAuditSchedule(text)).not.toThrow();
    expect(workflow.on.schedule).toEqual([{ cron: "0 18 * * *" }]);
    expect(workflow.jobs.scroll.if).toContain("github.event_name != 'pull_request'");
    expect(workflow.jobs.scroll.if).toContain("needs.changes.outputs.audit_client == 'true'");
    expect(workflow.jobs.changes.steps.at(-1).env.BASE).toContain(
      "github.event_name == 'schedule' && '--since-audit'",
    );
  });
  it.each([
    [
      "没有定时触发",
      (changed) => {
        delete changed.on.schedule;
      },
      "runs nightly",
    ],
    [
      "PR 上又跑审计",
      (changed) => {
        changed.jobs["iphone-accessibility"].if = changed.jobs["iphone-accessibility"].if.replace(
          "github.event_name != 'pull_request' && ",
          "",
        );
      },
      "iphone-accessibility must not run on pull_request",
    ],
    [
      "没有新提交也照跑",
      (changed) => {
        const step = changed.jobs.changes.steps.at(-1);
        step.env.BASE = step.env.BASE.replace(
          "github.event_name == 'schedule' && '--since-audit' || ",
          "",
        );
      },
      "--since-audit",
    ],
    [
      "凌晨审计失败没人认领",
      (changed) => {
        changed.jobs.claim.if = changed.jobs.claim.if.replace(
          "github.event_name == 'schedule'",
          "github.event_name == 'workflow_dispatch'",
        );
      },
      "must be claimed",
    ],
  ])("凌晨审计的规则拒绝%s", (_label, change, message) => {
    const changed = structuredClone(workflow);
    change(changed);
    expect(() => validateAppleAuditSchedule(stringify(changed))).toThrow(message);
  });
  it("main 合并后不跑 iPhone 全套，改在每天定时那次跑，失败要认领（ADR 0336）", () => {
    const text = readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8");
    expect(() => validateAppleIphoneDaily(text)).not.toThrow();
    expect(workflow.on.push).toBeUndefined();
    expect(workflow.jobs.iphone.env.SCROLL).toContain("github.event_name != 'schedule'");
  });
  it.each([
    [
      "main 推送又跑 iPhone 全套",
      (changed) => {
        changed.on.push = { branches: ["main"] };
      },
      "not on every push to main",
    ],
    [
      "定时那次不跑 iPhone 全套",
      (changed) => {
        changed.jobs.iphone.if = `\${{ github.event_name != 'schedule' && ${changed.jobs.iphone.if.slice(4)}`;
      },
      "must run on the daily schedule",
    ],
    [
      "定时那次不按上次全绿算改动",
      (changed) => {
        const step = changed.jobs.changes.steps.at(-1);
        step.run = step.run.replace("--since-green", "--since-audit");
      },
      "--since-green",
    ],
    [
      "定时那次的 iPhone 全套失败没人认领",
      (changed) => {
        const step = changed.jobs.claim.steps.at(-1);
        step.run = step.run.replace("apple apple/iphone ", "apple ");
      },
      "claimed",
    ],
  ])("每天一次的 iPhone 全套规则拒绝%s", (_label, change, message) => {
    const changed = structuredClone(workflow);
    change(changed);
    expect(() => validateAppleIphoneDaily(stringify(changed))).toThrow(message);
  });
  it("PR 上 iPhone 检查红了一步，后面的模拟器重步骤不再跑，定时和手动照旧跑完，并列出没跑的步骤（ADR 0354）", () => {
    const text = readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8");
    expect(() => validateApplePrStopsAfterFirstRed(text)).not.toThrow();
    const steps = workflow.jobs.iphone.steps;
    const e2e = steps.find((step) => step.run === "clients/apple/scripts/e2e.sh");
    expect(e2e.if).toContain("github.event_name == 'pull_request' && success()");
    expect(e2e.if).toContain("github.event_name != 'pull_request' && !cancelled()");
    const report = steps.find((step) => String(step.run).includes("APPLE_SKIPPED_AFTER_RED"));
    expect(report.if).toBe(`\${{ failure() && github.event_name == 'pull_request' }}`);
    expect(steps.indexOf(report)).toBe(steps.length - 1);
  });
  it.each([
    [
      "端到端在 PR 上红了以后照跑",
      (steps) => {
        const e2e = steps.find((step) => step.run === "clients/apple/scripts/e2e.sh");
        e2e.if = `\${{ !cancelled() && steps.build.outcome == 'success' && needs.changes.outputs.e2e == 'true' }}`;
      },
    ],
    [
      "滚动测速用 always() 照跑",
      (steps) => {
        const scroll = steps.find((step) => String(step.run).includes("scroll-bench.sh"));
        scroll.if = `\${{ always() && env.SCROLL == 'true' }}`;
      },
    ],
    [
      "UI 测试在前面失败后照跑",
      (steps) => {
        const ui = steps.find((step) => String(step.run).includes("feature-ui-tests.xcresult"));
        ui.if = `\${{ failure() || ${ui.if.slice(4)}`;
      },
    ],
  ])("PR 上红了就停的规则拒绝%s", (_label, change) => {
    const changed = structuredClone(workflow);
    change(changed.jobs.iphone.steps);
    expect(() => validateApplePrStopsAfterFirstRed(stringify(changed))).toThrow(
      "APPLE_PR_STOPS_AFTER_FIRST_RED",
    );
  });
  it("三份审计共用同一次运行里编译一次的 App，只重跑审计时也找得到那次编译", () => {
    const build = workflow.jobs["iphone-accessibility-build"];
    expect(build.needs).toEqual(["changes", "iphone"]);
    expect(build.if).toContain("github.event_name != 'pull_request'");
    const compile = build.steps.find((step) => step.run?.startsWith("xcodebuild"))?.run ?? "";
    expect(compile).toContain("xcodebuild build-for-testing");
    expect(compile).toContain("-scheme Himawari");
    expect(compile).toContain("generic/platform=iOS Simulator");
    expect(compile).toContain("CODE_SIGNING_ALLOWED=NO");
    const upload = build.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
    expect(upload.with.name).toMatch(/^accessibility-build-\$\{\{ github\.run_attempt \}\}$/u);
    expect(upload.with["retention-days"]).toBe(1);
    expect(build.outputs.artifact).toBe(upload.with.name);
    const shards = workflow.jobs["iphone-accessibility"];
    expect(shards.needs).toEqual(["changes", "iphone-accessibility-build"]);
    const download = shards.steps.find((step) =>
      step.uses?.startsWith("actions/download-artifact@"),
    );
    expect(download.with.name).toContain("needs.iphone-accessibility-build.outputs.artifact");
    expect(shards.steps.some((step) => step.run?.includes("xcodebuild build"))).toBe(false);
  });
  it("深色那一遍审计真的在深色下跑：App 按启动参数切深色，不只靠模拟器的外观设置", () => {
    const audit = readFileSync(
      path.join(repositoryRoot, "clients/apple/App/UITests/AccessibilityAuditTests.swift"),
      "utf8",
    );
    expect(audit).toContain('"-HimawariDemoAppearance", appearance');
    expect(audit).toContain("launch(scene, appearance: mode.name)");
    const scenes = readFileSync(
      path.join(repositoryRoot, "clients/apple/Sources/HimawariShell/DemoScenes.swift"),
      "utf8",
    );
    expect(scenes).toContain('static let appearanceArgument = "-HimawariDemoAppearance"');
    expect(scenes).toContain(".preferredColorScheme(DemoScene.requestedColorScheme)");
  });
  it("不签名编译原生 Mac App 的 HimawariMac scheme", () => {
    const build =
      workflow.jobs.iphone.steps.find((step) => step.run?.includes("-scheme HimawariMac"))?.run ??
      "";
    expect(build).toContain("generic/platform=macOS");
    expect(build).toContain("CODE_SIGNING_ALLOWED=NO");
    expect(
      readFileSync(
        path.join(
          repositoryRoot,
          "clients/apple/App/Himawari.xcodeproj/xcshareddata/xcschemes/HimawariMac.xcscheme",
        ),
        "utf8",
      ),
    ).toContain('BlueprintName = "HimawariMac"');
  });
  it("PR 上合并前审这个 PR 碰到的页面场景，放在必需检查 apple/iphone 里，超出登记表就失败（I-121）", () => {
    const scenes = workflow.jobs.changes.steps.find((step) => step.id === "audit-scenes");
    expect(scenes.run).toContain("apple-audit-scenes.mjs");
    expect(workflow.jobs.changes.outputs.audit_scenes).toContain(
      "steps.audit-scenes.outputs.scenes",
    );
    const gate = workflow.jobs.iphone.steps.find((step) => step.id === "pr-audit");
    expect(gate.if).toContain("github.event_name == 'pull_request'");
    expect(gate.if).toContain("needs.changes.outputs.audit_scenes != ''");
    expect(gate["continue-on-error"]).toBeUndefined();
    expect(gate.env.TEST_RUNNER_HIMAWARI_AUDIT_ONLY).toContain(
      "needs.changes.outputs.audit_scenes",
    );
    expect(gate.run).toContain("-only-testing:HimawariUITests/AccessibilityAuditTests");
    expect(gate.run).toContain("set -o pipefail");
    expect(workflow.jobs.iphone.name).toBe("apple/iphone");
  });
  it("每个示例场景都跑苹果的无障碍审计，审计测试在 Himawari scheme 里，开跑前先把模拟器开机等它起来（I-132）", () => {
    const job = workflow.jobs["iphone-accessibility"];
    expect(job.name).toContain("apple/iphone-accessibility");
    expect(job.strategy.matrix.shard).toContain("needs.changes.outputs.audit_shards");
    const shard = job.steps.find((step) => step.run?.includes("xcodebuild test"));
    expect(shard.env.TEST_RUNNER_HIMAWARI_AUDIT_SHARD).toContain("matrix.shard");
    const audit = shard.run;
    expect(audit).toContain("xcodebuild test-without-building");
    expect(audit).toContain("-xctestrun");
    expect(audit).toContain("-only-testing:HimawariUITests");
    expect(audit).toContain("set -o pipefail");
    const boot = job.steps.findIndex((step) => step.run?.includes("simctl bootstatus"));
    expect(boot).toBeGreaterThan(-1);
    expect(job.steps[boot].run).toContain("-b");
    expect(job.steps[boot].env.UDID).toContain("steps.simulator.outputs.udid");
    expect(boot).toBeLessThan(job.steps.indexOf(shard));
    const scheme = readFileSync(
      path.join(
        repositoryRoot,
        "clients/apple/App/Himawari.xcodeproj/xcshareddata/xcschemes/Himawari.xcscheme",
      ),
      "utf8",
    );
    expect(scheme).toContain('BlueprintName = "HimawariUITests"');
    const project = readFileSync(
      path.join(repositoryRoot, "clients/apple/App/Himawari.xcodeproj/project.pbxproj"),
      "utf8",
    );
    expect(project).toContain('productType = "com.apple.product-type.bundle.ui-testing";');
    expect(project).toContain("TEST_TARGET_NAME = Himawari;");
  });
  it("每个不只改文档的 PR 都在 apple/iphone 那台 Mac 上起真后端跑 iPhone 端到端测试", () => {
    const job = workflow.jobs.iphone;
    expect(job.if).toContain("needs.changes.outputs.e2e == 'true'");
    const e2e = job.steps.find((step) => (step.run ?? "").includes("clients/apple/scripts/e2e.sh"));
    expect(e2e.if).toContain("needs.changes.outputs.e2e == 'true'");
    expect(e2e.env.HIMAWARI_E2E_DERIVED).toContain("runner.temp");
    expect(job.steps.some((step) => (step.run ?? "").startsWith("npm ci"))).toBe(true);
    expect(workflow.jobs.changes.outputs.e2e).toContain("steps.scope.outputs.e2e");
    expect(needsIphoneEndToEnd(["docs/adr/0001-x.md", "README.md"])).toBe(false);
    expect(
      needsIphoneEndToEnd(["docs/a.md", "clients/apple/Sources/HimawariChat/ChatView.swift"]),
    ).toBe(true);
    expect(needsIphoneEndToEnd(["packages/platform-node/src/device-api-routes.ts"])).toBe(true);
    expect(needsIphoneEndToEnd(null)).toBe(true);
  });
});

describe("跑 iPhone 端到端的作业", () => {
  it("[I-261216-t02m] 每个跑 e2e.sh 的作业都先装 Chromium，接手浏览器的用例要用真浏览器", () => {
    const directory = path.join(repositoryRoot, ".github/workflows");
    const jobs = readdirSync(directory)
      .filter((file) => file.endsWith(".yml"))
      .flatMap((file) =>
        Object.entries(parse(readFileSync(path.join(directory, file), "utf8")).jobs ?? {}).map(
          ([name, job]) => [`${file}#${name}`, job.steps ?? []],
        ),
      )
      .filter(([, steps]) =>
        steps.some((step) => (step.run ?? "").includes("clients/apple/scripts/e2e.sh")),
      );
    expect(jobs.map(([name]) => name).sort()).toEqual([
      "apple.yml#iphone",
      "testflight.yml#upload",
    ]);
    for (const [name, steps] of jobs) {
      const runs = steps.map((step) => step.run ?? "");
      const install = runs.indexOf("npx playwright install chromium");
      const e2e = runs.findIndex((run) => run.includes("clients/apple/scripts/e2e.sh"));
      const dependencies = runs.findIndex((run) => run.startsWith("npm ci"));
      expect({ name, installed: install > dependencies && install < e2e }).toEqual({
        name,
        installed: true,
      });
    }
  });
});

describe("TestFlight 工作流", () => {
  const workflow = parse(
    readFileSync(path.join(repositoryRoot, ".github/workflows/testflight.yml"), "utf8"),
  );
  it("端到端测试和上传在同一台 Mac 上先后跑，测试不过就不上传，上传不用再排一次队", () => {
    const macJobs = Object.values(workflow.jobs).filter((job) => job["runs-on"] === "macos-26");
    expect(macJobs).toEqual([workflow.jobs.upload]);
    const runs = workflow.jobs.upload.steps.map((step) => step.run ?? "");
    const e2e = runs.indexOf("clients/apple/scripts/e2e.sh");
    const upload = runs.indexOf("clients/apple/scripts/testflight.sh upload");
    expect(e2e).toBeGreaterThanOrEqual(0);
    expect(upload).toBeGreaterThan(e2e);
    expect(workflow.jobs.upload.steps[upload].if).not.toMatch(
      /always\(\)|failure\(\)|!cancelled\(\)/u,
    );
  });
});

describe("TestFlight 工作流", () => {
  const workflow = parse(
    readFileSync(path.join(repositoryRoot, ".github/workflows/testflight.yml"), "utf8"),
  );
  it("每天由生产机定时器触发一次（带 daily），上一个包以来没改 App 就不出；Andy 要时手动出（不带 daily 总是出），合并不再触发", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(workflow.jobs)).toEqual([
      "changes",
      "make-room",
      "upload",
      "resume",
      "symbols",
      "installable",
      "claim",
    ]);
    expect(workflow.jobs.changes.if).toContain("github.ref == 'refs/heads/main'");
    expect(workflow.jobs.changes.steps.at(-1).run).toContain("--changed-since-last-build");
    expect(workflow.jobs.upload.needs).toEqual(["changes", "make-room"]);
    expect(workflow.jobs.upload.if).toContain("!inputs.daily");
    expect(workflow.jobs.upload.if).toContain("needs.changes.outputs.client == 'true'");
  });
  it("出包先拿 Mac：排队中的苹果检查先让开，出包拿到 Mac 时重新排上，让位失败也照样出包", () => {
    const room = workflow.jobs["make-room"];
    expect(room["runs-on"]).toBe("ubuntu-24.04");
    expect(room.needs).toBe("changes");
    expect(room.if).toContain("!inputs.daily || needs.changes.outputs.client == 'true'");
    expect(room.permissions.actions).toBe("write");
    expect(room.steps.at(-1).run).toBe("node scripts/ci/testflight-priority.mjs yield");
    expect(workflow.jobs.upload.if).toMatch(
      /^\$\{\{ !cancelled\(\) && needs\.changes\.result == 'success'/u,
    );
    const resumeAtStart = workflow.jobs.upload.steps.findIndex((step) =>
      String(step.run ?? "").includes("testflight-priority.mjs resume"),
    );
    const firstTest = workflow.jobs.upload.steps.findIndex((step) =>
      String(step.run ?? "").includes("npm ci"),
    );
    expect(resumeAtStart).toBeGreaterThan(-1);
    expect(resumeAtStart).toBeLessThan(firstTest);
    expect(workflow.jobs.resume.needs).toEqual(["make-room", "upload"]);
    expect(workflow.jobs.resume.if).toContain("always()");
    expect(workflow.jobs.resume.steps.at(-1).run).toContain("testflight-priority.mjs resume");
  });
  it("读崩溃日志是单独的只读工作流，只能手动触发，不出包", () => {
    const crashes = parse(
      readFileSync(path.join(repositoryRoot, ".github/workflows/testflight-crashes.yml"), "utf8"),
    );
    expect(Object.keys(crashes.on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(crashes.jobs)).toEqual(["crashes"]);
    const run = crashes.jobs.crashes.steps.map((step) => step.run ?? "").join("\n");
    expect(run).not.toContain("testflight.sh");
  });
  it("正在出的包跑完再出下一个，连续合并时只留最新一次排队，不会一直被取消", () => {
    expect(workflow.concurrency.group).toMatch(/^testflight-/u);
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
  });
  it("main 上没有密钥时照样打 Release 归档、核对权限；有密钥时归档、核对后上传", () => {
    const steps = workflow.jobs.upload.steps;
    const archive = steps.find(
      (step) => step.run === "clients/apple/scripts/testflight.sh archive",
    );
    expect(archive.if).toContain("steps.keys.outputs.ready != 'true'");
    const upload = steps.find((step) => step.run === "clients/apple/scripts/testflight.sh upload");
    expect(upload.if).toContain("steps.keys.outputs.ready == 'true'");
    const script = readFileSync(
      path.join(repositoryRoot, "clients/apple/scripts/testflight.sh"),
      "utf8",
    );
    expect(script).toMatch(/archive_and_upload\(\) \{[^}]*archive_app/su);
    expect(script).toMatch(/archive_app\(\) \{[^}]*check_entitlements/su);
  });
  it("定时出包失败时同样留言请改了苹果客户端的 PR 认领", () => {
    expect(workflow.jobs.claim.if).toContain("inputs.daily");
    expect(workflow.jobs.claim.needs).toEqual(["changes", "upload", "installable", "symbols"]);
    expect(workflow.jobs.claim.if).toContain("failure()");
    expect(workflow.jobs.claim.steps.at(-1).run).toBe(
      "node scripts/ci/main-claim.mjs testflight.yml apple testflight/upload testflight/installable testflight/symbols",
    );
  });
  it("上传后从这次归档的符号文件生成函数名和行号表，在 Linux 机器上经部署钥匙送到生产机", () => {
    const steps = workflow.jobs.upload.steps;
    const generate = steps.find((step) => step.id === "symbols");
    expect(generate.if).toContain("steps.keys.outputs.ready == 'true'");
    expect(generate.run).toContain(
      'python3 -I clients/apple/scripts/app-symbols.py "$RUNNER_TEMP/Himawari.xcarchive" "$RUNNER_TEMP/app-symbols"',
    );
    expect(generate.run).toContain(
      'python3 -I clients/apple/scripts/app-symbols.py check "$RUNNER_TEMP/Himawari.xcarchive" "$RUNNER_TEMP/app-symbols"',
    );
    expect(steps.indexOf(generate)).toBeGreaterThan(
      steps.findIndex((step) => step.run === "clients/apple/scripts/testflight.sh upload"),
    );
    expect(workflow.jobs.upload.outputs.symbols).toContain("steps.symbols.outputs.ready");
    const job = workflow.jobs.symbols;
    expect(job.needs).toBe("upload");
    expect(job.if).toContain("needs.upload.outputs.symbols == 'true'");
    expect(job["runs-on"]).toMatch(/^ubuntu-/u);
    expect(job.environment).toBe("production");
    const send = job.steps.map((step) => step.run ?? "").join("\n");
    expect(send).toContain('"ops app-symbols" < "$table"');
    expect(job.steps.at(-1).run).toBe("rm -rf ~/.ssh");
    expect(job.steps.at(-1).if).toContain("always()");
  });
  it("上传成功后在 Linux 机器上读回苹果那边的处理状态，装不了或一直处理不完就判失败", () => {
    const job = workflow.jobs.installable;
    expect(job.needs).toEqual(["changes", "upload"]);
    expect(job["runs-on"]).toMatch(/^ubuntu-/u);
    expect(job.if).toContain("needs.upload.result == 'success'");
    expect(job.steps.at(-1).run).toBe(
      'node clients/apple/scripts/asc-build-state.mjs --version "$HIMAWARI_BUILD_NUMBER" --wait-minutes 40 --whats-new-file "$RUNNER_TEMP/whats-new.txt"',
    );
    expect(job.steps.map((step) => step.run ?? "").join("\n")).toContain(
      "clients/apple/scripts/testflight-notes.mjs",
    );
  });
});

describe("Mac 安装包每天凌晨出一次，客户端没改就不出", () => {
  const text = readFileSync(path.join(repositoryRoot, ".github/workflows/mac-release.yml"), "utf8");
  const workflow = parse(text);
  it("凌晨 3 点（JST）出包，从上次凌晨成功出包以后改了苹果客户端才出；手动触发随时出", () => {
    expect(() => validateMacReleaseNightly(text)).not.toThrow();
    const scope = workflow.jobs.changes.steps.at(-1);
    expect(scope.run).toContain("scripts/ci/apple-scope.mjs --since-release");
    expect(workflow.jobs.changes.if).toContain("github.event.schedule == '0 18 * * *'");
    expect(workflow.jobs.publish.needs).toBe("changes");
    expect(workflow.jobs.publish.if).toContain("!cancelled()");
  });
  it.each([
    [
      "每次推送到 main 都出包",
      (changed) => {
        changed.on.push = { branches: ["main"] };
      },
      "not on every push",
    ],
    [
      "没有凌晨定时",
      (changed) => {
        changed.on.schedule = [{ cron: "7,37 * * * *" }];
      },
      "builds nightly",
    ],
    [
      "客户端没改也照出",
      (changed) => {
        changed.jobs.publish.if = changed.jobs.publish.if.replace(
          " && needs.changes.outputs.client == 'true'",
          "",
        );
      },
      "only when the client changed",
    ],
    [
      "不从上次出包算改动",
      (changed) => {
        const step = changed.jobs.changes.steps.at(-1);
        step.run = step.run.replace("--since-release", "--since-green");
      },
      "--since-release",
    ],
  ])("拒绝%s", (_label, change, message) => {
    const changed = structuredClone(workflow);
    change(changed);
    expect(() => validateMacReleaseNightly(stringify(changed))).toThrow(message);
  });
});

describe("手动触发的 Mac 运行，同一分支新的一次取消旧的", () => {
  const read = (name) => readFileSync(path.join(repositoryRoot, ".github/workflows", name), "utf8");
  const all = Object.fromEntries(
    ["apple.yml", "apple-screens.yml", "mac-release.yml", "testflight.yml"].map((name) => [
      name,
      read(name),
    ]),
  );
  it("现有的苹果工作流都满足；只在 main 上出包的 Mac 安装包发布不要求取消", () => {
    expect(() => validateManualMacRunsSupersede(all)).not.toThrow();
    expect(parse(all["mac-release.yml"]).concurrency).toBeUndefined();
  });
  it.each([
    [
      "截图不取消旧的",
      "apple-screens.yml",
      (workflow) => {
        workflow.concurrency["cancel-in-progress"] = false;
      },
    ],
    [
      "苹果全套只取消 PR 上的旧运行",
      "apple.yml",
      (workflow) => {
        workflow.concurrency["cancel-in-progress"] = githubExpression(
          "github.event_name == 'pull_request'",
        );
      },
    ],
    [
      "并发组不按分支分",
      "apple-screens.yml",
      (workflow) => {
        workflow.concurrency.group = "apple-screens";
      },
    ],
  ])("拒绝%s", (_label, name, change) => {
    const workflow = parse(all[name]);
    change(workflow);
    expect(() => validateManualMacRunsSupersede({ [name]: stringify(workflow) })).toThrow(
      "MANUAL_MAC_RUN_SUPERSEDE",
    );
  });
});

describe("示例场景截图工作流", () => {
  const workflow = parse(
    readFileSync(path.join(repositoryRoot, ".github/workflows/apple-screens.yml"), "utf8"),
  );
  it("只能手动触发、只读权限，在免费的标准 Mac 机器上用 ui-review.sh 截深浅两张并上传", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    const job = workflow.jobs.screens;
    expect(job["runs-on"]).toBe(macRunnerLabel);
    const shoot = job.steps.find((step) =>
      step.run?.includes("clients/apple/scripts/ui-review.sh"),
    );
    expect(shoot.run).toContain('--only "$SCENES"');
    expect(shoot.env.SCENES).toContain("inputs.scenes");
    expect(shoot.env.TEXT_SIZE).toContain("inputs.text_size");
    expect(shoot.run).toContain('--text-size "$TEXT_SIZE"');
    const upload = job.steps.find((step) => step.with?.name === "apple-screens");
    expect(upload.if).toContain("always()");
  });
});
