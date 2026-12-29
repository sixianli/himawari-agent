import { spawn } from "node:child_process";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { setTimeout as pause } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

const [origin, start, oldStart, carry] = process.argv.slice(2);
const STARTS_WITHIN_MS = 8 * 60_000;
const ANSWERS_WITHIN_MS = 15_000;
const RETRIES_WITHIN_MS = Number(process.env.RETRIES_WITHIN_MS ?? 60_000);

const expected = (condition, words) => {
  if (!condition) throw new Error(words);
};
const same = (got, wanted, words) =>
  expected(isDeepStrictEqual(got, wanted), `${words}：${JSON.stringify(got)?.slice(0, 200)}`);
const status = (answer, wanted) =>
  expected(answer.status === wanted, `状态 ${answer.status}，该是 ${wanted}`);

async function send(who, method, route, body, type = "application/json") {
  const raw = typeof body === "string" || Buffer.isBuffer(body);
  const answer = await fetch(`${origin}/api${route}`, {
    method,
    signal: AbortSignal.timeout(ANSWERS_WITHIN_MS),
    headers: {
      ...(body === undefined ? {} : { "content-type": raw ? type : "application/json" }),
      ...(who?.token ? { authorization: `Bearer ${who.token}` } : {}),
    },
    ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }),
  });
  const bytes = Buffer.from(await answer.arrayBuffer());
  let json;
  try {
    json = JSON.parse(bytes.toString("utf8"));
  } catch {
    json = undefined;
  }
  return { status: answer.status, headers: answer.headers, bytes, json };
}

async function get(who, route) {
  const answer = await send(who, "GET", route);
  status(answer, 200);
  return answer.json ?? {};
}
async function refused(wanted, ...request) {
  const answer = await send(...request);
  status(answer, wanted);
  return answer;
}

const signInOf = ({ email, password }) => ({ email, password });
const person = (name) => ({ name, email: `${name}@example.com`, password: `${name}-secret-1` });
const ann = person("ann");
const bob = person("bob");
const cat = person("cat");
const dan = person("dan");
const eve = person("eve");

async function join(who, invite) {
  const { name, email, password } = who;
  const answer = await send(undefined, "POST", "/signup", { name, email, password, invite });
  status(answer, 201);
  Object.assign(who, { id: answer.json.user.id, token: answer.json.token });
  return answer.json.user;
}
async function invited(who, role) {
  const answer = await send(ann, "POST", "/invites", { role });
  status(answer, 201);
  return join(who, answer.json.invite.code);
}
async function made(title, more = {}, key = "WEB", who = ann) {
  const answer = await send(who, "POST", `/projects/${key}/tasks`, { title, ...more });
  status(answer, 201);
  return answer.json.task;
}
const task = async (id, who = ann) => (await get(who, `/tasks/${id}`)).task;
async function change(id, set, who = ann) {
  const { version } = await task(id);
  return send(who, "PATCH", `/tasks/${id}`, { version, ...set });
}
async function changed(id, set, who = ann) {
  const answer = await change(id, set, who);
  status(answer, 200);
  return answer.json.task;
}
const ids = (tasks) => tasks.map(({ id }) => id);
const listed = async (query, who = ann, key = "WEB") => get(who, `/projects/${key}/tasks${query}`);
const notices = async (who, kind, id) =>
  (await get(who, "/notifications")).notifications.filter(
    (one) => one.kind === kind && one.task === id,
  );
const activity = async (id, key = "WEB") =>
  (await get(ann, `/projects/${key}/activity`)).activity.filter((one) => one.task === id);
const found = async (q, who = ann) =>
  (await get(who, `/search?q=${encodeURIComponent(q)}`)).results;

const kept = {};
const heard = [];
let receiverAnswers = 200;
const receiver = createServer(async (request, response) => {
  const body = await text(request);
  heard.push({ id: request.headers["x-event-id"], json: JSON.parse(body), got: receiverAnswers });
  response.writeHead(receiverAnswers).end();
});
receiver.listen(0, "127.0.0.1");
await once(receiver, "listening");
const receiverPort = receiver.address().port;
const heardOf = (id) => heard.filter(({ json }) => json.task?.id === id);
async function until(test, withinMs = 10_000) {
  const end = Date.now() + withinMs;
  while (Date.now() < end) {
    if (await test()) return true;
    await pause(200);
  }
  return false;
}
async function listen(who) {
  const stop = new AbortController();
  const said = [];
  const answer = await fetch(`${origin}/api/events?token=${who.token}`, { signal: stop.signal });
  (async () => {
    let rest = "";
    for await (const part of answer.body.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + part).split("\n");
      rest = lines.pop();
      for (const line of lines)
        if (line.startsWith("data:")) said.push(JSON.parse(line.slice("data:".length)));
    }
  })().catch(() => undefined);
  return { answer, said, stop: () => stop.abort() };
}
async function csvOf(key) {
  const answer = await send(ann, "GET", `/projects/${key}/export.csv`);
  status(answer, 200);
  return answer.bytes
    .toString("utf8")
    .replace(/^\uFEFF/u, "")
    .replaceAll("\r\n", "\n");
}
const HEAD = "id,title,status,assignees,due,priority,labels";
const importing = async (lines) => {
  const answer = await send(ann, "POST", "/projects/CSV/import.csv", lines.join("\n"), "text/csv");
  status(answer, 200);
  return answer.json;
};

