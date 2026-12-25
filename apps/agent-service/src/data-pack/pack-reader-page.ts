import type { PackReportSection } from "./pack-report.js";

export interface PackReaderFile {
  readonly name: string;
  readonly path: string;
  readonly bytes: number;
  readonly image: boolean;
  readonly at: string;
}

export interface PackReaderMessage {
  readonly role: string;
  readonly at: string;
  readonly text: string;
  readonly files: readonly { readonly name: string; readonly path: string | null }[];
}

export interface PackReaderChat {
  readonly title: string;
  readonly at: string;
  readonly messages: readonly PackReaderMessage[];
}

export interface PackReaderEntry {
  readonly title: string;
  readonly text: string;
  readonly at: string | null;
  readonly note: string;
}

export interface PackReaderFiledEntry extends PackReaderEntry {
  readonly files: readonly { readonly name: string; readonly path: string | null }[];
}

export interface PackReaderData {
  readonly exportedAt: string;
  readonly chats: readonly PackReaderChat[];
  readonly files: readonly PackReaderFile[];
  readonly actions: readonly PackReaderEntry[];
  readonly projects: readonly PackReaderEntry[];
  readonly owed: readonly PackReaderEntry[];
  readonly skills: readonly PackReaderFiledEntry[];
  readonly phoneCalls: readonly PackReaderEntry[];
  readonly mails: readonly PackReaderFiledEntry[];
  readonly memories: readonly PackReaderEntry[];
  readonly rules: readonly PackReaderEntry[];
  readonly left: readonly PackReportSection[];
}

const embedded = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</gu, "\\u003c")
    .replace(/\u2028/gu, "\\u2028")
    .replace(/\u2029/gu, "\\u2029");

const STYLE = String.raw`
:root{color-scheme:light dark;--page:#faf9f5;--card:#fff;--ink:#1f1e1c;--soft:#6e6c66;--line:#e6e3da;--mine:#efece3;--hit:#f4d58a}
@media (prefers-color-scheme:dark){:root{--page:#1f1e1c;--card:#292825;--ink:#f3f1ea;--soft:#aaa69c;--line:#3a3834;--mine:#35332f;--hit:#7a5d16}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.7 -apple-system,"PingFang SC","Hiragino Sans","Noto Sans CJK SC","Microsoft YaHei",sans-serif}
header{position:sticky;top:0;z-index:1;background:var(--page);border-bottom:1px solid var(--line);padding:14px 20px 0}
header>div{max-width:860px;margin:0 auto}
h1{font:600 20px/1.4 "New York",Georgia,"Songti SC","Noto Serif CJK SC",serif;margin:0 0 10px}
h1 small{font:13px sans-serif;color:var(--soft);margin-left:8px}
input{width:100%;font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:9px 14px}
nav{display:flex;gap:4px;overflow-x:auto;padding:10px 0}
nav button{font:inherit;font-size:15px;color:var(--soft);background:none;border:0;border-radius:10px;padding:6px 12px;white-space:nowrap;cursor:pointer}
nav button[aria-selected=true]{color:var(--ink);background:var(--mine);font-weight:600}
button:focus-visible,input:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
main{max-width:900px;margin:0 auto;padding:20px}
h2{font:600 18px/1.5 "New York",Georgia,"Songti SC","Noto Serif CJK SC",serif;margin:28px 0 10px}
.message{margin:0 0 18px;overflow-wrap:anywhere}
.message .who{font-size:13px;color:var(--soft);margin-bottom:2px}
.owner .body{background:var(--mine);border-radius:16px;padding:10px 16px}
.system .body{color:var(--soft)}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px 16px;margin:0 0 10px;overflow-wrap:anywhere}
.note{font-size:13px;color:var(--soft)}
.text{white-space:pre-wrap}
.body pre{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px;white-space:pre}
.body code{font:14px/1.6 ui-monospace,Menlo,Consolas,monospace}
.pictures{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin-bottom:16px}
.pictures a{display:block;color:inherit;text-decoration:none;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pictures img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:12px;border:1px solid var(--line);background:var(--card);display:block}
.attached img{max-width:min(320px,100%);max-height:320px;border-radius:12px;display:block;margin:6px 0}
a{color:inherit}
mark{background:var(--hit);color:inherit;border-radius:3px}
.empty{color:var(--soft);padding:32px 0;text-align:center}
.more{display:block;margin:16px auto;font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:8px 18px;cursor:pointer}
`;

