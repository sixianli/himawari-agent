import { JSDOM, VirtualConsole } from "jsdom";
import { describe, expect, it } from "vitest";
import { readerPage } from "../../apps/agent-service/src/data-pack/pack-reader-page.ts";

const AT = "2026-12-22T01:02:03.000Z";
const message = (text, files = []) => ({
  role: "owner",
  at: AT,
  text,
  files,
});
const data = {
  exportedAt: AT,
  chats: [
    {
      title: "周末",
      at: AT,
      messages: [
        message("去看海", [
          { name: "海边.png", path: "照片和文件/2026-12/海边.png" },
          { name: "丢了.mov", path: null },
        ]),
        message("</script><script>window.injected = true</script><img src=x onerror=alert(1)>"),
        message("[看这里](javascript:alert(1)) 和 [官网](https://example.com/a)"),
      ],
    },
    {
      title: "很长",
      at: AT,
      messages: Array.from({ length: 450 }, (_, index) => message(`第 ${index} 句`)),
    },
  ],
  files: [
    { name: "海边.png", path: "照片和文件/2026-12/海边.png", bytes: 68, image: true, at: AT },
    { name: "清单.txt", path: "照片和文件/2026-12/清单.txt", bytes: 2048, image: false, at: AT },
  ],
  actions: [{ title: "建了日程", text: "看海", at: AT, note: "做完了" }],
  projects: [{ title: "做网站", text: "- 写首页（交了）", at: AT, note: "" }],
  owed: [{ title: "打电话订位", text: "差：打电话", at: AT, note: "欠着" }],
  skills: [
    {
      title: "写周报",
      text: "先列三件事",
      at: AT,
      note: "",
      files: [{ name: "SKILL.md", path: "技能/weekly/SKILL.md" }],
    },
  ],
  phoneCalls: [{ title: "鮨みなと", text: "店家：承りました。", at: AT, note: "话费 11 日元" }],
  mails: [
    {
      title: "订单确认",
      text: "你的订单到了",
      at: AT,
      note: "收到 · 从 小店",
      files: [
        { name: "收据.pdf", path: "Himawari 的邮箱/附件/2026-12/收据.pdf" },
        { name: "丢了.txt", path: null },
      ],
    },
  ],
  memories: [{ title: "", text: "喜欢海边", at: AT, note: "" }],
  rules: [{ title: "", text: "晚上不打扰", at: null, note: "" }],
  left: [
    { title: "没能放进来的", explanation: "", items: [{ name: "丢了.mov", reason: "存丢了" }] },
  ],
};

function open(pack = data) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => errors.push(error));
  const page = new JSDOM(readerPage(pack), {
    runScripts: "dangerously",
    url: "file:///pack/index.html",
    virtualConsole,
    beforeParse: (window) => {
      window.scrollTo = () => undefined;
    },
  });
  const { document } = page.window;
  const main = () => document.querySelector("main");
  return {
    page,
    errors,
    document,
    main,
    tab: (name) => {
      const found = [...document.querySelectorAll("nav button")].find((button) =>
        button.textContent?.startsWith(name),
      );
      if (!found) throw new Error(name);
      found.click();
    },
    search: async (text) => {
      const input = document.getElementById("search");
      input.value = text;
      input.dispatchEvent(new page.window.Event("input"));
      await new Promise((resolve) => setTimeout(resolve, 250));
    },
  };
}

describe("打开看.html", () => {
  it("每一类都看得到，长聊天分段显示，照片和文件点得开", () => {
    const { document, main, tab, errors } = open();
    expect(main().querySelectorAll(".message")).toHaveLength(198);
    document.querySelector(".more").click();
    expect(main().querySelectorAll(".message").length).toBeGreaterThan(390);
    const links = [...main().querySelectorAll(".attached a")];
    expect(links.map((node) => decodeURIComponent(node.getAttribute("href") ?? ""))).toEqual([
      "照片和文件/2026-12/海边.png",
    ]);
    expect(main().textContent).toContain("丢了.mov（没放进来）");
    for (const [name, text] of [
      ["照片和文件", "清单.txt"],
      ["做过的事", "建了日程"],
      ["项目", "写首页"],
      ["欠着的事", "差：打电话"],
      ["技能", "先列三件事"],
      ["打过的电话", "承りました"],
      ["Himawari 的邮箱", "丢了.txt（没放进来）"],
      ["记忆", "喜欢海边"],
      ["规则", "晚上不打扰"],
      ["没放进去的", "存丢了"],
    ]) {
      tab(name);
      expect(main().textContent, name).toContain(text);
    }
    expect(errors).toEqual([]);
  });

  it("信里的附件点得开、按名字搜得到；没有信、项目、欠着的事和技能时不多出空的一栏", async () => {
    const { main, search, tab } = open();
    tab("Himawari 的邮箱");
    expect(decodeURIComponent(main().querySelector("a").getAttribute("href"))).toBe(
      "Himawari 的邮箱/附件/2026-12/收据.pdf",
    );
    await search("收据");
    expect(main().querySelectorAll(".card")).toHaveLength(1);
    await search("没有的字");
    expect(main().textContent).toBe("没有搜到");
    const { document } = open({
      ...data,
      projects: [],
      owed: [],
      skills: [],
      phoneCalls: [],
      mails: [],
    });
    const names = [...document.querySelectorAll("nav button")].map((button) => button.textContent);
    expect(names).toEqual(["聊天", "照片和文件", "做过的事", "记忆", "规则", "没放进去的"]);
  });

  it("搜得到就标出来，搜不到就说没有", async () => {
    const { main, search, tab } = open();
    await search("看海");
    expect(main().querySelectorAll(".message")).toHaveLength(1);
    expect(main().querySelector("mark")?.textContent).toBe("看海");
    tab("做过的事");
    expect(main().querySelector("mark")?.textContent).toBe("看海");
    tab("记忆");
    expect(main().textContent).toBe("没有搜到");
  });

  it("聊天里写的网页代码只当文字显示，不会跑起来，也打不开危险的链接", () => {
    const { page, main } = open();
    expect(page.window.injected).toBeUndefined();
    expect(main().querySelectorAll("script, .text img")).toHaveLength(0);
    expect(main().textContent).toContain("<img src=x onerror=alert(1)>");
    expect([...main().querySelectorAll(".text a")].map((node) => node.href)).toEqual([
      "https://example.com/a",
    ]);
  });
});