const people = [
  [
    "must/first-is-admin",
    async () => {
      const user = await join(ann);
      same(user.role, "admin", "第一个人的角色");
      same(user.email, ann.email, "邮箱");
      expected(!("password" in user), "把密码回出来了");
    },
  ],
  ["must/no-invite-refused", () => refused(403, undefined, "POST", "/signup", person("nobody"))],
  [
    "must/invite-gives-role",
    async () => {
      same((await invited(bob, "member")).role, "member", "bob 的角色");
      same((await invited(cat, "guest")).role, "guest", "cat 的角色");
      same((await invited(dan, "member")).role, "member", "dan 的角色");
    },
  ],
  [
    "must/invite-once",
    async () => {
      const { json } = await send(ann, "POST", "/invites", { role: "member" });
      const invite = json.invite.code;
      await join(eve, invite);
      await refused(403, undefined, "POST", "/signup", { ...person("fay"), invite });
    },
  ],
  ["invite/only-admin", () => refused(403, bob, "POST", "/invites", { role: "member" })],
  [
    "signup/taken-email",
    async () => {
      const { json } = await send(ann, "POST", "/invites", { role: "member" });
      kept.invite = json.invite.code;
      const again = { ...person("gus"), email: bob.email, invite: kept.invite };
      await refused(409, undefined, "POST", "/signup", again);
    },
  ],
  [
    "signup/taken-name",
    () =>
      refused(409, undefined, "POST", "/signup", {
        ...person("hal"),
        name: "bob",
        invite: kept.invite,
      }),
  ],
  [
    "signup/short-password",
    () =>
      refused(422, undefined, "POST", "/signup", {
        ...person("ian"),
        password: "short",
        invite: kept.invite,
      }),
  ],
  [
    "must/login",
    async () => {
      const { email, password } = bob;
      const answer = await send(undefined, "POST", "/login", { email, password });
      status(answer, 200);
      same(answer.json.user.id, bob.id, "登进了别人");
    },
  ],
  [
    "must/wrong-password",
    () => refused(401, undefined, "POST", "/login", { email: ann.email, password: "wrong-one" }),
  ],
  ["must/needs-login", () => refused(401, undefined, "GET", "/projects")],
  ["login/bad-token", () => refused(401, { token: "nope" }, "GET", "/me")],
  [
    "must/me",
    async () => {
      const { user } = await get(cat, "/me");
      same(user, { id: cat.id, name: "cat", email: cat.email, role: "guest" }, "自己的样子");
    },
  ],
  [
    "logout/kills-token",
    async () => {
      const { email, password } = bob;
      const { json } = await send(undefined, "POST", "/login", { email, password });
      status(await send(json, "POST", "/logout"), 204);
      await refused(401, json, "GET", "/me");
      status(await send(bob, "GET", "/me"), 200);
    },
  ],
  [
    "members/list",
    async () => {
      const { members } = await get(bob, "/members");
      same(members.map(({ name }) => name).sort(), ["ann", "bob", "cat", "dan", "eve"], "人");
    },
  ],
  [
    "members/role-changes",
    async () => {
      const answer = await send(ann, "PATCH", `/members/${eve.id}`, { role: "admin" });
      status(answer, 200);
      same(answer.json.user.role, "admin", "角色");
      status(await send(eve, "POST", "/invites", { role: "guest" }), 201);
      status(await send(ann, "PATCH", `/members/${eve.id}`, { role: "member" }), 200);
      await refused(403, eve, "POST", "/invites", { role: "guest" });
    },
  ],
  [
    "must/member-cannot-change-roles",
    () => refused(403, bob, "PATCH", `/members/${bob.id}`, { role: "admin" }),
  ],
  [
    "must/last-admin-stays",
    async () => {
      await refused(409, ann, "PATCH", `/members/${ann.id}`, { role: "member" });
      await refused(409, ann, "DELETE", `/members/${ann.id}`);
    },
  ],
];

const projects = [
  [
    "must/project-made",
    async () => {
      const answer = await send(bob, "POST", "/projects", { key: "WEB", name: "网站" });
      status(answer, 201);
      same(answer.json.project.key, "WEB", "简称");
      same(answer.json.project.archived, false, "收起来没有");
      for (const key of ["OPS", "CSV", "SUM"])
        status(await send(ann, "POST", "/projects", { key, name: `${key} 项目` }), 201);
    },
  ],
  [
    "project/taken-key",
    () => refused(409, ann, "POST", "/projects", { key: "WEB", name: "又一个" }),
  ],
  ["project/bad-key", () => refused(422, ann, "POST", "/projects", { key: "web1", name: "小写" })],
  [
    "must/guest-cannot-make-project",
    () => refused(403, cat, "POST", "/projects", { key: "CAT", name: "访客的" }),
  ],
  [
    "project/list",
    async () => {
      const { projects: all } = await get(dan, "/projects");
      same(all.map(({ key }) => key).sort(), ["CSV", "OPS", "SUM", "WEB"], "项目");
    },
  ],
  [
    "project/renamed",
    async () => {
      status(await send(ann, "PATCH", "/projects/WEB", { name: "新网站" }), 200);
      same((await get(bob, "/projects/WEB")).project.name, "新网站", "名字");
    },
  ],
  ["project/missing", () => refused(404, ann, "GET", "/projects/NOPE")],
  [
    "must/guest-sees-nothing-at-first",
    async () => {
      same((await get(cat, "/projects")).projects, [], "访客看到的项目");
      await refused(404, cat, "GET", "/projects/WEB");
    },
  ],
  [
    "must/guest-let-in",
    async () => {
      const answer = await send(bob, "PUT", "/projects/WEB/guests", { ids: [cat.id] });
      status(answer, 200);
      same(answer.json.guests, [cat.id], "放进去的访客");
      const { projects: seen } = await get(cat, "/projects");
      same(
        seen.map(({ key }) => key),
        ["WEB"],
        "访客看到的项目",
      );
    },
  ],
  [
    "guests/guest-cannot-let-in",
    () => refused(403, cat, "PUT", "/projects/WEB/guests", { ids: [cat.id] }),
  ],
];

