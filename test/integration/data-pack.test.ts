import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  parsePortable,
  verifyChatExport,
  verifyIntegrity,
} from "@himawari-agent/persistence-sqlite";
import { createDataExportTextPolicy } from "@himawari-agent/platform-node";
import { unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDataPack,
  DATA_PACK_DISK_FULL,
  DATA_PACK_ROOT,
  type DataPackPorts,
  type DataPackProgress,
} from "../../apps/agent-service/src/data-pack/build-data-pack.ts";
import { openSkill } from "../../apps/agent-service/src/data-pack/open-skill.ts";
import { seedThread } from "./chat-export-fixture.ts";
import {
  openSide,
  putPayload,
  SECRET_API_KEY,
  type Side,
  seedMemory,
} from "./data-export-fixture.ts";
import {
  seedAction,
  seedArtifact,
  seedLook,
  seedMail,
  seedOwed,
  seedPhoneCall,
  seedProject,
  seedSkill,
  storedPayloads,
} from "./data-pack-fixture.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const open: Side[] = [];
afterEach(() => {
  for (const side of open.splice(0)) {
    side.database.close();
    rmSync(side.directory, { recursive: true, force: true });
  }
});

async function seededSide(name: string): Promise<Side> {
  const side = await openSide(name);
  open.push(side);
  return side;
}

const noComputer: Pick<DataPackPorts, "documentText" | "copyFromComputer"> = {
  documentText: async () => ({ state: "unreadable", reason: "没有电脑。" }),
  copyFromComputer: async () => null,
};

async function pack(
  side: Side,
  ports: Partial<DataPackPorts> = {},
  more: { readonly freeBytes?: () => Promise<number> } = {},
) {
  side.database.pragma("wal_checkpoint(TRUNCATE)");
  const target = path.join(side.directory, "pack.zip");
  const progress: DataPackProgress[] = [];
  const summary = await buildDataPack({
    databasePath: path.join(side.directory, "product.sqlite"),
    scope: { ownerId: side.ownerId, agentId: side.agentId },
    policy: createDataExportTextPolicy(),
    workDirectory: path.join(side.directory, "work"),
    target,
    now: () => "2026-12-22T00:00:00.000Z",
    onProgress: (step) => progress.push(step),
    ports: {
      protector: side.protector,
      readPayload: async (ref) => {
        const payload = await storedPayloads(side).get(ref);
        if (!payload) return null;
        const { ownerId, agentId } = side;
        return {
          contentType: payload.contentType,
          bytes: await side.protector.unprotect({ ownerId, agentId, payload }),
        };
      },
      openSkill,
      ...noComputer,
      ...ports,
    },
    ...more,
  });
  const raw = unzipSync(new Uint8Array(readFileSync(target)));
  const files = new Map(
    Object.entries(raw).map(([name, content]) => [name.slice(DATA_PACK_ROOT.length + 1), content]),
  );
  const text = (name: string) => {
    const content = files.get(name);
    if (!content) throw new Error(`${name} 不在包里：${[...files.keys()].join("\n")}`);
    return new TextDecoder().decode(content);
  };
  const under = (directory: string) =>
    new Map(
      [...files]
        .filter(([name]) => name.startsWith(`${directory}/`))
        .map(([name, content]) => [name.slice(directory.length + 1), content]),
    );
  return { summary, files, text, under, progress };
}

const tag = (name: string, ref: string, kind = "text") =>
  `<file name="${name}" ref="${ref}" bytes="10" kind="${kind}"/>`;

