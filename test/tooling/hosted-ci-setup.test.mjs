import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import {
  validateAppleAuditSchedule,
  validateAppleMacSlots,
  validateApplePullRequestPath,
  validateHostedRunners,
  validateMacReleaseNightly,
  validateManualMacRunsSupersede,
} from "../../scripts/ci/check-policy.mjs";
import {
  armRunnerLabel,
  githubExpression,
  linuxRunnerLabel,
  macRunnerLabel,
  repositoryRoot,
} from "../../scripts/ci/contracts.mjs";
import { requiredContexts } from "../../scripts/ci/merge-queue.mjs";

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
  it("ci.yml 里要系统包或浏览器的作业都先跑准备脚本", () => {
    const workflow = parse(
      readFileSync(path.join(repositoryRoot, ".github/workflows/ci.yml"), "utf8"),
    );
    for (const id of ["static", "tests", "tooling"]) {
      const runs = workflow.jobs[id].steps.map((step) => String(step.run ?? ""));
      const prepare = runs.findIndex((run) =>
        run.startsWith("sudo bash scripts/ci/prepare-hosted.sh "),
      );
      const firstUse = runs.findIndex(
        (run) => run.includes("scripts/ci/run.mjs") || run.includes("playwright/cli.js install"),
      );
      expect(prepare, id).toBeGreaterThanOrEqual(0);
      expect(firstUse, id).toBeGreaterThan(prepare);
    }
  });
  it("node 不可执行时以 64 退出并说明原因", () => {
    const result = run(["/nonexistent/node"]);
    expect(result.status).toBe(64);
    expect(result.stderr).toContain("CI_HOSTED_PREPARE_NODE_MISSING /nonexistent/node");
  });
  it("装备份测试要的 restic 和浏览器的系统依赖，不装旧进程沙箱的包", () => {
    const text = readFileSync(script, "utf8");
    expect(text).toMatch(/^system_packages=\(restic\)$/mu);
    expect(text).toMatch(/apt-get install .*"\$\{system_packages\[@\]\}"/u);
    expect(text).not.toMatch(/bubblewrap|bwrap|socat|apparmor/u);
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
  it("装系统包时镜像卡住超时就隔一会儿重试，几次都不行才失败，不再一次超时整个作业就红", () => {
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
    expect(publish.if).toContain("inputs.mode == 'build'");
    expect(workflow.on.workflow_dispatch.inputs.mode.options).toEqual([
      "build",
      "check",
      "nightly",
    ]);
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
  const step = (id) => workflow.jobs.changes.steps.find((each) => each.id === id);
  const appleText = readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8");
  const suiteText = readFileSync(
    path.join(repositoryRoot, ".github/workflows/main-iphone.yml"),
    "utf8",
  );
  it("main 上同时只跑一次，排队的只留最新一次；PR 按自己改的文件算要不要占 Mac", () => {
    const group = workflow.concurrency.group;
    expect(group).toContain("github.event_name");
    expect(group).toContain("github.event.pull_request.number || github.ref");
    expect(group).not.toContain("github.sha");
    expect(workflow.concurrency["cancel-in-progress"]).toBe(
      githubExpression(
        "github.event_name == 'pull_request' || github.event_name == 'workflow_dispatch' && github.ref != 'refs/heads/main'",
      ),
    );
    const scope = step("scope");
    expect(scope.run).toContain('apple-scope.mjs --pull-request "$PR_BASE" "$GITHUB_SHA"');
    expect(scope.env.GH_TOKEN).toContain("github.token");
    expect(scope.env.PR_BASE).toBe(githubExpression("steps.pr-base.outputs.sha || ''"));
    expect(workflow.jobs.changes.permissions).toEqual({
      contents: "read",
      actions: "read",
      checks: "read",
    });
    expect(workflow.jobs.changes.steps.map((each) => each.run)).toContain(
      'echo "::notice title=apple-tested::APPLE_TESTED $GITHUB_SHA"',
    );
  });

  it("只在免费的标准机器上跑，只读权限，跳过草稿，没碰 iPhone 客户端时不占 Mac 机器", () => {
    expect(Object.keys(workflow.jobs)).toEqual([
      "changes",
      "iphone",
      "iphone-accessibility-build",
      "iphone-accessibility",
      "scroll",
    ]);
    const { changes, ...macJobs } = workflow.jobs;
    expect(changes["runs-on"]).toBe(armRunnerLabel);
    expect(changes.if).toContain("github.event.pull_request.draft != true");
    for (const [, job] of Object.entries(macJobs)) {
      expect(job["runs-on"]).toBe(macRunnerLabel);
      expect([job.needs].flat()).toContain("changes");
      expect(job.if).toMatch(
        /needs\.changes\.outputs\.client == 'true'|needs\.iphone-accessibility-build\.result == 'success'/u,
      );
    }
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(Object.values(macJobs).every((job) => job.permissions === undefined)).toBe(true);
    expect(() =>
      validateHostedRunners({
        "apple.yml": readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8"),
      }),
    ).not.toThrow();
  });

  it("PR 上只开一台 Mac：编译 Mac App 并跑单元测试、编译 iPhone App、跑本 PR 改到的界面测试，审计和测速不在 PR 上跑；模拟器等全部编译完才开机（运行 51071030924 边编译边开机，慢了约 6 分钟）", () => {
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
    const at = (text) =>
      workflow.jobs.iphone.steps.findIndex((each) => String(each.run).includes(text));
    const order = [
      "mac-app-and-unit-tests.sh",
      "mac-ui-review.sh",
      "suite-build.sh",
      "dsymutil",
      "ready-simulator.sh",
      "suite-machine.sh",
      "iphone-suite.mjs",
    ].map(at);
    expect(order[0]).toBeGreaterThan(0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("没有改到界面测试、也没有页面要截图时不开模拟器；改到了界面测试才等机器安静下来再跑，时间不够的留给合并后", () => {
    const steps = workflow.jobs.iphone.steps;
    const run = (text) => steps.find((each) => String(each.run).includes(text));
    expect(step("units").run).toContain('apple-ui-tests.mjs "$PR_BASE" "$GITHUB_SHA"');
    expect(workflow.jobs.iphone.env.UNITS).toBe(
      githubExpression("needs.changes.outputs.units || '[]'"),
    );
    const room = steps.find((each) => each.id === "room");
    expect(room.if).toBe(githubExpression("env.UNITS != '[]' || env.SCENES != ''"));
    expect(room.run).toBe("node scripts/ci/simulator-room.mjs");
    expect(steps.indexOf(room)).toBe(steps.indexOf(run("ready-simulator.sh")) - 1);
    expect(run("ready-simulator.sh").if).toBe(
      githubExpression("steps.room.outputs.room == 'true'"),
    );
    for (const text of ["suite-machine.sh", "iphone-suite.mjs"])
      expect(run(text).if).toBe(
        githubExpression("env.UNITS != '[]' && steps.room.outputs.room == 'true'"),
      );
    expect(run("iphone-suite.mjs").run).toContain('--pull-request-until "$TESTS_UNTIL"');
    for (const text of ["mac-app-and-unit-tests.sh", "suite-build.sh"])
      expect(run(text).if).toBeUndefined();
  });

  it("改了 Mac 界面才截 Mac 窗口，用同一次编译的 App，截图留得下来（ADR 0394 决定 14）", () => {
    const steps = workflow.jobs.iphone.steps;
    const review = steps.find((each) => String(each.run).includes("mac-ui-review.sh"));
    const built = steps.find((each) => String(each.run).includes("mac-app-and-unit-tests.sh"));
    expect(workflow.jobs.changes.outputs.mac_windows).toBe(
      githubExpression("steps.units.outputs.mac_windows"),
    );
    expect(review.if).toBe(githubExpression("needs.changes.outputs.mac_windows == 'true'"));
    expect(built.run).toContain('"$RUNNER_TEMP/mac"');
    expect(review.run).toContain('--products "$RUNNER_TEMP/mac/Build/Products/Debug"');
    expect(review["continue-on-error"]).toBeUndefined();
    const kept = steps.find((each) => each.with?.name === "mac-windows");
    expect(kept.if).toContain("(success() || failure())");
  });

  it("滚动测速作业用开了优化的调试版跑长对话滚动脚本，并上传结果", () => {
    const steps = workflow.jobs.scroll.steps;
    expect(steps.filter((step) => step.run?.includes("scroll-build.sh"))).toHaveLength(2);
    const build = readFileSync(
      path.join(repositoryRoot, "clients/apple/scripts/scroll-build.sh"),
      "utf8",
    );
    expect(build).toContain("-scheme Himawari ");
    expect(build).toContain("SWIFT_OPTIMIZATION_LEVEL=-O");
    expect(build).toContain("CODE_SIGNING_ALLOWED=NO");
    const bench = steps.find((step) =>
      step.run?.startsWith("bash clients/apple/scripts/scroll-bench.sh"),
    );
    expect(bench?.run).toContain('--loads "$LOADS"');
    expect(bench?.run).toContain(`--profile "$PROFILE"`);
    expect(bench?.env.PROFILE).toContain("realistic");
    expect(bench?.env.LOADS).toBe(githubExpression("inputs.loads || 'all'"));
    const everyLoad = /^all_loads="(.+)"$/mu.exec(
      readFileSync(path.join(repositoryRoot, "clients/apple/scripts/scroll-bench.sh"), "utf8"),
    )[1];
    expect(everyLoad.split(",")).toEqual(
      expect.arrayContaining(["baseline", "realistic", "plain", "idle-realistic-still"]),
    );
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
    expect(build?.run).toContain('scroll-build.sh "$source" "$RUNNER_TEMP/dd"');
  });
  it("编完 iPhone App 就拿它生成一份函数名和行号表，并和苹果的 dwarfdump 抽样对照，TestFlight 送服务器的表用的是同一个脚本", () => {
    const steps = workflow.jobs.iphone.steps;
    const build = steps.findIndex((step) => String(step.run).includes("suite-build.sh"));
    const index = steps.findIndex((step) => step.run?.includes("app-symbols.py check"));
    expect(build).toBeGreaterThan(0);
    expect(index).toBeGreaterThan(build);
    const run = steps[index].run;
    expect(steps[index].if).toBeUndefined();
    expect(run).toContain('xcrun dsymutil "$binary" -o "$archive/dSYMs/Himawari.app.dSYM"');
    expect(run.indexOf('app-symbols.py "$archive"')).toBeGreaterThan(-1);
    expect(run.indexOf('app-symbols.py "$archive"')).toBeLessThan(
      run.indexOf("app-symbols.py check"),
    );
  });
  it("用本机临时签名、不用苹果证书编译 iPhone 的 Himawari scheme", () => {
    const build = readFileSync(
      path.join(repositoryRoot, "clients/apple/scripts/suite-build.sh"),
      "utf8",
    );
    expect(build).toContain("-scheme Himawari ");
    expect(build).toContain("generic/platform=iOS Simulator");
    expect(build).toContain("CODE_SIGN_IDENTITY=- ");
    expect(build).toContain("DEVELOPMENT_TEAM= ");
  });
  it("手动跑的苹果检查排成一条队，同时只占一台 Mac，其余留给 PR 的 apple/iphone；每晚那次在 main-iphone.yml 里一份一份领", () => {
    const text = readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8");
    expect(() => validateAppleMacSlots(text)).not.toThrow();
    const chain = ["iphone-accessibility-build", "iphone-accessibility", "scroll"];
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
      "审计和测速同时开跑",
      (jobs) => {
        jobs.scroll.needs = "changes";
      },
      "main starts 2 Mac jobs at once",
    ],
    [
      "三份审计同时跑",
      (jobs) => {
        delete jobs["iphone-accessibility"].strategy["max-parallel"];
      },
      "set max-parallel: 1",
    ],
    [
      "手动审也用两台",
      (jobs) => {
        jobs["iphone-accessibility"].strategy["max-parallel"] = 2;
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
  it("无障碍审计每天半夜跑一次，由生产机准点触发，GitHub 自己的定时只兜底；在 main-iphone.yml 里一份一份领，推送和 PR 都不跑", () => {
    expect(() => validateAppleAuditSchedule(suiteText, { "apple.yml": appleText })).not.toThrow();
    expect(parse(suiteText).on.schedule).toEqual([{ cron: "0 18 * * *" }]);
    expect(workflow.on.schedule).toBeUndefined();
    expect(workflow.jobs.scroll.if).toContain("github.event_name != 'pull_request'");
  });
  const nightlyRules = (change) => {
    const [suite, apple] = [parse(suiteText), structuredClone(workflow)];
    change({ suite, apple });
    return () => validateAppleAuditSchedule(stringify(suite), { "apple.yml": stringify(apple) });
  };
  it.each([
    [
      "没有定时触发",
      ({ suite }) => {
        delete suite.on.schedule;
      },
      "runs nightly",
    ],
    [
      "只剩晚几小时的 GitHub 定时，生产机没法准点触发",
      ({ suite }) => {
        delete suite.on.workflow_dispatch.inputs.audit;
      },
      "NIGHTLY_ON_TIME the production timer",
    ],
    [
      "准点那次和手动那次分不清",
      ({ suite }) => {
        delete suite["run-name"];
      },
      "NIGHTLY_ON_TIME run-name",
    ],
    [
      "PR 上又跑审计",
      ({ apple }) => {
        apple.jobs["iphone-accessibility"].if = apple.jobs["iphone-accessibility"].if.replace(
          " && github.event_name != 'pull_request'",
          "",
        );
      },
      "iphone-accessibility must not run on pull_request",
    ],
    [
      "没人每晚审计",
      ({ suite }) => {
        delete suite.jobs.audit;
      },
      "must run the nightly accessibility audit piece by piece",
    ],
    [
      "没人每晚测速",
      ({ suite }) => {
        delete suite.jobs.scroll;
      },
      "must run the nightly scroll test piece by piece",
    ],
    [
      "12-24、12-25 两晚的写法：定时那次在一趟运行里审完，没给到 Mac 的份没人补",
      ({ apple }) => {
        apple.on.schedule = [{ cron: "0 18 * * *" }];
      },
      "pieces GitHub gives no Mac are never made up there (I-261209-l9v2)",
    ],
  ])("凌晨审计的规则拒绝%s", (_label, change, message) => {
    expect(nightlyRules(change)).toThrow(message);
  });
  it("合并前只跑本 PR 新增或改动的界面测试，整套挪到合并后的 main 上（ADR 0373）", () => {
    expect(() => validateApplePullRequestPath(stringify(workflow), suiteText)).not.toThrow();
  });
  it.each([
    [
      "main 推送又在 apple.yml 里跑",
      (changed) => {
        changed.on.push = { branches: ["main"] };
      },
      "must not run on pushes to main",
    ],
    [
      "合并前又跑整套端到端",
      ({ jobs }) => {
        jobs.iphone.steps.push({ name: "端到端", run: "clients/apple/scripts/e2e.sh" });
      },
      "runs part of the whole iPhone suite before the merge",
    ],
    [
      "合并前又跑审计",
      ({ jobs }) => {
        jobs.iphone.steps.push({
          name: "审计",
          run: "xcodebuild test -only-testing:HimawariUITests/AccessibilityAuditTests",
        });
      },
      "runs part of the whole iPhone suite before the merge",
    ],
    [
      "前面红了还接着跑测试",
      ({ jobs }) => {
        const tests = jobs.iphone.steps.find((each) => each.id === "changed-tests");
        tests.if = githubExpression("failure() || env.UNITS != '[]'");
      },
      "still runs after an earlier step failed",
    ],
    [
      "apple/iphone 又放回每天定时跑",
      ({ jobs }) => {
        jobs.iphone.if = githubExpression("needs.changes.outputs.client == 'true'");
      },
      "runs only on pull requests",
    ],
  ])("合并前那台 Mac 的规则拒绝%s", (_label, change, message) => {
    const changed = structuredClone(workflow);
    change(changed);
    expect(() => validateApplePullRequestPath(stringify(changed), suiteText)).toThrow(message);
  });
  it("合并后没人跑整套测试时拦下，不会两头都没人测", () => {
    const without = parse(suiteText);
    delete without.on.push;
    expect(() => validateApplePullRequestPath(stringify(workflow), stringify(without))).toThrow(
      "nothing runs the whole iPhone suite",
    );
  });
  it("三份审计共用同一次运行里编译一次的 App，只重跑审计时也找得到那次编译", () => {
    const build = workflow.jobs["iphone-accessibility-build"];
    expect(build.needs).toBe("changes");
    expect(build.if).toContain("github.event_name != 'pull_request'");
    expect(build.steps.map((each) => each.run)).toContain(
      'clients/apple/scripts/suite-build.sh "$GITHUB_WORKSPACE" "$RUNNER_TEMP/dd"',
    );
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
  it("Mac App 和全部单元测试只编译一次，Package.swift 里每个测试目标都在 HimawariMac scheme 里，不会悄悄少跑", () => {
    const script = readFileSync(
      path.join(repositoryRoot, "clients/apple/scripts/mac-app-and-unit-tests.sh"),
      "utf8",
    );
    expect(script).toContain('-workspace "$workspace"');
    expect(script).not.toContain("-project ");
    expect(script).toMatch(/scheme_name="\$\{3:-HimawariMac\}"/u);
    expect(script).toContain('-scheme "$scheme_name"');
    expect(script).toContain("CODE_SIGNING_ALLOWED=NO");
    expect(script).toContain('ARCHS="$machine"');
    expect(script.indexOf("build-for-testing")).toBeLessThan(
      script.indexOf("test-without-building"),
    );
    const scheme = readFileSync(
      path.join(
        repositoryRoot,
        "clients/apple/App/Himawari.xcodeproj/xcshareddata/xcschemes/HimawariMac.xcscheme",
      ),
      "utf8",
    );
    expect(scheme).toContain('BlueprintName = "HimawariMac"');
    const workspace = readFileSync(
      path.join(
        repositoryRoot,
        "clients/apple/App/HimawariMac.xcworkspace/contents.xcworkspacedata",
      ),
      "utf8",
    );
    expect(
      [...workspace.matchAll(/location = "([^"]+)"/gu)].map(([, location]) => location),
    ).toEqual(["group:Himawari.xcodeproj", "group:.."]);
    const manifest = readFileSync(path.join(repositoryRoot, "clients/apple/Package.swift"), "utf8");
    const targets = [...manifest.matchAll(/\.testTarget\(\s*name: "(\w+)"/gu)].map(
      ([, name]) => name,
    );
    const testsIn = (text) =>
      [
        ...text.matchAll(/<TestableReference\s+skipped = "NO">[\s\S]*?BlueprintName = "(\w+)"/gu),
      ].map(([, name]) => name);
    const readsPictures = testsIn(
      readFileSync(
        path.join(
          repositoryRoot,
          "clients/apple/App/Himawari.xcodeproj/xcshareddata/xcschemes/HimawariPictureWords.xcscheme",
        ),
        "utf8",
      ),
    );
    expect(targets.length).toBeGreaterThan(3);
    expect(readsPictures).toEqual(["HimawariPictureWordsTests"]);
    expect([...testsIn(scheme), ...readsPictures].sort()).toEqual(targets.sort());
    const written = execFileSync("git", ["ls-files", "--", "clients/apple/Tests"], {
      cwd: repositoryRoot,
      encoding: "utf8",
    }).split("\n");
    expect(
      targets.filter(
        (name) =>
          !written.some(
            (file) => file.startsWith(`clients/apple/Tests/${name}/`) && file.endsWith(".swift"),
          ),
      ),
    ).toEqual([]);
  });
  it("只有真 iPhone 才编得到的代码一改，就照出包那样编一次正式版，合并队列等它过（事故 I-112 第 16 次）", () => {
    const real = parse(
      readFileSync(path.join(repositoryRoot, ".github/workflows/real-iphone-build.yml"), "utf8"),
    );
    expect(Object.keys(real.jobs)).toEqual(["build"]);
    const script = "clients/apple/scripts/iphone-release-build.sh";
    expect(real.jobs.build.steps.at(-1).run).toBe(
      `${script} "$GITHUB_WORKSPACE" "$RUNNER_TEMP/dd"`,
    );
    const compile = readFileSync(path.join(repositoryRoot, script), "utf8");
    const archive = readFileSync(
      path.join(repositoryRoot, "clients/apple/scripts/testflight.sh"),
      "utf8",
    );
    for (const same of [
      "-scheme Himawari ",
      "-configuration Release ",
      "-destination 'generic/platform=iOS' ",
    ]) {
      expect(compile).toContain(same);
      expect(archive).toContain(same);
    }
    expect(requiredContexts).toContainEqual(
      expect.objectContaining({
        name: real.jobs.build.name,
        workflow: "real-iphone-build.yml",
        entryJob: real.jobs.build.name,
        optional: true,
      }),
    );
    const paths = real.on.pull_request.paths;
    const files = execFileSync("git", ["ls-files", "--", "clients/apple", ".github/workflows"], {
      cwd: repositoryRoot,
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => file && existsSync(path.join(repositoryRoot, file)));
    const covers = (entry, file) =>
      entry.endsWith("/**") ? file.startsWith(entry.slice(0, -2)) : entry === file;
    const starts = (file) => paths.some((entry) => covers(entry, file));
    expect(paths.filter((entry) => !files.some((file) => covers(entry, file)))).toEqual([]);
    const onlyOnAPhone = files.filter(
      (file) =>
        /^clients\/apple\/(?:App|Sources)\/.*\.swift$/u.test(file) &&
        /#(?:if|elseif)\b.*(?:canImport\(ScreenCaptureKit\)|targetEnvironment\(simulator\))/u.test(
          readFileSync(path.join(repositoryRoot, file), "utf8"),
        ),
    );
    expect(onlyOnAPhone.length).toBeGreaterThan(0);
    expect(onlyOnAPhone.filter((file) => !starts(file))).toEqual([]);
  });
  it("真的从图里认字的测试单独在 macos-26 上跑：xcode-27 的虚拟机跑不了苹果的认字（运行 52851849984）；认字代码一改就跑，合并队列等它过", () => {
    const words = parse(
      readFileSync(path.join(repositoryRoot, ".github/workflows/picture-words.yml"), "utf8"),
    );
    expect(Object.keys(words.jobs)).toEqual(["read"]);
    expect(words.jobs.read["runs-on"]).toBe("macos-26");
    expect(words.jobs.read.steps.at(-1).run).toBe(
      'clients/apple/scripts/mac-app-and-unit-tests.sh "$GITHUB_WORKSPACE" "$RUNNER_TEMP/mac" HimawariPictureWords',
    );
    expect(requiredContexts).toContainEqual(
      expect.objectContaining({
        name: words.jobs.read.name,
        workflow: "picture-words.yml",
        entryJob: words.jobs.read.name,
        optional: true,
      }),
    );
    const paths = words.on.pull_request.paths;
    const starts = (file) =>
      paths.some((entry) =>
        entry.endsWith("/**") ? file.startsWith(entry.slice(0, -2)) : entry === file,
      );
    const files = execFileSync("git", ["ls-files", "--", "clients/apple"], {
      cwd: repositoryRoot,
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    for (const entry of paths) {
      const real = entry.endsWith("/**")
        ? files.some((file) => file.startsWith(entry.slice(0, -2)))
        : existsSync(path.join(repositoryRoot, entry));
      expect({ entry, real }).toEqual({ entry, real: true });
    }
    const readers = files.filter(
      (file) =>
        /^clients\/apple\/Sources\/.*\.swift$/u.test(file) &&
        /VNRecognizeTextRequest|RecognizeTextRequest\(|RecognizeDocumentsRequest\(/u.test(
          readFileSync(path.join(repositoryRoot, file), "utf8"),
        ),
    );
    expect(readers.length).toBeGreaterThan(0);
    expect(readers.filter((file) => !starts(file))).toEqual([]);
  });
  describe("Mac 上编译一次、跑全部单元测试的脚本", () => {
    const script = path.join(repositoryRoot, "clients/apple/scripts/mac-app-and-unit-tests.sh");
    const targets = [
      ...readFileSync(
        path.join(
          repositoryRoot,
          "clients/apple/App/Himawari.xcodeproj/xcshareddata/xcschemes/HimawariMac.xcscheme",
        ),
        "utf8",
      ).matchAll(/<TestableReference\s+skipped = "NO">[\s\S]*?BlueprintName = "(\w+)"/gu),
    ].map(([, name]) => name);
    const swiftRun = (count) =>
      `\u2714 Test run with ${count} tests in 1 suite passed after 0.1 seconds.`;
    const passing = [
      `Test Suite '${targets[0]}.xctest' passed at 2026-12-22 13:05:48.181.`,
      "\t Executed 7 tests, with 0 failures (0 unexpected) in 0.199 (0.248) seconds",
      ...targets.map(() => swiftRun(3)),
    ].join("\n");
    const runScript = ({ built = targets, log, script: tried = script, crash, stuck }) => {
      const root = mkdtempSync(path.join(tmpdir(), "mac-unit-tests-"));
      const reports = path.join(root, "home/Library/Logs/DiagnosticReports");
      mkdirSync(reports, { recursive: true });
      if (crash) writeFileSync(path.join(reports, "xctest.ips"), crash);
      const bin = path.join(root, "bin");
      mkdirSync(bin);
      writeFileSync(
        path.join(bin, "xcodebuild"),
        `#!/usr/bin/env bash
set -eu
products="${root}/derived/Build/Products"
if [ "$1" = build-for-testing ]; then
  mkdir -p "$products/Debug"
  : > "$products/HimawariMac_macosx26.0-arm64.xctestrun"
  case " $* " in *" -project "*) exit 0 ;; esac
  for name in ${built.join(" ")}; do
    mkdir "$products/Debug/$name.xctest"
    echo "<string>__TESTROOT__/Debug/$name.xctest</string>" >> "$products/HimawariMac_macosx26.0-arm64.xctestrun"
  done
  exit 0
fi
case " $* " in *" -scheme "*)
  echo "xcodebuild: error: Failed to build project Himawari with scheme HimawariMac.: There are no test bundles available to test."
  exit 70 ;;
esac
echo "xcodebuild unbuffered=\${NSUnbufferedIO:-NO} tests=\${TEST_RUNNER_NSUnbufferedIO:-NO}"
cat <<'LOG'
${log ?? passing}
LOG
${stuck ? `: > "${root}/logged"\nexec /bin/sleep 60` : ""}
exit ${crash ? 65 : 0}
`,
        { mode: 0o755 },
      );
      if (stuck)
        writeFileSync(
          path.join(bin, "sleep"),
          `#!/usr/bin/env bash\nuntil [ -e "${root}/logged" ]; do /bin/sleep 0.05; done\nexec /bin/sleep "$@"\n`,
          { mode: 0o755 },
        );
      const result = spawnSync("bash", [tried, repositoryRoot, path.join(root, "derived")], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: path.join(root, "home"),
          PATH: `${bin}:${process.env.PATH}`,
          ...(stuck ? { UNIT_TESTS_LIMIT_SECONDS: "2" } : {}),
        },
      });
      rmSync(root, { recursive: true, force: true });
      return result;
    };

    it("按编好的测试清单跑，不再按 scheme 找：scheme 里引用的是包里的测试，只测不编时 Xcode 找不到它们（运行 50943851762）", () => {
      const result = runScript({});
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        `UNIT_TESTS_PASSED bundles=${targets.length} swift_testing=${targets.length * 3} xctest=7 `,
      );
    });

    it("换回直接用工程编译就失败：包只是工程引用的依赖时，Xcode 不报错，却一个包里的测试都不编（运行 51054764352）", () => {
      const directory = mkdtempSync(path.join(tmpdir(), "mac-unit-project-"));
      const tried = path.join(directory, "by-project.sh");
      writeFileSync(
        tried,
        readFileSync(script, "utf8").replace('-workspace "$workspace"', '-project "$workspace"'),
      );
      const result = runScript({ script: tried });
      rmSync(directory, { recursive: true, force: true });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`UNIT_TESTS_NOT_BUILT: ${[...targets].sort().join(" ")}\n`);
    });

    it("编好了却有一个测试包没报结果，不算通过", () => {
      const result = runScript({
        log: targets
          .slice(1)
          .map(() => swiftRun(3))
          .join("\n"),
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        `UNIT_TESTS_NONE_RAN: ${targets.length - 1} of ${targets.length} test bundles`,
      );
    });

    it("少编了一个测试目标就失败，并说出是哪一个", () => {
      const [dropped, ...built] = targets;
      const result = runScript({ built });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`UNIT_TESTS_NOT_BUILT: ${dropped}\n`);
    });

    it("单元测试进程自己崩了，日志点名崩在哪一行，不只列出没跑完的测试（运行 51183084697）", () => {
      const [header, ...body] = readFileSync(
        path.join(
          repositoryRoot,
          "test/tooling/fixtures/app-crashes/Himawari-2026-12-21-233924.ips",
        ),
        "utf8",
      ).split("\n");
      const report = JSON.parse(body.join("\n"));
      const crash = [
        JSON.stringify({ ...JSON.parse(header), app_name: "xctest", bundleID: undefined }),
        JSON.stringify({
          ...report,
          captureTime: new Date(Date.now() + 60_000).toISOString(),
          usedImages: report.usedImages.map(({ name }) => ({
            name: name === "Himawari.debug.dylib" ? "HimawariChatTests" : name,
          })),
        }),
      ].join("\n");
      const result = runScript({ log: "** TEST EXECUTE FAILED **", crash });
      expect(result.status).toBe(65);
      expect(result.stdout).toContain("APP_CRASHED App 闪退：xctest");
      expect(result.stdout).toMatch(/HimawariChatTests {2}AvatarDriver\.holdStill\(\)/u);
    });

    it("测试卡住不动时自己停下来，点名哪几条开始了没跑完，不白等到作业超时（运行 52621949901）", () => {
      const result = runScript({
        stuck: true,
        log: [
          "\u25c7 Test run started.",
          '\u25c7 Test "中文、日文、英文的截屏都认得出" started.',
          '\u25c7 Test "没有字的图不编出字来" started.',
          "\u25c7 Test scenes() started.",
          '\u2714 Test "没有字的图不编出字来" passed after 0.1 seconds.',
          "\u2718 Test scenes() failed after 0.2 seconds with 1 issue.",
          "\u25c7 Test kinds(name:) started.",
          '\u25c7 Test case passing 1 argument name \u2192 "a.md" to kinds(name:) started.',
          "\u2714 Test kinds(name:) with 2 test cases passed after 0.001 seconds.",
          "Test Case '-[HimawariCoreTests.MainWorkTests testIdle]' started.",
          "Test Case '-[HimawariCoreTests.MainWorkTests testIdle]' passed (0.002 seconds).",
        ].join("\n"),
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        'UNIT_TESTS_STUCK seconds=2: started but never finished:\n  Test "中文、日文、英文的截屏都认得出"\n',
      );
      expect(result.stdout.split("\n").filter((line) => line.startsWith("  Test"))).toHaveLength(1);
      expect(result.stdout).toContain("xcodebuild unbuffered=YES tests=YES");
    });

    it("一条都没跑到不算通过", () => {
      const result = runScript({ log: "** TEST EXECUTE SUCCEEDED **" });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("UNIT_TESTS_NONE_RAN");
    });
  });
  it("每个示例场景都跑苹果的无障碍审计，审计测试在 Himawari scheme 里，开跑前先把模拟器开机等它起来（I-132）", () => {
    const job = workflow.jobs["iphone-accessibility"];
    expect(job.name).toContain("apple/iphone-accessibility");
    expect(job.strategy.matrix.shard).toContain("needs.changes.outputs.audit_shards");
    const shard = job.steps.find((step) => step.run?.includes("audit-scenes.sh"));
    expect(shard.env.AUDIT_SHARD).toContain("matrix.shard");
    expect(shard.run).toContain("apple-audit-chunks.mjs");
    const audit = readFileSync(
      path.join(repositoryRoot, "clients/apple/scripts/audit-scenes.sh"),
      "utf8",
    );
    expect(audit).toContain("xcodebuild test-without-building");
    expect(audit).toContain("-xctestrun");
    expect(audit).toContain("-only-testing:HimawariUITests");
    expect(audit).toContain("PIPESTATUS[0]");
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
      .filter(([, steps]) => steps.some((step) => (step.run ?? "").includes("--units")));
    expect(jobs.map(([name]) => name).sort()).toEqual([
      "apple-screens.yml#screens",
      "apple.yml#iphone",
      "main-iphone.yml#tests",
    ]);
    for (const [name, steps] of jobs) {
      const install = steps.findIndex((step) =>
        String(step.run).startsWith(
          "npm ci --no-audit --no-fund && npx playwright install chromium",
        ),
      );
      const tests = steps.findIndex((step) => (step.run ?? "").includes("--units"));
      expect({ name, installed: install > 0 && install < tests }).toEqual({
        name,
        installed: true,
      });
      expect(steps[install].if).toContain("'e2e:'");
    }
  });
});

describe("TestFlight 工作流", () => {
  const workflow = parse(
    readFileSync(path.join(repositoryRoot, ".github/workflows/testflight.yml"), "utf8"),
  );
  it("出包只归档和上传：不跑测试、不装依赖，只占一台 Mac，30 分钟内必须结束（ADR 0373）", () => {
    const macJobs = Object.values(workflow.jobs).filter((job) => job["runs-on"] === "xcode-27");
    expect(macJobs).toEqual([workflow.jobs.upload]);
    expect(workflow.jobs.upload["timeout-minutes"]).toBeLessThanOrEqual(30);
    const runs = workflow.jobs.upload.steps.map((step) => step.run ?? "");
    expect(runs).toContain("clients/apple/scripts/testflight.sh upload");
    expect(runs.join("\n")).not.toMatch(/e2e\.sh|npm ci|playwright|simctl|xcodebuild test/u);
  });
  it("测试内容第一行写明整套 iPhone 测试在这个提交上过没过", () => {
    for (const job of [workflow.jobs.upload, workflow.jobs.installable]) {
      const run = job.steps.map((step) => step.run ?? "").join("\n");
      const notes = run.indexOf("clients/apple/scripts/testflight-notes.mjs");
      const status = run.indexOf(
        'node scripts/ci/full-suite-status.mjs "$COMMIT" "$RUNNER_TEMP/whats-new.txt"',
      );
      expect(notes).toBeGreaterThanOrEqual(0);
      expect(status).toBeGreaterThan(notes);
      expect(run.indexOf("asc-build-state.mjs")).toBeGreaterThan(status);
      expect(job.permissions.actions).toBe("read");
    }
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
      "upload",
      "symbols",
      "installable",
      "claim",
    ]);
    expect(workflow.jobs.changes.if).toContain("github.ref == 'refs/heads/main'");
    const choose = workflow.jobs.changes.steps.at(-1);
    expect(choose.run).toBe("node scripts/ci/package-commit.mjs");
    expect(choose.env.DAILY).toBe(githubExpression("inputs.daily"));
    expect(workflow.jobs.upload.needs).toBe("changes");
    expect(workflow.jobs.upload.if).toContain("!inputs.daily");
    expect(workflow.jobs.upload.if).toContain("needs.changes.outputs.client == 'true'");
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
  it("归档、写测试内容、等苹果处理完都用选定的那个提交，不用触发时的最新提交", () => {
    for (const job of [workflow.jobs.upload, workflow.jobs.installable]) {
      expect(job.steps[0].with.ref).toBe(githubExpression("needs.changes.outputs.commit"));
      expect(job.env.COMMIT).toBe(githubExpression("needs.changes.outputs.commit"));
      expect(JSON.stringify(job.steps)).not.toContain("GITHUB_SHA");
    }
  });
  it("上传完就在这台 Mac 上等苹果处理，不另排一台机器；没等到也不算失败，交给 Linux 作业接着等", () => {
    const { steps, outputs } = workflow.jobs.upload;
    const confirm = steps.at(-1);
    expect(steps.findIndex((step) => step.run?.endsWith("testflight.sh upload"))).toBeLessThan(
      steps.indexOf(confirm),
    );
    expect(confirm["continue-on-error"]).toBe(true);
    const minutes = Number(/--wait-minutes (\d+)/u.exec(confirm.run)[1]);
    expect(minutes).toBeLessThan(confirm["timeout-minutes"]);
    expect(confirm["timeout-minutes"]).toBeLessThanOrEqual(10);
    expect(outputs.installable).toBe(githubExpression(`steps.${confirm.id}.outcome == 'success'`));
    expect(workflow.jobs.installable.if).toContain("needs.upload.outputs.installable != 'true'");
  });
  it("Mac 上没等到时在 Linux 机器上读回苹果那边的处理状态，装不了或一直处理不完就判失败", () => {
    const job = workflow.jobs.installable;
    expect(job.needs).toEqual(["changes", "upload"]);
    expect(job["runs-on"]).toMatch(/^ubuntu-/u);
    expect(job.if).toContain("needs.upload.result == 'success'");
    expect(job.steps.at(-1).run).toBe(
      'node clients/apple/scripts/asc-build-state.mjs --version "$HIMAWARI_BUILD_NUMBER" --wait-minutes 90 --whats-new-file "$RUNNER_TEMP/whats-new.txt"',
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
    expect(workflow.jobs.changes.if).toContain(
      "(inputs.mode == 'nightly' || github.event.schedule == '0 18 * * *')",
    );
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
      "只剩晚几小时的 GitHub 定时，生产机没法准点触发",
      (changed) => {
        changed.on.workflow_dispatch.inputs.mode.options = ["build", "check"];
      },
      "NIGHTLY_ON_TIME the production timer",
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
    ["apple.yml", "apple-screens.yml", "mac-release.yml", "send-bench.yml", "testflight.yml"].map(
      (name) => [name, read(name)],
    ),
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
    [
      "分支上每次运行各成一组",
      "apple-screens.yml",
      (workflow) => {
        workflow.concurrency.group += githubExpression("github.run_id");
      },
    ],
  ])("拒绝%s", (_label, name, change) => {
    const workflow = parse(all[name]);
    change(workflow);
    expect(() => validateManualMacRunsSupersede({ [name]: stringify(workflow) })).toThrow(
      "MANUAL_MAC_RUN_SUPERSEDE",
    );
  });
  it.each([
    ["apple-screens.yml", { group: `apple-screens-${githubExpression("github.ref")}` }],
    ["send-bench.yml", { group: `send-bench-${githubExpression("github.ref")}` }],
    [
      "apple.yml",
      { "cancel-in-progress": githubExpression("github.event_name == 'workflow_dispatch'") },
    ],
  ])(
    "[I-261224-u4be] 拒绝 %s 在 main 上让后触发的取消先触发的：main 是各个线程共用的",
    (name, change) => {
      const workflow = parse(all[name]);
      Object.assign(workflow.concurrency, change);
      expect(() => validateManualMacRunsSupersede({ [name]: stringify(workflow) })).toThrow(
        "MANUAL_MAC_RUN_CANCELS_MAIN",
      );
    },
  );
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
  it("指定了测试就改为跑这些测试，通过了也取回它们拍的截图，不再截示例场景", () => {
    const steps = workflow.jobs.screens.steps;
    const running = (part) => steps.findIndex((step) => step.run?.includes(part));
    expect(steps[running("scripts/ui-review.sh")].if).toContain("inputs.tests == ''");
    const suite = running("scripts/ci/iphone-suite.mjs");
    const shots = running("scripts/ci/suite-screenshots.mjs");
    expect(steps[suite].env.TESTS).toContain("inputs.tests");
    expect(steps[suite].if).toContain("inputs.tests != ''");
    expect(running("suite-build.sh")).toBeLessThan(running("ready-simulator.sh"));
    expect(running("suite-machine.sh")).toBeLessThan(suite);
    expect(shots).toBeGreaterThan(suite);
    expect(steps[shots].if).toContain("!cancelled()");
    expect(steps[shots].if).not.toContain("failure()");
    expect(steps.findIndex((step) => step.with?.name === "apple-screens")).toBeGreaterThan(shots);
  });
});

describe("能手动触发的检查", () => {
  const folder = path.join(repositoryRoot, ".github/workflows");
  const manual = Object.fromEntries(
    readdirSync(folder)
      .filter((name) => /\.ya?ml$/u.test(name))
      .map((name) => [name, parse(readFileSync(path.join(folder, name), "utf8"))])
      .filter(([, workflow]) => Object.hasOwn(workflow.on ?? {}, "workflow_dispatch")),
  );
  const missingBase = (workflows) =>
    Object.entries(workflows).flatMap(([name, workflow]) =>
      Object.entries(workflow.jobs).flatMap(([id, job]) =>
        (job.steps ?? []).flatMap((step) =>
          [
            ...String(step.run ?? "").matchAll(
              /scripts\/ci\/(?:run|quality|required)\.mjs [^\n]*?--base "([^"]*)"/gu,
            ),
          ]
            .filter(([, base]) => {
              if (base === "$GITHUB_SHA") return false;
              const named = /^\$([A-Z_]+)$/u.exec(base)?.[1];
              const value = { ...workflow.env, ...job.env, ...step.env }[named] ?? "";
              return !(
                value.includes("inputs.base_sha") && workflow.on.workflow_dispatch?.inputs?.base_sha
              );
            })
            .map(() => `${name} ${id}`),
        ),
      ),
    );
  it("都说得出和哪个提交比，不会一触发就停在 CI_COMMIT_ID_REQUIRED（事故 I-261222-nwqv）", () => {
    expect(Object.keys(manual)).toEqual(
      expect.arrayContaining(["ci.yml", "quality.yml", "release-acceptance.yml"]),
    );
    expect(missingBase(manual)).toEqual([]);
  });
  it("把起点改回空的就拦下", () => {
    const broken = structuredClone(manual["release-acceptance.yml"]);
    const build = broken.jobs.run.steps.find((step) => step.run?.includes("scripts/ci/run.mjs"));
    build.run = build.run.replace('--base "$GITHUB_SHA"', '--base ""');
    expect(missingBase({ "release-acceptance.yml": broken })).toEqual([
      "release-acceptance.yml run",
    ]);
  });
});