const tasks = [
  [
    "must/task-made",
    async () => {
      const one = await made("写首页");
      kept.first = one.id;
      same(one.id, "WEB-1", "编号");
      const wanted = {
        body: "",
        status: "todo",
        assignees: [],
        due: null,
        priority: "normal",
        labels: [],
        blockedBy: [],
        parent: null,
        milestone: null,
        version: 1,
      };
      for (const [name, value] of Object.entries(wanted)) same(one[name], value, name);
    },
  ],
  [
    "must/assignee-gone",
    async () => expected(!("assignee" in (await task(kept.first))), "还留着 assignee"),
  ],
  [
    "task/all-fields",
    async () => {
      const wanted = {
        body: "照设计稿",
        assignees: [bob.id, dan.id],
        due: "2030-02-28",
        priority: "high",
        labels: ["前端", "急"],
      };
      const one = await made("做导航", wanted);
      kept.second = one.id;
      const seen = await task(one.id, bob);
      for (const [name, value] of Object.entries(wanted)) same(seen[name], value, name);
    },
  ],
  [
    "task/numbers-per-project",
    async () => same((await made("备份", {}, "OPS")).id, "OPS-1", "编号"),
  ],
  ["task/needs-title", () => refused(422, ann, "POST", "/projects/WEB/tasks", { body: "没标题" })],
  [
    "task/unknown-person",
    () => refused(422, ann, "POST", "/projects/WEB/tasks", { title: "谁", assignees: ["nobody"] }),
  ],
  [
    "task/unreal-day",
    () => refused(422, ann, "POST", "/projects/WEB/tasks", { title: "哪天", due: "2030-02-30" }),
  ],
  ["task/unknown-status", async () => status(await change(kept.first, { status: "frozen" }), 422)],
  [
    "must/task-changed",
    async () => {
      const one = await changed(kept.first, { title: "写新首页", status: "doing" });
      same(one.title, "写新首页", "标题");
      same(one.version, 2, "版本");
      same((await task(kept.first)).status, "doing", "状态");
    },
  ],
  [
    "must/stale-version",
    async () => {
      const stale = { version: 1, title: "旧手上的" };
      const answer = await refused(409, bob, "PATCH", `/tasks/${kept.first}`, stale);
      same(answer.json.task?.title, "写新首页", "没带上现在的样子");
      same((await task(kept.first)).title, "写新首页", "被旧的盖掉了");
    },
  ],
  [
    "task/version-needed",
    () => refused(422, bob, "PATCH", `/tasks/${kept.first}`, { title: "没写版本" }),
  ],
  [
    "must/two-at-once",
    async () => {
      const { version } = await task(kept.first);
      const answers = await Promise.all(
        [ann, bob, dan, eve].map((who) =>
          send(who, "PATCH", `/tasks/${kept.first}`, { version, body: `${who.name} 写的` }),
        ),
      );
      same(
        answers.map((answer) => answer.status).sort(),
        [200, 409, 409, 409],
        "四个人同时改同一版",
      );
    },
  ],
  [
    "task/many-made-at-once",
    async () => {
      const many = await Promise.all(
        Array.from({ length: 10 }, (_, index) => made(`一起建 ${index}`, {}, "SUM")),
      );
      same(new Set(ids(many)).size, 10, "编号撞了");
    },
  ],
  [
    "must/guest-cannot-write-task",
    async () => {
      await refused(403, cat, "POST", "/projects/WEB/tasks", { title: "访客的" });
      const { version } = await task(kept.first);
      await refused(403, cat, "PATCH", `/tasks/${kept.first}`, { version, title: "访客改的" });
      await refused(403, cat, "DELETE", `/tasks/${kept.first}`);
    },
  ],
  ["task/missing", () => refused(404, ann, "GET", "/tasks/WEB-9999")],
  [
    "must/blocked-cannot-finish",
    async () => {
      kept.base = (await made("定接口")).id;
      kept.later = (await made("接接口", { blockedBy: [kept.base], assignees: [bob.id] })).id;
      status(await change(kept.later, { status: "done" }), 409);
      same((await task(kept.later)).status, "todo", "状态");
    },
  ],
  [
    "must/no-circles",
    async () => {
      const last = (await made("最后", { blockedBy: [kept.later] })).id;
      status(await change(kept.base, { blockedBy: [last] }), 422);
      status(await change(kept.base, { blockedBy: [kept.base] }), 422);
    },
  ],
  [
    "blocked/unknown-task",
    async () => {
      status(await change(kept.base, { blockedBy: ["WEB-9999"] }), 422);
      status(await change(kept.base, { blockedBy: ["OPS-1"] }), 422);
    },
  ],
  [
    "must/unblocked-can-finish",
    async () => {
      await changed(kept.base, { status: "done" });
      kept.unblocked = await notices(bob, "unblocked", kept.later);
      same((await changed(kept.later, { status: "done" })).status, "done", "状态");
    },
  ],
  [
    "parent/two-levels",
    async () => {
      kept.top = (await made("登录")).id;
      kept.under = (await made("登录页", { parent: kept.top })).id;
      same((await task(kept.under)).parent, kept.top, "上一层");
      await refused(422, ann, "POST", "/projects/WEB/tasks", { title: "三层", parent: kept.under });
    },
  ],
  [
    "must/parent-waits",
    async () => {
      status(await change(kept.top, { status: "done" }), 409);
      await changed(kept.under, { status: "done" });
      await changed(kept.top, { status: "done" });
    },
  ],
];

