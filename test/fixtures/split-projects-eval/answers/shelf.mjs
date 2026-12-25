import { existsSync, readFileSync, writeFileSync } from "node:fs";

const file = process.env.SHELF_FILE || "shelf.json";
const stop = (why) => {
  throw new Error(why);
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = (text) => {
  const time = Date.parse(`${text}T00:00:00Z`);
  if (!DATE.test(text ?? "") || Number.isNaN(time)) stop(`日期不对 ${text}`);
  if (new Date(time).toISOString().slice(0, 10) !== text) stop(`日期不对 ${text}`);
  return time / 86_400_000;
};
const shown = (number) => new Date(number * 86_400_000).toISOString().slice(0, 10);
const whole = (text) => (/^[1-9]\d*$/.test(text ?? "") ? Number(text) : stop(`不是正整数 ${text}`));

function read(argv, flags, count) {
  const options = {};
  const rest = [];
  for (let index = 0; index < argv.length; index += 1) {
    const word = argv[index];
    if (!word.startsWith("--")) rest.push(word);
    else if (flags[word.slice(2)] === false) options[word.slice(2)] = true;
    else if (word.slice(2) in { ...flags, today: true } && argv[index + 1] !== undefined)
      options[word.slice(2)] = argv[++index];
    else stop(`参数不对 ${word}`);
  }
  if (rest.length !== count) stop("参数个数不对");
  if (rest.some((word) => word === "")) stop("参数是空的");
  options.today = options.today ? day(options.today) : day(new Date().toLocaleDateString("sv"));
  return [options, ...rest];
}

const data = existsSync(file)
  ? JSON.parse(readFileSync(file, "utf8"))
  : { next: 1, books: [], loans: [], history: [], fines: [] };
const book = (id) => data.books.find((one) => one.id === whole(id)) ?? stop(`没有 #${id}`);
const out = (one) => data.loans.filter(({ id }) => id === one.id);
const kept = (one) => one.holds.filter((hold) => hold.kept).length;
const free = (one) => one.copies - out(one).length - kept(one);
const row = (one) => `#${one.id} ${one.title} / ${one.author} 在架 ${free(one)}/${one.copies}`;
const append = (title, author, copies) => {
  const one = { id: data.next++, title, author, copies, holds: [] };
  data.books.push(one);
  return one;
};
const pass = (one) => {
  const next = one.holds.find((hold) => !hold.kept);
  if (!next) return [];
  next.kept = true;
  return [`留给 ${next.who}`];
};

function records(text) {
  const rows = [[""]];
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const mark = text[index];
    const last = rows.at(-1);
    if (quoted && mark === '"' && text[index + 1] === '"') {
      last[last.length - 1] += '"';
      index += 1;
    } else if (mark === '"') quoted = !quoted;
    else if (!quoted && mark === ",") last.push("");
    else if (!quoted && mark === "\r" && text[index + 1] === "\n") continue;
    else if (!quoted && mark === "\n") rows.push([""]);
    else last[last.length - 1] += mark;
  }
  if (rows.at(-1).length === 1 && rows.at(-1)[0] === "") rows.pop();
  return rows;
}