const SCRIPT = String.raw`
"use strict";
const pack = JSON.parse(document.getElementById("pack").textContent);
const PAGE = 200;
const ROLES = { owner: "你", agent: "Himawari", system: "系统通知" };
const search = document.getElementById("search");
const main = document.querySelector("main");
const nav = document.querySelector("nav");
const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const address = (path) => path.split("/").map(encodeURIComponent).join("/");
const clock = (at) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? at : date.toLocaleString("zh-CN", { hour12: false });
};
const size = (bytes) =>
  bytes < 1024 ? bytes + " 字节" : bytes < 1048576 ? (bytes / 1024).toFixed(1) + " KB" : (bytes / 1048576).toFixed(1) + " MB";
const marked = (node, text, wanted) => {
  if (!wanted) return void node.append(text);
  const low = text.toLowerCase();
  if (low.length !== text.length) return void node.append(text);
  let from = 0;
  for (let at = low.indexOf(wanted); at >= 0; at = low.indexOf(wanted, from)) {
    node.append(text.slice(from, at), element("mark", "", text.slice(at, at + wanted.length)));
    from = at + wanted.length;
  }
  node.append(text.slice(from));
};
const link = (label, target, wanted) => {
  const node = element("a");
  node.href = target;
  node.target = "_blank";
  node.rel = "noreferrer noopener";
  marked(node, label, wanted);
  return node;
};
const inline = (node, text, wanted) => {
  const parts = /(\u0060[^\u0060\n]+\u0060)|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)/g;
  let from = 0;
  for (const part of text.matchAll(parts)) {
    marked(node, text.slice(from, part.index), wanted);
    if (part[1]) marked(node.appendChild(element("code")), part[1].slice(1, -1), wanted);
    else if (part[2]) marked(node.appendChild(element("strong")), part[2], wanted);
    else node.append(link(part[3], part[4], wanted));
    from = part.index + part[0].length;
  }
  marked(node, text.slice(from), wanted);
};
const rich = (text, wanted) => {
  const body = element("div", "body");
  const blocks = text.split(/^\u0060{3,}[^\n]*$/m);
  blocks.forEach((block, index) => {
    if (block.trim() === "") return;
    if (index % 2 === 1) {
      marked(body.appendChild(element("pre")).appendChild(element("code")), block.replace(/^\n|\n$/g, ""), wanted);
      return;
    }
    inline(body.appendChild(element("div", "text")), block.replace(/^\n+|\n+$/g, ""), wanted);
  });
  return body;
};
const picture = (file) => {
  const image = element("img");
  image.loading = "lazy";
  image.alt = file.name;
  image.src = address(file.path);
  return image;
};
const pictures = new Set(pack.files.filter((file) => file.image).map((file) => file.path));
const has = (wanted, ...texts) => !wanted || texts.some((text) => text.toLowerCase().includes(wanted));
const attach = (node, files, wanted) => {
  for (const file of files) {
    const row = node.appendChild(element("div", "attached"));
    if (file.path === null) row.append(element("span", "note", file.name + "（没放进来）"));
    else {
      const target = link(file.name, address(file.path), wanted);
      if (pictures.has(file.path)) target.prepend(picture(file));
      row.append(target);
    }
  }
};
const messageNode = (message, wanted) => {
  const node = element("article", "message " + message.role);
  node.append(element("div", "who", (ROLES[message.role] || message.role) + " · " + clock(message.at)));
  if (message.text) node.append(rich(message.text, wanted));
  attach(node, message.files, wanted);
  return node;
};
const cardNode = (entry, wanted) => {
  const node = element("article", "card");
  if (entry.title) marked(node.appendChild(element("strong")), entry.title, wanted);
  if (entry.text) node.append(rich(entry.text, wanted));
  attach(node, entry.files || [], wanted);
  const note = [entry.at ? clock(entry.at) : "", entry.note].filter(Boolean).join(" · ");
  if (note) node.append(element("div", "note", note));
  return node;
};
const cards = (entries) => (wanted) =>
  entries.filter((entry) => has(wanted, entry.title, entry.text, entry.note, ...(entry.files || []).map((file) => file.name))).map((entry) => () => cardNode(entry, wanted));
const TABS = [
  { name: "聊天", count: pack.chats.reduce((total, chat) => total + chat.messages.length, 0), rows: (wanted) =>
    pack.chats.flatMap((chat) => {
      const found = chat.messages.filter((message) => has(wanted, message.text, ...message.files.map((file) => file.name)));
      if (found.length === 0) return [];
      const heading = pack.chats.length > 1 ? [() => element("h2", "", chat.title || clock(chat.at))] : [];
      return [...heading, ...found.map((message) => () => messageNode(message, wanted))];
    }) },
  { name: "照片和文件", count: pack.files.length, rows: (wanted) => {
    const found = pack.files.filter((file) => has(wanted, file.name));
    const grid = element("div", "pictures");
    const shown = found.filter((file) => file.image);
    const others = found.filter((file) => !file.image);
    return [
      ...shown.map((file, index) => () => {
        const cell = link(file.name, address(file.path), wanted);
        cell.prepend(picture(file));
        grid.append(cell);
        return index === 0 ? grid : null;
      }),
      ...others.map((file) => () => {
        const node = element("article", "card");
        node.append(link(file.name, address(file.path), wanted), element("div", "note", size(file.bytes) + " · " + clock(file.at)));
        return node;
      }),
    ];
  } },
  { name: "做过的事", count: pack.actions.length, rows: cards(pack.actions) },
  ...(pack.projects.length ? [{ name: "项目", count: pack.projects.length, rows: cards(pack.projects) }] : []),
  ...(pack.owed.length ? [{ name: "欠着的事", count: pack.owed.length, rows: cards(pack.owed) }] : []),
  ...(pack.skills.length ? [{ name: "技能", count: pack.skills.length, rows: cards(pack.skills) }] : []),
  ...(pack.phoneCalls.length ? [{ name: "打过的电话", count: pack.phoneCalls.length, rows: cards(pack.phoneCalls) }] : []),
  ...(pack.mails.length ? [{ name: "Himawari 的邮箱", count: pack.mails.length, rows: cards(pack.mails) }] : []),
  { name: "记忆", count: pack.memories.length, rows: cards(pack.memories) },
  { name: "规则", count: pack.rules.length, rows: cards(pack.rules) },
  { name: "没放进去的", count: pack.left.reduce((total, section) => total + section.items.length, 0), rows: (wanted) =>
    pack.left.flatMap((section) => {
      const found = section.items.filter((item) => has(wanted, item.name, item.reason));
      if (found.length === 0) return [];
      return [
        () => element("h2", "", section.title),
        ...(section.explanation ? [() => element("p", "note", section.explanation)] : []),
        ...found.map((item) => () => cardNode({ title: item.name, text: item.reason }, wanted)),
      ];
    }) },
];
let current = 0;
const show = () => {
  const wanted = search.value.trim().toLowerCase();
  main.replaceChildren();
  const found = TABS.map((tab) => tab.rows(wanted));
  nav.replaceChildren(
    ...TABS.map((tab, index) => {
      const button = element("button", "", tab.name + (wanted && found[index].length ? " ·" : ""));
      button.type = "button";
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(index === current));
      button.addEventListener("click", () => {
        current = index;
        show();
        scrollTo(0, 0);
      });
      return button;
    }),
  );
  const rows = found[current];
  if (rows.length === 0) {
    main.append(element("p", "empty", wanted ? "没有搜到" : "这里是空的"));
    return;
  }
  let next = 0;
  const more = element("button", "more", "再显示一些");
  more.type = "button";
  const grow = () => {
    more.remove();
    for (const row of rows.slice(next, next + PAGE)) {
      const node = row();
      if (node) main.append(node);
    }
    next += PAGE;
    if (next < rows.length) main.append(more);
  };
  more.addEventListener("click", grow);
  grow();
};
let waiting = 0;
search.addEventListener("input", () => {
  clearTimeout(waiting);
  waiting = setTimeout(show, 150);
});
document.querySelector("h1 small").textContent = clock(pack.exportedAt);
show();
`;

export function readerPage(data: PackReaderData): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>我在 Himawari 的数据</title>
<style>${STYLE}</style>
</head>
<body>
<header><div>
<h1>我在 Himawari 的数据<small></small></h1>
<input id="search" type="search" placeholder="搜索" aria-label="搜索">
<nav role="tablist"></nav>
</div></header>
<main></main>
<script type="application/json" id="pack">${embedded(data)}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