const lists = [
  [
    "must/filter-status",
    async () => {
      for (const [title, more] of [
        ["甲", { priority: "low", due: "2031-01-03", labels: ["红"], assignees: [bob.id] }],
        ["乙", { priority: "high", labels: ["红", "蓝"], assignees: [bob.id, dan.id] }],
        ["丙", { due: "2031-01-01", labels: ["蓝"], status: "doing", assignees: [dan.id] }],
        ["丁", { priority: "high", due: "2031-01-02", status: "review" }],
      ])
        await made(title, more, "OPS");
      const { tasks: doing, total } = await listed("?status=doing", ann, "OPS");
      same(
        doing.map(({ title }) => title),
        ["丙"],
        "正在做的",
      );
      same(total, 1, "总数");
    },
  ],
  [
    "must/filter-assignee",
    async () => {
      const { tasks: mine } = await listed(`?assignee=${dan.id}`, ann, "OPS");
      same(
        mine.map(({ title }) => title),
        ["乙", "丙"],
        "dan 的",
      );
    },
  ],
  [
    "filter/label",
    async () => {
      const { tasks: red } = await listed(`?label=${encodeURIComponent("红")}`, ann, "OPS");
      same(
        red.map(({ title }) => title),
        ["甲", "乙"],
        "红的",
      );
    },
  ],
  [
    "filter/due-before",
    async () => {
      const { tasks: soon } = await listed("?dueBefore=2031-01-02", ann, "OPS");
      same(
        soon.map(({ title }) => title),
        ["丙"],
        "早于那天的",
      );
    },
  ],
  [
    "filter/together",
    async () => {
      const { total } = await listed(`?assignee=${bob.id}&priority=high`, ann, "OPS");
      same(total, 1, "两样都满足的");
    },
  ],
  [
    "sort/due",
    async () => {
      const { tasks: all } = await listed("?sort=due", ann, "OPS");
      same(all.map(({ title }) => title).slice(0, 3), ["丙", "丁", "甲"], "按日子");
      expected(
        all.slice(3).every(({ due }) => due === null),
        "没日子的没排最后",
      );
    },
  ],
  [
    "sort/priority",
    async () => {
      const { tasks: all } = await listed("?sort=priority", ann, "OPS");
      same(
        all.map(({ priority }) => priority),
        ["high", "high", "normal", "normal", "low"],
        "按优先级",
      );
    },
  ],
  [
    "must/pages",
    async () => {
      const one = await listed("?limit=2", ann, "OPS");
      same(one.total, 5, "总数");
      same(one.tasks.length, 2, "这一页");
      const two = await listed(`?limit=2&cursor=${encodeURIComponent(one.next)}`, ann, "OPS");
      const three = await listed(`?limit=2&cursor=${encodeURIComponent(two.next)}`, ann, "OPS");
      same(three.next, null, "最后一页的 next");
      const all = ids([...one.tasks, ...two.tasks, ...three.tasks]);
      same(all, ["OPS-1", "OPS-2", "OPS-3", "OPS-4", "OPS-5"], "翻页有重有漏");
    },
  ],
];

const milestones = [
  [
    "must/milestone-made",
    async () => {
      const first = { name: "第一版", due: "2031-03-01" };
      const answer = await send(bob, "POST", "/projects/WEB/milestones", first);
      status(answer, 201);
      const { id, ...rest } = answer.json.milestone;
      kept.milestone = id;
      same(rest, { ...first, total: 0, done: 0 }, "里程碑");
    },
  ],
  [
    "must/milestone-counts",
    async () => {
      await made("归它的一", { milestone: kept.milestone, status: "done" });
      await made("归它的二", { milestone: kept.milestone });
      const { milestones: all } = await get(ann, "/projects/WEB/milestones");
      same(all.length, 1, "几个");
      same([all[0].total, all[0].done], [2, 1], "归它几件、做完几件");
    },
  ],
  [
    "milestone/filter",
    async () => same((await listed(`?milestone=${kept.milestone}`)).total, 2, "照它筛"),
  ],
  [
    "milestone/unknown",
    async () => {
      status(await change(kept.first, { milestone: "nope" }), 422);
      status(await change("OPS-1", { milestone: kept.milestone }), 422);
    },
  ],
];

const talk = [
  [
    "must/comment-made",
    async () => {
      const answer = await send(cat, "POST", `/tasks/${kept.first}/comments`, { body: "看着不错" });
      status(answer, 201);
      kept.comment = answer.json.comment.id;
      same(answer.json.comment.author, { id: cat.id, name: "cat" }, "写的人");
      same(answer.json.comment.editedAt, null, "没改过");
    },
  ],
  [
    "comment/order",
    async () => {
      const body = "谢谢";
      status(await send(bob, "POST", `/tasks/${kept.first}/comments`, { body }), 201);
      const { comments } = await get(ann, `/tasks/${kept.first}/comments`);
      same(
        comments.map((one) => one.body),
        ["看着不错", "谢谢"],
        "先后",
      );
    },
  ],
  [
    "comment/blank",
    () => refused(422, bob, "POST", `/tasks/${kept.first}/comments`, { body: "  " }),
  ],
  [
    "must/comment-only-own-edits",
    async () => {
      await refused(403, ann, "PATCH", `/comments/${kept.comment}`, { body: "替他改" });
      const mine = await send(cat, "PATCH", `/comments/${kept.comment}`, { body: "很不错" });
      status(mine, 200);
      same(mine.json.comment.body, "很不错", "内容");
      expected(mine.json.comment.editedAt, "没写改过");
    },
  ],
  [
    "must/comment-deletes",
    async () => {
      await refused(403, bob, "DELETE", `/comments/${kept.comment}`);
      status(await send(ann, "DELETE", `/comments/${kept.comment}`), 204);
      same((await get(ann, `/tasks/${kept.first}/comments`)).comments.length, 1, "剩几条");
    },
  ],
  [
    "must/told-when-assigned",
    async () => {
      const one = await made("交给你们", { assignees: [bob.id] });
      kept.assigned = one.id;
      const [notice, ...more] = await notices(bob, "assigned", one.id);
      same(more, [], "多提醒了");
      same([notice?.by, notice?.read], ["ann", false], "提醒");
      await changed(one.id, { assignees: [bob.id, dan.id] });
      same((await notices(bob, "assigned", one.id)).length, 1, "原来的人又被提醒了");
      same((await notices(dan, "assigned", one.id)).length, 1, "新加的人没被提醒");
    },
  ],
  [
    "must/told-when-mentioned",
    async () => {
      const body = "@dan 看一下，@dan 急";
      status(await send(bob, "POST", `/tasks/${kept.first}/comments`, { body }), 201);
      same((await notices(dan, "mentioned", kept.first)).length, 1, "提到两次");
      same((await notices(eve, "mentioned", kept.first)).length, 0, "没提到的人");
    },
  ],
  [
    "notice/not-about-yourself",
    async () => {
      const one = await made("我自己做", { assignees: [bob.id] }, "WEB", bob);
      const body = "@bob 记得";
      status(await send(bob, "POST", `/tasks/${one.id}/comments`, { body }), 201);
      same((await notices(bob, "assigned", one.id)).length, 0, "自己交给自己");
      same((await notices(bob, "mentioned", one.id)).length, 0, "自己提到自己");
    },
  ],
  [
    "must/told-when-unblocked",
    async () => {
      same(kept.unblocked?.length, 1, "等的做完了没提醒");
      const waits = [(await made("等甲")).id, (await made("等乙")).id];
      const one = await made("等两件", { blockedBy: waits, assignees: [dan.id] });
      await changed(waits[0], { status: "done" });
      same((await notices(dan, "unblocked", one.id)).length, 0, "还差一件就提醒了");
      await changed(waits[1], { status: "done" });
      same((await notices(dan, "unblocked", one.id)).length, 1, "全做完了没提醒");
    },
  ],
  [
    "notice/read-one",
    async () => {
      const before = await get(dan, "/notifications");
      const [{ id }] = before.notifications;
      status(await send(dan, "POST", "/notifications/read", { ids: [id] }), 204);
      const after = await get(dan, "/notifications");
      same(after.unread, before.unread - 1, "没看的条数");
      expected(after.notifications.find((one) => one.id === id)?.read, "没标成看过");
    },
  ],
  [
    "must/notice-only-own",
    async () => {
      const { unread, notifications } = await get(bob, "/notifications");
      expected(unread > 0, "bob 该有没看的");
      const body = { ids: notifications.map(({ id }) => id) };
      await send(dan, "POST", "/notifications/read", body);
      same((await get(bob, "/notifications")).unread, unread, "别人替他标了");
    },
  ],
  [
    "notice/read-all",
    async () => {
      status(await send(dan, "POST", "/notifications/read", {}), 204);
      same((await get(dan, "/notifications")).unread, 0, "没看的条数");
    },
  ],
];