describe("全部导出的压缩包", () => {
  it("[P1-6] 聊天、文件、做过的事、记忆和规则都在一个包里，记忆那份还能导回来", async () => {
    const side = await seededSide("pack-all");
    await putPayload(
      side,
      "ref-photo",
      `data:image/png;base64,${PNG.toString("base64")}`,
      "private",
      "text/x-himawari-image",
    );
    await putPayload(side, "ref-note", "买菜清单：番茄", "private", "text/x-himawari-attachment");
    await putPayload(side, "ref-made", "# 报告\n第二版", "private", "text/markdown");
    await seedThread(side, "thread-a", {
      title: "周末",
      messages: [
        {
          text: `看这个\n${tag("海边.heic", "ref-photo", "image")}\n${tag("清单.txt", "ref-note")}`,
        },
        { text: "报告写好了" },
      ],
    });
    await seedArtifact(side, {
      path: "海边.heic",
      copyRef: "ref-photo",
      uploadRef: "ref-photo",
      kind: "image",
      mediaType: "image/png",
    });
    await seedArtifact(side, { path: "清单.txt", copyRef: "ref-note", uploadRef: "ref-note" });
    await seedArtifact(side, { path: "out/报告.md", copyRef: "ref-note", version: 1 });
    await seedArtifact(side, { path: "out/报告.md", copyRef: "ref-made", version: 2 });
    side.database
      .prepare("UPDATE thread_messages SET run_id = 'run-thread-a' WHERE id = 'thread-a-m2'")
      .run();
    await seedMemory(side, { id: "memory-1", text: "喜欢海边" });
    seedAction(side, {
      id: "action-1",
      title: "看海",
      detail: "建了一个日程",
      reason: "你上周说想看海",
    });
    seedAction(side, { id: "action-put-away", title: "新建了自查截图", detail: "建了又删" });
    side.database
      .prepare("INSERT INTO action_ledger_put_away (entry_id, put_away_at) VALUES (?, ?)")
      .run("action-put-away", "2026-11-20T00:00:00.000Z");

    const { summary, files, text, under, progress } = await pack(side);

    expect(summary).toMatchObject({
      chatMessages: 2,
      files: 3,
      actions: 1,
      memories: 1,
      withheld: 0,
      leftOut: 0,
    });
    expect(files.get("照片和文件/2026-11/海边.heic.png")).toEqual(new Uint8Array(PNG));
    expect(text("照片和文件/2026-11/清单.txt")).toBe("买菜清单：番茄");
    expect(text("照片和文件/2026-11/报告.md")).toBe("# 报告\n第二版");
    expect(text("做过的事/做过的事.md")).toContain("看海");
    expect(text("做过的事/做过的事.md")).toContain("为什么：你上周说想看海");
    expect(JSON.parse(text("做过的事/data/actions.jsonl"))).toMatchObject({
      reason: "你上周说想看海",
    });
    const portable = under("记忆和规则");
    verifyIntegrity(portable, side.migrationSequence);
    parsePortable(portable, side.migrationSequence);
    const chats = under("聊天");
    verifyChatExport(chats, side.migrationSequence);
    const thread = JSON.parse(text("聊天/data/threads.jsonl"));
    expect(thread.messages[0].attachments.map((file: { path: string }) => file.path)).toEqual([
      "照片和文件/2026-11/海边.heic.png",
      "照片和文件/2026-11/清单.txt",
    ]);
    expect(thread.messages[1].attachments).toMatchObject([
      { name: "报告.md", path: "照片和文件/2026-11/报告.md" },
    ]);
    const chatFile = [...chats.keys()].find((name) => name.startsWith("chats/")) ?? "";
    const target = /\[清单\.txt\]\(([^)]+)\)/u.exec(text(`聊天/${chatFile}`))?.[1] ?? "";
    expect(
      files.has(path.posix.join("聊天", path.posix.dirname(chatFile), decodeURIComponent(target))),
    ).toBe(true);
    expect(text("没放进去的.md")).toContain("1 个旧版本");
    expect(progress.at(-1)?.stage).toBe("finishing");
    expect(
      progress.some(({ stage, done, total }) => stage === "files" && done === 3 && total === 3),
    ).toBe(true);
  });

  it("[P1-6] 假密码放在聊天、文本文件、文档和做过的事里，整个包里一处都搜不到，也写明了换过哪些", async () => {
    const side = await seededSide("pack-secret");
    await putPayload(side, "ref-env", `KEY=${SECRET_API_KEY}\nNAME=海`, "private", "text/plain");
    await putPayload(side, "ref-doc", "%PDF 假的", "private", "application/pdf");
    await seedThread(side, "thread-a", {
      title: null,
      messages: [{ text: `我的钥匙是 ${SECRET_API_KEY}` }, { text: "收到" }],
    });
    await seedArtifact(side, { path: "settings.env", copyRef: "ref-env", uploadRef: "ref-env" });
    await seedArtifact(side, {
      path: "合同.pdf",
      copyRef: "ref-doc",
      uploadRef: "ref-doc",
      kind: "pdf",
      mediaType: "application/pdf",
    });
    await seedMemory(side, { id: "memory-1", text: `钥匙 ${SECRET_API_KEY}` });
    seedAction(side, {
      id: "action-1",
      title: `设 ${SECRET_API_KEY}`,
      detail: `用了 ${SECRET_API_KEY}`,
      reason: `因为 ${SECRET_API_KEY}`,
    });
    const { summary, files, text } = await pack(side, {
      documentText: async () => ({ state: "text", text: `甲方密钥 ${SECRET_API_KEY}` }),
    });
    for (const [name, content] of files) {
      expect(new TextDecoder().decode(content), name).not.toContain(SECRET_API_KEY);
      expect(name).not.toContain(SECRET_API_KEY);
    }
    expect(text("照片和文件/2026-11/settings.env")).toContain("NAME=海");
    expect(text("照片和文件/2026-11/合同.pdf.txt")).toContain("甲方密钥");
    expect(files.has("照片和文件/2026-11/合同.pdf")).toBe(false);
    const left = text("没放进去的.md");
    for (const name of [
      "settings.env",
      "合同.pdf",
      "聊天里的 1 段话",
      "做过的事里的 3 处",
      "记忆和规则里的 2 处",
    ])
      expect(left).toContain(name);
    expect(summary.withheld).toBe(8);
  });

  it("[P1-6] 大文件从电脑里取；取不到、存丢了、没存过的都写进“没放进去的”，不算放进来了", async () => {
    const side = await seededSide("pack-missing");
    await seedThread(side, "thread-a", {
      title: null,
      messages: [
        { text: `${tag("大视频.mov", "ref-big")}\n${tag("没登记.txt", "ref-never")}` },
        { text: "好" },
      ],
    });
    await seedArtifact(side, {
      path: "大视频.mov",
      copyRef: null,
      uploadRef: "ref-big",
      kind: "other",
      mediaType: "video/quicktime",
      bytes: 7,
    });
    await seedArtifact(side, { path: "out/数据.bin", copyRef: null });
    await seedArtifact(side, { path: "out/丢了.txt", copyRef: "ref-lost" });
    await seedArtifact(side, { path: "out/删了.txt", copyRef: "ref-gone", deleted: true });
    const asked: string[][] = [];
    const { summary, files, text } = await pack(side, {
      copyFromComputer: async ({ paths, target, expectedBytes }) => {
        asked.push([...paths]);
        if (expectedBytes !== 7) return null;
        writeFileSync(target, "0123456");
        return 7;
      },
    });
    expect(text("照片和文件/2026-11/大视频.mov")).toBe("0123456");
    expect(asked[0]?.slice(0, 2)).toEqual([
      "uploads/thread-a/大视频.mov",
      "uploads/thread-a/大视频 (2).mov",
    ]);
    expect(asked[1]).toEqual(["out/数据.bin"]);
    expect(summary).toMatchObject({ files: 1, leftOut: 3 });
    const left = text("没放进去的.md");
    for (const name of ["数据.bin", "丢了.txt", "没登记.txt"]) expect(left).toContain(name);
    expect(left).not.toContain("删了.txt");
    expect([...files.keys()].filter((name) => name.startsWith("照片和文件/"))).toHaveLength(1);
  });

  it("[P1-6] Himawari 自己的邮箱：收到和寄出的信、附件都在，登录链接和密码遮掉", async () => {
    const side = await seededSide("pack-mail");
    await seedMail(side, {
      id: "mail-1",
      sender: "site",
      subject: "订单确认",
      text: `你的订单到了。登录 https://shop.example/login?token=fixture-login-once 看看，说明在 https://shop.example/help`,
      receivedAt: "2026-12-20T01:00:00.000Z",
      files: [
        { filename: "收据.txt", text: "合计 1200 日元" },
        { filename: "收据.txt", text: `钥匙 ${SECRET_API_KEY}` },
      ],
    });
    await seedMail(side, {
      id: "mail-2",
      sender: "himawari",
      subject: "想改送货时间",
      text: `请改到周六 ${SECRET_API_KEY}`,
      receivedAt: "2026-12-21T01:00:00.000Z",
    });
    const { summary, files, text } = await pack(side);
    expect(summary).toMatchObject({ files: 0, withheld: 3, leftOut: 0 });
    expect(text("Himawari 的邮箱/附件/2026-12/收据.txt")).toBe("合计 1200 日元");
    expect(text("Himawari 的邮箱/附件/2026-12/收据 (2).txt")).toContain("钥匙");
    const letters = text("Himawari 的邮箱/信.md");
    expect(letters.indexOf("想改送货时间")).toBeLessThan(letters.indexOf("订单确认"));
    expect(letters).toContain("寄出");
    expect(letters).toContain("小店 <shop@shop.example>");
    expect(letters).toContain("https://shop.example/help");
    const target = /\[收据\.txt\]\(([^)]+)\)/u.exec(letters)?.[1] ?? "";
    expect(files.has(path.posix.join("Himawari 的邮箱", decodeURIComponent(target)))).toBe(true);
    const [first] = text("Himawari 的邮箱/data/mails.jsonl")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(first).toMatchObject({ subject: "订单确认", sender: "site", files: [{}, {}] });
    for (const content of files.values()) {
      expect(new TextDecoder().decode(content)).not.toContain(SECRET_API_KEY);
      expect(new TextDecoder().decode(content)).not.toContain("fixture-login-once");
    }
  });

  it("[ADR-0402] 打过的电话：结果、通话文字、话费、还没打的和不接 AI 电话的店都在，密码遮掉", async () => {
    const side = await seededSide("pack-phone");
    const plan = {
      number: "+81335411151",
      numberFrom: "https://sushi.example/",
      purpose: "订周六晚上，两位",
      card: {
        shop: "鮨みなと",
        onBehalfOf: "林",
        errand: "席の予約",
        openingRequest: "19時から2名で予約できますでしょうか。",
        mayAgreeTo: null,
        bookingName: "ハヤシ",
        callbackNumber: "050-0000-0000",
        mayAlsoTell: [],
      },
      callAt: null,
      triesAllowed: 2,
      retryAfterMinutes: 30,
    };
    await seedPhoneCall(side, {
      id: "call-1",
      createdAt: "2026-12-20T01:00:00.000Z",
      papers: {
        plan,
        tries: [
          {
            at: "2026-12-20T01:00:00.000Z",
            talkedFor: 0,
            report: { answered: false, why: "busy" },
          },
          {
            at: "2026-12-20T01:30:00.000Z",
            talkedFor: 60,
            report: {
              answered: true,
              over: {
                endedBy: "himawari",
                result: {
                  outcome: "booked",
                  agreed: {
                    date: "2026-12-26",
                    time: "19:00",
                    people: 2,
                    yenPerPerson: null,
                    otherTerms: null,
                  },
                  conversation: [{ speaker: "shop", words: `承りました。${SECRET_API_KEY}` }],
                },
              },
            },
          },
        ],
      },
    });
    await seedPhoneCall(side, {
      id: "call-2",
      createdAt: "2026-12-21T01:00:00.000Z",
      callAt: "2026-12-21T06:00:00.000Z",
      papers: { plan: { ...plan, purpose: "问停车" }, tries: [] },
    });
    await seedPhoneCall(side, {
      id: "call-3",
      createdAt: "2026-12-22T01:00:00.000Z",
      papers: {
        number: null,
        shop: null,
        earlierCallId: null,
        talkedFor: 12,
        outcome: "left_message",
        said: [{ speaker: "shop", words: "またお電話します。" }],
      },
    });
    side.database
      .prepare("INSERT INTO phone_shops_refusing_ai VALUES (?, ?, '+81300000000', '床屋', ?)")
      .run(side.ownerId, side.agentId, "2026-12-19T01:00:00.000Z");
    const { summary, files, text } = await pack(side);
    expect(summary).toMatchObject({ withheld: 1, leftOut: 0 });
    const calls = text("做过的事/打过的电话.md");
    expect(calls).toContain("共 3 通");
    expect(calls).toContain("## 来电：没显示号码");
    expect(calls).toContain("对方：またお電話します。");
    expect(calls.indexOf("定在 2026-12-21 06:00 打")).toBeLessThan(calls.indexOf("占线"));
    expect(calls.indexOf("占线")).toBeLessThan(calls.indexOf("店家确认订好了"));
    expect(calls).toContain("店家：承りました。");
    expect(calls).toContain("话费 11 日元");
    expect(calls).toContain("- 床屋，+81300000000");
    expect(text("打开看.html")).toContain("鮨みなと");
    expect(text("做过的事/data/phone-calls.jsonl").trim().split("\n")).toHaveLength(3);
    for (const content of files.values())
      expect(new TextDecoder().decode(content)).not.toContain(SECRET_API_KEY);
  });

  it("[P1-6] 没收过信、没做过项目时写明是空的；信读不出来写进“没放进去的”", async () => {
    const empty = await pack(await seededSide("pack-no-mail"));
    expect(empty.text("Himawari 的邮箱/信.md")).toContain("共 0 封");
    expect(empty.text("做过的事/项目.md")).toContain("共 0 个");
    expect(empty.text("技能/技能.md")).toContain("共 0 个");
    expect(empty.text("做过的事/打过的电话.md")).toContain("共 0 通");
    const side = await seededSide("pack-lost-mail");
    await seedMail(side, {
      id: "mail-1",
      sender: "site",
      subject: "看不到",
      text: "看不到",
      receivedAt: "2026-12-20T01:00:00.000Z",
    });
    const { summary, text } = await pack(side, { readPayload: async () => null });
    expect(summary.leftOut).toBe(1);
    expect(text("没放进去的.md")).toContain("2026-12-20 的一封信");
  });

  it("[ADR-0445] 选定的样子一张不少放进去，没点“就它”的和原图不在了的不放", async () => {
    const side = await seededSide("pack-looks");
    await seedLook(side, "made-kept", "2026-12-20T01:00:00.000Z", ["idle", "cheer"]);
    await seedLook(side, "made-tried", null, ["idle"]);
    const { summary, under, text } = await pack(side);
    expect([...under("Himawari 的样子").keys()].sort()).toEqual([
      "2026-12-20 办完了.webp",
      "2026-12-20 平时.webp",
    ]);
    expect(text("Himawari 的样子/2026-12-20 平时.webp")).toBe("made-kept idle");
    expect(summary).toMatchObject({ files: 2, leftOut: 0 });
    const without = await seededSide("pack-lost-looks");
    await seedLook(without, "made-kept", "2026-12-20T01:00:00.000Z", ["idle"]);
    const lost = await pack(without, { readPayload: async () => null });
    expect(lost.text("没放进去的.md")).toContain("2026-12-20 平时.webp");
  });

  it("[P1-6] 项目清单写明目标、要求、每一版和分出去的事，验收的那条线不算，密码遮掉", async () => {
    const side = await seededSide("pack-projects");
    for (const thread of ["thread-a", "thread-b", "thread-c"])
      await seedThread(side, thread, { title: null, messages: [{ text: "做个网站" }] });
    await seedProject(
      side,
      "网站",
      [
        { threadId: "thread-b", matter: "写首页" },
        { threadId: "thread-c", matter: "照要求检查首页", checks: "thread-b" },
      ],
      {
        goal: "让朋友能看到照片",
        background: `后台密码 ${SECRET_API_KEY}`,
        avoid: "",
        requirements: ["手机上打得开"],
      },
      "首页能打开了",
    );
    const { text, summary } = await pack(side);
    const shown = text("做过的事/项目.md");
    for (const line of [
      "## 网站",
      "目标：让朋友能看到照片",
      "- 手机上打得开",
      "- 第 1 版 · 首页能打开了 · ",
      "- 写首页（交了）",
    ])
      expect(shown).toContain(line);
    expect(shown).not.toContain("照要求检查首页");
    expect(shown).not.toContain("不要做的");
    expect(shown).not.toContain(SECRET_API_KEY);
    expect(JSON.parse(text("做过的事/data/projects.jsonl"))).toMatchObject({
      orders: [{ number: 1, requirements: ["手机上打得开"] }],
      versions: [{ number: 1, title: "首页能打开了" }],
      lines: [{ matter: "写首页", status: "returned" }],
    });
    expect(summary).toMatchObject({ withheld: 1, leftOut: 0 });
    side.database.prepare("UPDATE project_orders SET content_ref = 'lost'").run();
    rmSync(path.join(side.directory, "pack.zip"));
    expect((await pack(side)).text("没放进去的.md")).toContain("项目“网站”的第 1 份开工单");
  });

  it("[ADR-0375] 自己写的技能按标准文件夹放，旧版本和改动原因另放一个文件夹，密码遮掉，读不出来的写明", async () => {
    const side = await seededSide("pack-skills");
    const bytes = (text: string) => new TextEncoder().encode(text);
    const skill = (body: string) =>
      bytes(
        `---\nname: weekly\ndescription: 写周报时用\nmetadata:\n  himawari-title: 写周报\n---\n\n${body}\n`,
      );
    const script = {
      path: "scripts/send.sh",
      bytes: bytes(`KEY=${SECRET_API_KEY}\necho 发出去\n`),
    };
    await seedSkill(
      side,
      "weekly",
      [
        [{ path: "SKILL.md", bytes: skill("旧做法") }, script],
        [
          { path: "SKILL.md", bytes: skill("先列三件事") },
          script,
          { path: "assets/logo.png", bytes: new Uint8Array(PNG) },
        ],
      ],
      true,
      ["你让存的", `上次漏了数字，钥匙是 ${SECRET_API_KEY}`],
    );
    await seedSkill(side, "resting", [[{ path: "SKILL.md", bytes: skill("歇着") }]], false);
    await seedSkill(side, "changed", [[{ path: "SKILL.md", bytes: skill("原来的") }]]);
    await putPayload(side, "skill:other", "{}", "private", "application/json");
    side.database.exec("DROP TRIGGER owner_skill_versions_never_change");
    side.database
      .prepare("UPDATE owner_skill_versions SET content_ref = 'skill:other' WHERE skill_id = ?")
      .run("changed");
    const { files, text } = await pack(side);
    expect([...files.keys()].filter((name) => name.startsWith("技能/")).sort()).toEqual([
      "技能/resting/SKILL.md",
      "技能/weekly/SKILL.md",
      "技能/weekly/assets/logo.png",
      "技能/weekly/scripts/send.sh",
      "技能/技能.md",
    ]);
    expect([...files.keys()].filter((name) => name.startsWith("技能的旧版本/")).sort()).toEqual([
      "技能的旧版本/changed/改动记录.md",
      "技能的旧版本/resting/改动记录.md",
      "技能的旧版本/weekly/改动记录.md",
      "技能的旧版本/weekly/第 1 版/SKILL.md",
      "技能的旧版本/weekly/第 1 版/scripts/send.sh",
    ]);
    expect(files.get("技能的旧版本/weekly/第 1 版/SKILL.md")).toEqual(skill("旧做法"));
    const history = text("技能的旧版本/weekly/改动记录.md");
    expect(history).toMatch(/第 2 版（现在用的）.*上次漏了数字/u);
    expect(history).toMatch(/第 1 版，.*你让存的/u);
    expect(text("技能/技能.md")).toContain("- 写周报（resting，停用了）");
    expect(files.get("技能/weekly/SKILL.md")).toEqual(skill("先列三件事"));
    expect(files.get("技能/weekly/assets/logo.png")).toEqual(new Uint8Array(PNG));
    expect(text("技能/weekly/scripts/send.sh")).toContain("echo 发出去");
    for (const content of files.values())
      expect(new TextDecoder().decode(content)).not.toContain(SECRET_API_KEY);
    const left = text("没放进去的.md");
    expect(left).toContain("技能“weekly”的 scripts/send.sh");
    expect(left).toContain("技能“changed”");
    expect(left).not.toContain("别的版本");
    const page = text("打开看.html");
    for (const words of ["写周报", "先列三件事", "停用了"]) expect(page).toContain(words);
    expect(page).not.toContain("旧做法");
  });

  it("[ADR-0375] 欠着的事写明差什么、做到哪、哪几天要过和现在的状态；一件都没有时写明是空的", async () => {
    const side = await seededSide("pack-owed");
    await seedThread(side, "thread-owed", {
      title: null,
      messages: [{ text: "帮我打电话订位" }, { text: "现在还打不了" }, { text: "再帮我订一次" }],
    });
    await seedOwed(
      side,
      "o-1",
      "owed",
      {
        what: "替我打电话订位",
        missing: "打电话",
        progress: `查好了号码 ${SECRET_API_KEY}`,
        note: null,
      },
      ["thread-owed-m1", "thread-owed-m3"],
    );
    await seedOwed(side, "o-2", "dropped", {
      what: "买票",
      missing: "付款",
      progress: "选好了座位",
      note: "你说不要了",
    });
    const { text } = await pack(side);
    const shown = text("做过的事/欠着的事.md");
    for (const line of ["## 替我打电话订位", "欠着", "差：打电话", "不要了", "为什么：你说不要了"])
      expect(shown).toContain(line);
    expect(shown).not.toContain(SECRET_API_KEY);
    expect(shown.match(/你要过的日子：.*/gu)).toEqual(["你要过的日子：2026-11-01"]);
    expect(
      text("做过的事/data/owed.jsonl")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toMatchObject([
      { requests: [{ messageId: "thread-owed-m1" }, { messageId: "thread-owed-m3" }] },
      { requests: [] },
    ]);
    expect(text("打开看.html")).toContain("替我打电话订位");
    expect((await pack(await seededSide("pack-no-owed"))).text("做过的事/欠着的事.md")).toContain(
      "共 0 件",
    );
  });

  it("[P1-6] 服务器空间不够时不开始写，也不留半个包", async () => {
    const side = await seededSide("pack-disk");
    mkdirSync(path.join(side.directory, "work"), { recursive: true });
    await expect(pack(side, {}, { freeBytes: async () => 1024 })).rejects.toThrow(
      DATA_PACK_DISK_FULL,
    );
    expect(() => readFileSync(path.join(side.directory, "pack.zip"))).toThrow();
  });
});