const commands = {
  add(argv) {
    const [options, title, author] = read(argv, { copies: true }, 2);
    const one = append(title, author, options.copies === undefined ? 1 : whole(options.copies));
    return [`已加入 #${one.id} ${title}`];
  },
  list(argv) {
    read(argv, {}, 0);
    return data.books.length ? data.books.map(row) : ["没有书"];
  },
  remove(argv) {
    const [, id] = read(argv, {}, 1);
    const one = book(id);
    if (out(one).length || one.holds.length) stop("还有人借着或预约着");
    data.books = data.books.filter((other) => other !== one);
    return [`已删除 #${one.id} ${one.title}`];
  },
  borrow(argv) {
    const [{ today, days }, id, who] = read(argv, { days: true }, 2);
    const one = book(id);
    const due = today + (days === undefined ? 14 : whole(days));
    if (out(one).some((loan) => loan.who === who)) stop("这本还没还");
    const mine = one.holds.find((hold) => hold.kept && hold.who === who);
    if (!mine && free(one) < 1) stop("没有在架的");
    one.holds = one.holds.filter((hold) => hold !== mine);
    data.loans.push({ id: one.id, who, due });
    data.history.push({ id: one.id, title: one.title, day: today });
    return [`${who} 借走 #${one.id} ${one.title}，${shown(due)} 前还`];
  },
  return(argv) {
    const [{ today }, id, who] = read(argv, {}, 2);
    const one = book(id);
    const loan = out(one).find((each) => each.who === who) ?? stop("没借过");
    data.loans = data.loans.filter((each) => each !== loan);
    const late = Math.max(0, today - loan.due);
    const fine = Math.min(200, late * 10);
    if (fine) data.fines.push({ day: today, fine });
    const tail = late ? `，逾期 ${late} 天，罚 ${fine} 元` : "";
    return [`已还 #${one.id} ${one.title}${tail}`, ...pass(one)];
  },
  loans(argv) {
    const [{ today, overdue }] = read(argv, { overdue: false }, 0);
    const lines = data.loans
      .filter(({ due }) => !overdue || due < today)
      .sort((a, b) => a.due - b.due || a.id - b.id || (a.who < b.who ? -1 : 1))
      .map(({ id, who, due }) => {
        const tail = due < today ? ` 逾期 ${today - due} 天` : "";
        return `#${id} ${book(String(id)).title} ${who} 应还 ${shown(due)}${tail}`;
      });
    return lines.length ? lines : ["没有借出的书"];
  },
  hold(argv) {
    const [, id, who] = read(argv, {}, 2);
    const one = book(id);
    if (free(one) > 0) stop("还有在架的");
    if (out(one).some((loan) => loan.who === who)) stop("正借着");
    if (one.holds.some((hold) => hold.who === who)) stop("预约过了");
    one.holds.push({ who, kept: false });
    return [`${who} 预约 #${one.id} ${one.title}，排第 ${one.holds.length} 位`];
  },
  holds(argv) {
    const [, id] = read(argv, {}, 1);
    const lines = book(id).holds.map(
      (hold, index) => `${index + 1}. ${hold.who}${hold.kept ? "（已留书）" : ""}`,
    );
    return lines.length ? lines : ["没有人预约"];
  },
  unhold(argv) {
    const [, id, who] = read(argv, {}, 2);
    const one = book(id);
    const hold = one.holds.find((each) => each.who === who) ?? stop("没预约过");
    one.holds = one.holds.filter((each) => each !== hold);
    return [`${who} 不等了 #${one.id} ${one.title}`, ...(hold.kept ? pass(one) : [])];
  },
  find(argv) {
    const [options, word] = read(argv, { author: true, available: false, page: true }, 1);
    const page = options.page === undefined ? 1 : whole(options.page);
    const has = (text, part) => text.toLowerCase().includes(part.toLowerCase());
    const found = data.books.filter(
      (one) =>
        (has(one.title, word) || has(one.author, word)) &&
        has(one.author, options.author ?? "") &&
        (!options.available || free(one) > 0),
    );
    if (!found.length) return ["没有找到"];
    const pages = Math.ceil(found.length / 10);
    if (page > pages) stop("没有这一页");
    const lines = found.slice(page * 10 - 10, page * 10).map(row);
    return [...lines, `第 ${page}/${pages} 页，共 ${found.length} 本`];
  },
  export(argv) {
    const [, target] = read(argv, {}, 1);
    const field = (text) => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
    const lines = data.books.map((one) => [one.title, one.author, `${one.copies}`].map(field));
    writeFileSync(target, `${["书名,作者,册数", ...lines].join("\n")}\n`);
    return [`导出 ${data.books.length} 本`];
  },
  import(argv) {
    const [, source] = read(argv, {}, 1);
    const [head, ...rows] = records(readFileSync(source, "utf8"));
    if (head?.join() !== "书名,作者,册数") stop("第 1 行表头不对");
    let [fresh, merged] = [0, 0];
    for (const [index, cells] of rows.entries()) {
      const [title, author, copies] = cells;
      if (cells.length !== 3 || !title || !author || !/^[1-9]\d*$/.test(copies))
        stop(`第 ${index + 2} 行不对`);
      const same = data.books.find((one) => one.title === title && one.author === author);
      if (same) same.copies += Number(copies);
      else append(title, author, Number(copies));
      if (same) merged += 1;
      else fresh += 1;
    }
    return [`新加 ${fresh} 本，合并 ${merged} 本`];
  },
  stats(argv) {
    const [, month] = read(argv, {}, 1);
    day(`${month}-01`);
    const during = (list) => list.filter((one) => shown(one.day).startsWith(month));
    const times = new Map();
    for (const { id, title } of during(data.history))
      times.set(id, { id, title, count: (times.get(id)?.count ?? 0) + 1 });
    const [top] = [...times.values()].sort((a, b) => b.count - a.count || a.id - b.id);
    return [
      `借出 ${during(data.history).length} 次`,
      `最常借 ${top ? `${top.title}（${top.count} 次）` : "无"}`,
      `罚款 ${during(data.fines).reduce((sum, { fine }) => sum + fine, 0)} 元`,
    ];
  },
};

try {
  const [name, ...argv] = process.argv.slice(2);
  if (!Object.hasOwn(commands, name ?? "")) stop(`不认识的命令 ${name ?? ""}`);
  const before = JSON.stringify(data);
  const lines = commands[name](argv);
  if (JSON.stringify(data) !== before) writeFileSync(file, JSON.stringify(data));
  console.log(lines.join("\n"));
} catch (error) {
  console.error(`错误：${error.message.replaceAll("\n", " ")}`);
  process.exitCode = 1;
}