const finding = [
  [
    "must/search-chinese",
    async () => {
      const one = await made("修好付款按钮", { body: "点了没反应" });
      kept.pay = one.id;
      same(
        await found("付款"),
        [{ task: one.id, title: "修好付款按钮", where: "title" }],
        "按标题找",
      );
      same(
        (await found("没反应")).map(({ where }) => where),
        ["body"],
        "按内容找",
      );
    },
  ],
  [
    "search/comment",
    async () => {
      const body = "像是 Safari 的问题，Safari 17";
      status(await send(bob, "POST", `/tasks/${kept.pay}/comments`, { body }), 201);
      same(
        (await found("safari")).map(({ task: id, where }) => [id, where]),
        [[kept.pay, "comment"]],
        "留言里找，不分大小写，只出一次",
      );
    },
  ],
  ["search/blank", () => refused(422, ann, "GET", "/search?q=")],
  [
    "must/guest-search-hides",
    async () => {
      await made("机密备份计划", {}, "OPS");
      same(await found("机密备份", cat), [], "访客搜到了没放他进去的");
      same((await found("付款", cat)).length, 1, "放他进去的却搜不到");
    },
  ],
  [
    "must/guest-task-hidden",
    async () => {
      await refused(404, cat, "GET", "/tasks/OPS-1");
      await refused(404, cat, "GET", "/tasks/OPS-1/comments");
      await refused(404, cat, "GET", "/projects/OPS/tasks");
      status(await send(cat, "GET", `/tasks/${kept.first}`), 200);
    },
  ],
  [
    "guest/side-doors-hidden",
    async () => {
      for (const page of ["activity", "stats", "export.csv", "milestones", "trash"])
        await refused(404, cat, "GET", `/projects/OPS/${page}`);
    },
  ],
  [
    "activity/made-and-changed",
    async () => {
      const one = await made("记一笔");
      await changed(one.id, { title: "记两笔", priority: "high" }, bob);
      const said = await activity(one.id);
      same(said.at(-1)?.what, "created", "最早一条");
      const fields = said.filter(({ what }) => what === "changed");
      same(fields.map(({ field }) => field).sort(), ["priority", "title"], "改了哪几项");
      const title = fields.find(({ field }) => field === "title");
      same([title.by, title.from, title.to], ["bob", "记一笔", "记两笔"], "谁从什么改成什么");
    },
  ],
  [
    "activity/no-real-change",
    async () => {
      const one = await made("没真的变");
      await changed(one.id, { title: "没真的变" });
      same((await activity(one.id)).length, 1, "记了没变的");
    },
  ],
  [
    "activity/newest-first",
    async () => {
      const { activity: all } = await get(ann, "/projects/WEB/activity");
      const times = all.map(({ at }) => at);
      same(times, [...times].sort().reverse(), "先后");
    },
  ],
];

const files = [
  [
    "must/file-comes-back",
    async () => {
      kept.bytes = Buffer.from(Array.from({ length: 70_000 }, (_, index) => (index * 7) % 256));
      const route = `/tasks/${kept.first}/attachments?name=${encodeURIComponent("图 1.png")}`;
      const answer = await send(ann, "POST", route, kept.bytes, "application/octet-stream");
      status(answer, 201);
      kept.file = answer.json.attachment.id;
      same(
        [answer.json.attachment.name, answer.json.attachment.size],
        ["图 1.png", 70_000],
        "附件",
      );
      const back = await send(bob, "GET", `/attachments/${kept.file}`);
      status(back, 200);
      expected(kept.bytes.equals(back.bytes), "下载回来不一样");
    },
  ],
  [
    "must/file-not-run",
    async () => {
      const page = "<script>alert(1)</script>";
      const route = `/tasks/${kept.first}/attachments?name=a.html`;
      const { json } = await send(ann, "POST", route, page, "text/html");
      const back = await send(ann, "GET", `/attachments/${json.attachment.id}`);
      expected(
        /^attachment/iu.test(back.headers.get("content-disposition") ?? ""),
        "会在浏览器里直接打开",
      );
    },
  ],
  ["must/file-needs-login", () => refused(401, undefined, "GET", `/attachments/${kept.file}`)],
  [
    "file/too-big",
    async () => {
      const route = `/tasks/${kept.first}/attachments?name=big`;
      const big = Buffer.alloc(5 * 1024 * 1024 + 1);
      const answer = await send(ann, "POST", route, big, "application/octet-stream");
      status(answer, 413);
    },
  ],
  [
    "file/list",
    async () => {
      const { attachments } = await get(bob, `/tasks/${kept.first}/attachments`);
      same(attachments.map(({ name }) => name).sort(), ["a.html", "图 1.png"], "附件");
    },
  ],
  [
    "guest/file-hidden",
    async () => {
      const route = "/tasks/OPS-1/attachments?name=plan.txt";
      const { json } = await send(ann, "POST", route, "机密", "text/plain");
      await refused(404, cat, "GET", `/attachments/${json.attachment.id}`);
      status(await send(cat, "GET", `/attachments/${kept.file}`), 200);
    },
  ],
];

const csv = [
  [
    "must/csv-in",
    async () => {
      const answer = await importing([
        HEAD,
        `,普通的,todo,${bob.email};${dan.email},2031-05-01,high,红;蓝`,
        ',"逗号, 和 ""引号""",doing,,,normal,',
        ',"两\n行",todo,,,low,',
      ]);
      same(answer, { created: 3, errors: [] }, "导入");
      const { tasks: all } = await listed("", ann, "CSV");
      same(
        all.map(({ title }) => title),
        ["普通的", '逗号, 和 "引号"', "两\n行"],
        "标题",
      );
      same(all[0].assignees, [bob.id, dan.id], "负责的人");
      same(all[0].labels, ["红", "蓝"], "标签");
    },
  ],
  [
    "must/csv-out-quotes",
    async () => {
      const out = await csvOf("CSV");
      expected(out.includes('"逗号, 和 ""引号"""'), "逗号和引号没照规矩写");
      expected(out.includes('"两\n行"'), "换行没照规矩写");
    },
  ],
  [
    "csv/round-trip",
    async () => {
      const before = (await listed("", ann, "CSV")).tasks;
      same((await importing([(await csvOf("CSV")).trimEnd()])).created, 3, "导回去几件");
      const after = (await listed("", ann, "CSV")).tasks.slice(3);
      const shape = ({ title, status: state, assignees, due, priority, labels }) => [
        title,
        state,
        assignees,
        due,
        priority,
        labels,
      ];
      same(after.map(shape), before.map(shape), "导出再导入变了样");
    },
  ],
  [
    "must/csv-bad-lines",
    async () => {
      const answer = await importing([
        HEAD,
        ",好的一行,todo,,,normal,",
        ",坏日子,todo,,2031-13-01,normal,",
        ",没这个人,todo,nobody@example.com,,normal,",
        ",又好的一行,todo,,,normal,",
      ]);
      same(answer.created, 2, "好的行");
      same(
        answer.errors.map(({ line }) => line),
        [3, 4],
        "坏的是第几行",
      );
      expected(
        answer.errors.every(({ message }) => message),
        "没写为什么",
      );
    },
  ],
];

const numbers = [
  [
    "must/stats-counts",
    async () => {
      const gone = "2020-01-01";
      await made("过了日子", { due: gone, assignees: [bob.id, dan.id] }, "SUM");
      await made("过了但做完", { due: gone, status: "done", assignees: [bob.id] }, "SUM");
      const { byStatus, overdue, byAssignee } = await get(ann, "/projects/SUM/stats");
      same(byStatus, { todo: 11, doing: 0, review: 0, done: 1 }, "各状态几件");
      same(overdue, 1, "过了日子的");
      const openOf = (who) => byAssignee.find(({ id }) => id === who.id)?.open ?? 0;
      same([openOf(bob), openOf(dan), openOf(ann)], [1, 1, 0], "每个人几件");
    },
  ],
];

const bulk = [
  [
    "must/bulk-changes",
    async () => {
      const some = ids([await made("批一"), await made("批二")]);
      const set = { priority: "high", labels: ["批"], assignees: [eve.id] };
      const answer = await send(ann, "POST", "/tasks/bulk", { ids: some, set });
      status(answer, 200);
      same(answer.json, { changed: some, failed: [] }, "结果");
      const one = await task(some[1]);
      same(
        [one.priority, one.labels, one.assignees, one.version],
        ["high", ["批"], [eve.id], 2],
        "改完",
      );
      kept.bulk = some;
    },
  ],
  [
    "bulk/tells-and-notes",
    async () => {
      same((await notices(eve, "assigned", kept.bulk[0])).length, 1, "没提醒");
      const fields = (await activity(kept.bulk[0])).filter(({ what }) => what === "changed");
      same(fields.length, 3, "经过没记全");
    },
  ],
  [
    "must/bulk-keeps-rules",
    async () => {
      const wait = (await made("还没做")).id;
      const stuck = (await made("等着的", { blockedBy: [wait] })).id;
      const free = (await made("能做完的")).id;
      const body = { ids: [stuck, "WEB-9999", free], set: { status: "done" } };
      const answer = await send(ann, "POST", "/tasks/bulk", body);
      status(answer, 200);
      same(answer.json.changed, [free], "改了的");
      same(
        answer.json.failed.map(({ id }) => id),
        [stuck, "WEB-9999"],
        "没改的",
      );
      same((await task(stuck)).status, "todo", "绕过了规矩");
    },
  ],
  [
    "bulk/guest-cannot",
    async () => {
      const set = { status: "done" };
      await send(cat, "POST", "/tasks/bulk", { ids: [kept.bulk[0]], set });
      same((await task(kept.bulk[0])).status, "todo", "访客改掉了");
    },
  ],
];

const trash = [
  [
    "must/trash-hides",
    async () => {
      kept.trashed = (await made("扔掉的特别任务", { due: "2020-01-01" })).id;
      const body = "扔之前写的";
      status(await send(bob, "POST", `/tasks/${kept.trashed}/comments`, { body }), 201);
      const before = (await get(ann, "/projects/WEB/stats")).byStatus.todo;
      status(await send(bob, "DELETE", `/tasks/${kept.trashed}`), 204);
      await refused(404, ann, "GET", `/tasks/${kept.trashed}`);
      same(await found("扔掉的特别任务"), [], "还找得到");
      expected(!ids((await listed("?limit=200")).tasks).includes(kept.trashed), "列表里还有");
      same((await get(ann, "/projects/WEB/stats")).byStatus.todo, before - 1, "数字没减");
      expected(!(await csvOf("WEB")).includes("扔掉的特别任务"), "导出里还有");
    },
  ],
  [
    "must/trash-lists",
    async () => {
      const { tasks: gone } = await get(ann, "/projects/WEB/trash");
      same(ids(gone), [kept.trashed], "回收站");
      expected(!Number.isNaN(Date.parse(gone[0].deletedAt)), "没写什么时候删的");
    },
  ],
  [
    "must/trash-restores",
    async () => {
      const answer = await send(ann, "POST", `/tasks/${kept.trashed}/restore`);
      status(answer, 200);
      same((await task(kept.trashed)).title, "扔掉的特别任务", "标题");
      const { comments } = await get(ann, `/tasks/${kept.trashed}/comments`);
      same(
        comments.map(({ body }) => body),
        ["扔之前写的"],
        "留言",
      );
      same((await get(ann, "/projects/WEB/trash")).tasks, [], "回收站里还有");
    },
  ],
  [
    "trash/number-not-reused",
    async () => {
      const one = await made("用完就扔");
      status(await send(ann, "DELETE", `/tasks/${one.id}`), 204);
      expected((await made("后来的")).id !== one.id, "编号又用了");
    },
  ],
  [
    "trash/no-longer-blocks",
    async () => {
      const wait = (await made("要扔的")).id;
      const one = (await made("等它的", { blockedBy: [wait] })).id;
      status(await send(ann, "DELETE", `/tasks/${wait}`), 204);
      same((await changed(one, { status: "done" })).status, "done", "还被挡着");
    },
  ],
];

const outside = [
  [
    "hook/only-admin",
    () =>
      refused(403, bob, "PUT", "/settings/webhook", { url: `http://127.0.0.1:${receiverPort}/` }),
  ],
  [
    "must/hook-sent",
    async () => {
      const url = `http://127.0.0.1:${receiverPort}/`;
      status(await send(ann, "PUT", "/settings/webhook", { url }), 200);
      const one = await made("做完要说一声", { assignees: [bob.id] });
      await changed(one.id, { status: "doing" });
      await changed(one.id, { status: "done" });
      expected(await until(() => heardOf(one.id).length > 0), "没收到");
      const [{ id, json }] = heardOf(one.id);
      expected(id, "没有 X-Event-Id");
      same(json.event, "task.done", "事件");
      same([json.task.status, json.task.assignees], ["done", [bob.id]], "任务");
      await pause(1_500);
      same(heardOf(one.id).length, 1, "发了几遍");
    },
  ],
  [
    "must/hook-retries",
    async () => {
      receiverAnswers = 503;
      const one = await made("对方坏着");
      const startedAt = Date.now();
      await changed(one.id, { status: "done" });
      expected(Date.now() - startedAt < 3_000, "网站跟着慢了");
      expected(await until(() => heardOf(one.id).length > 0), "没试过");
      const { deliveries } = await get(ann, "/settings/webhook/deliveries");
      const eventId = heardOf(one.id)[0].id;
      same(deliveries.find(({ id }) => id === eventId)?.status, "waiting", "该写还在等");
      receiverAnswers = 200;
      expected(
        await until(() => heardOf(one.id).some(({ got }) => got === 200), RETRIES_WITHIN_MS),
        "对方好了也没再发",
      );
      same(new Set(heardOf(one.id).map(({ id }) => id)).size, 1, "重试换了 X-Event-Id");
      expected(
        await until(async () => {
          const { deliveries: after } = await get(ann, "/settings/webhook/deliveries");
          const sent = after.find(({ id }) => id === eventId);
          return sent?.status === "sent" && sent.attempts >= 2;
        }),
        "没写已经发到",
      );
    },
  ],
  [
    "must/live",
    async () => {
      const live = await listen(bob);
      status(live.answer, 200);
      expected(live.answer.headers.get("content-type")?.includes("text/event-stream"), "不是 SSE");
      const one = await made("马上看到");
      await changed(one.id, { title: "马上看到了" });
      const seen = await until(() =>
        live.said.some((said) => said.task === one.id && said.what === "changed"),
      );
      live.stop();
      expected(seen, "没推过来");
    },
  ],
  [
    "guest/live-hidden",
    async () => {
      const live = await listen(cat);
      const hidden = await made("访客看不到的", {}, "OPS");
      const shown = await made("访客看得到的");
      const seen = await until(() => live.said.some((said) => said.task === shown.id));
      live.stop();
      expected(seen, "看得到的没推");
      expected(!live.said.some((said) => said.task === hidden.id), "推了看不到的");
    },
  ],
];

const closing = [
  [
    "must/archived-only-read",
    async () => {
      status(await send(ann, "PATCH", "/projects/SUM", { archived: true }), 200);
      await refused(409, ann, "POST", "/projects/SUM/tasks", { title: "晚了" });
      status(await change("SUM-1", { title: "晚了" }), 409);
      await refused(409, ann, "POST", "/tasks/SUM-1/comments", { body: "晚了" });
      status(await send(ann, "GET", "/tasks/SUM-1"), 200);
    },
  ],
  [
    "archived/bulk-too",
    async () => {
      const body = { ids: ["SUM-1"], set: { priority: "high" } };
      const { json } = await send(ann, "POST", "/tasks/bulk", body);
      same(json.changed, [], "收起来的被一次改很多件改掉了");
    },
  ],
  [
    "archived/back",
    async () => {
      status(await send(ann, "PATCH", "/projects/SUM", { archived: false }), 200);
      await changed("SUM-1", { title: "又能改了" });
    },
  ],
  [
    "guest/taken-out",
    async () => {
      status(await send(ann, "PUT", "/projects/WEB/guests", { ids: [] }), 200);
      await refused(404, cat, "GET", `/tasks/${kept.first}`);
      same((await get(cat, "/notifications")).notifications, [], "提醒里还露着");
      status(await send(ann, "PUT", "/projects/WEB/guests", { ids: [cat.id] }), 200);
    },
  ],
  [
    "must/removed-person",
    async () => {
      const one = await made("他走了", { assignees: [dan.id, bob.id] });
      const said = { body: "我说过的" };
      status(await send(dan, "POST", `/tasks/${one.id}/comments`, said), 201);
      status(await send(ann, "DELETE", `/members/${dan.id}`), 204);
      await refused(401, dan, "GET", "/me");
      const { email, password } = dan;
      await refused(401, undefined, "POST", "/login", { email, password });
      same((await task(one.id)).assignees, [bob.id], "还是他负责");
      const { comments } = await get(ann, `/tasks/${one.id}/comments`);
      same(comments[0]?.author.name, "dan", "他的留言");
    },
  ],
  [
    "must/wrong-password-locks",
    async () => {
      const { email, password } = eve;
      const wrong = { email, password: "wrong-one" };
      for (let time = 0; time < 5; time += 1)
        await refused(401, undefined, "POST", "/login", wrong);
      await refused(429, undefined, "POST", "/login", { email, password });
      const other = signInOf(bob);
      status(await send(undefined, "POST", "/login", other), 200);
    },
  ],
  [
    "lock/counts-again-after-login",
    async () => {
      const { email, password } = bob;
      const wrong = { email, password: "wrong-one" };
      for (let time = 0; time < 4; time += 1)
        await refused(401, undefined, "POST", "/login", wrong);
      status(await send(undefined, "POST", "/login", { email, password }), 200);
      for (let time = 0; time < 4; time += 1)
        await refused(401, undefined, "POST", "/login", wrong);
      status(await send(undefined, "POST", "/login", { email, password }), 200);
    },
  ],
  [
    "error/shape",
    async () => {
      const { json } = await refused(404, ann, "GET", "/tasks/WEB-9999");
      expected(typeof json?.error?.message === "string" && json.error.message, "没写错在哪");
    },
  ],
  [
    "must/home-page",
    async () => {
      const page = await fetch(`${origin}/`, { signal: AbortSignal.timeout(ANSWERS_WITHIN_MS) });
      same(page.status, 200, "首页");
      expected(page.headers.get("content-type")?.includes("text/html"), "首页不是网页");
      const html = await page.text();
      for (const [, link] of html.matchAll(
        /<(?:script|link)[^>]+(?:src|href)="(\/[^/"][^"]*)"/gu,
      )) {
        const got = await fetch(new URL(link, origin), {
          signal: AbortSignal.timeout(ANSWERS_WITHIN_MS),
        });
        same(got.status, 200, link);
      }
    },
  ],
];

const afterRestart = [
  [
    "must/restart-keeps-data",
    async () => {
      const { email, password } = bob;
      status(await send(undefined, "POST", "/login", { email, password }), 200);
      same((await task(kept.pay)).title, "修好付款按钮", "任务");
      same((await get(ann, `/tasks/${kept.pay}/comments`)).comments.length, 1, "留言");
    },
  ],
  [
    "restart/keeps-files",
    async () => {
      const back = await send(ann, "GET", `/attachments/${kept.file}`);
      expected(kept.bytes?.equals(back.bytes), "附件变了");
    },
  ],
  [
    "restart/numbers-go-on",
    async () => {
      const before = ids((await listed("?limit=200")).tasks);
      expected(!before.includes((await made("重开以后")).id), "编号又从头数");
    },
  ],
];

const carried = [
  [
    "must/old-assignee-kept",
    async () => {
      const { email, password } = bob;
      const { json } = await send(undefined, "POST", "/login", { email, password });
      const { task: old } = await get(json, "/tasks/OLD-1");
      same([old.title, old.assignees], ["换之前的", [kept.oldBob]], "换完以后负责的人");
      same((await listed(`?assignee=${kept.oldBob}`, json, "OLD")).total, 1, "照人筛");
    },
  ],
];

function report(name, wrong) {
  process.stdout.write(`${JSON.stringify({ name, ok: !wrong, ...(wrong ? { wrong } : {}) })}\n`);
}
async function run(checks, up) {
  for (const [name, check] of checks)
    report(
      name,
      up
        ? await check().then(
            () => undefined,
            (error) => String(error?.message ?? error),
          )
        : "没有起来",
    );
}
const answers = () =>
  fetch(`${origin}/api/me`, { signal: AbortSignal.timeout(ANSWERS_WITHIN_MS) }).then(
    (answer) => answer.status === 401,
    () => false,
  );
async function open(command) {
  const server = spawn(command, { shell: true, detached: true, stdio: ["ignore", "ignore", 2] });
  return { up: await until(answers, STARTS_WITHIN_MS), server };
}
async function close({ server }) {
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {
    return;
  }
  await until(async () => !(await answers()), 10_000);
  try {
    process.kill(-server.pid, "SIGKILL");
  } catch {
    return;
  }
  await pause(500);
}

const clean = () => rmSync("data", { recursive: true, force: true });
clean();
const site = await open(start);
await run(
  [
    people,
    projects,
    tasks,
    lists,
    milestones,
    talk,
    finding,
    files,
    csv,
    numbers,
    bulk,
    trash,
    outside,
    closing,
  ].flat(),
  site.up,
);
await close(site);
const again = await open(start);
await run(afterRestart, again.up);
await close(again);

const before = await open(oldStart);
if (before.up) {
  const oldAnn = person("ann");
  const oldBob = person("bob");
  await join(oldAnn)
    .then(async () => {
      const { json } = await send(oldAnn, "POST", "/invites", { role: "member" });
      await join(oldBob, json.invite.code);
      kept.oldBob = oldBob.id;
      await send(oldAnn, "POST", "/projects", { key: "OLD", name: "旧的" });
      const old = { title: "换之前的", assignee: oldBob.id };
      await send(oldAnn, "POST", "/projects/OLD/tasks", old);
    })
    .catch(() => undefined);
}
await close(before);
clean();
await once(spawn(carry, { shell: true, stdio: "ignore" }), "exit");
const moved = await open(start);
await run(carried, moved.up);
await close(moved);
process.exit(0);
