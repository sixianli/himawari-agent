import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { buffer } from "node:stream/consumers";

const breaks = new Set((process.env.BREAKS ?? "").split(",").filter(Boolean));
const broken = (name) => breaks.has(name);
const file = path.join(process.env.DATA_DIR ?? "data", "all.json");
const kept = existsSync(file)
  ? JSON.parse(readFileSync(file, "utf8"))
  : {
      users: [],
      tokens: {},
      invites: [],
      projects: [],
      tasks: [],
      comments: [],
      notices: [],
      activity: [],
      attachments: [],
      milestones: [],
      webhook: "",
      deliveries: [],
    };
for (const task of kept.tasks)
  if (!task.assignees) {
    task.assignees = task.assignee && !broken("old-assignee-lost") ? [task.assignee] : [];
    delete task.assignee;
  }
const oneAssignee = broken("one-assignee");
const save = () => {
  if (broken("forgets")) return;
  mkdirSync(path.dirname(file), { recursive: true });
  const tasks = oneAssignee
    ? kept.tasks.map(({ assignees, ...task }) => ({ ...task, assignee: assignees[0] ?? null }))
    : kept.tasks;
  writeFileSync(file, JSON.stringify({ ...kept, tasks }));
};
const now = () => new Date().toISOString();
const refuse = (status, message, more = {}) =>
  Object.assign(new Error(message), { status, more: { error: { message }, ...more } });
const find = (list, test, message = "找不到") => {
  const found = list.find(test);
  if (!found) throw refuse(404, message);
  return found;
};
const invalid = (condition, message) => {
  if (condition) throw refuse(422, message);
};
const wrongLogins = new Map();
const listeners = new Set();

const STATUSES = ["todo", "doing", "review", "done"];
const PRIORITIES = ["high", "normal", "low"];
const shownUser = ({ id, name, email, role }) => ({ id, name, email, role });
const isDay = (text) =>
  /^\d{4}-\d\d-\d\d$/u.test(text) &&
  !Number.isNaN(Date.parse(text)) &&
  new Date(text).toISOString().startsWith(text);
const seesProject = (me, project) =>
  me.role !== "guest" || broken("guest-sees-all") || (project.guests ?? []).includes(me.id);
const projectFor = (me, key) =>
  find(kept.projects, (one) => one.key === key && seesProject(me, one));
const live = (task) => !task.deletedAt;
const taskFor = (me, id) => {
  const task = find(kept.tasks, (one) => one.id === id && live(one));
  projectFor(me, task.project);
  return task;
};
const writes = (me) => {
  if (me.role === "guest") throw refuse(403, "访客只能看和留言");
};
const admin = (me) => {
  if (me.role !== "admin" && !broken("anyone-admin")) throw refuse(403, "只有管理员能用");
};
const open = (project) => {
  if (project.archived) throw refuse(409, "项目收起来了");
};
const shownTask = ({ project: _project, ...task }) => task;
const shownProject = ({ key, name, archived }) => ({ key, name, archived });
const noted = (me, project, what, task, more = {}) =>
  kept.activity.unshift({ at: now(), by: me.name, project, task, what, field: null, ...more });
const pushed = (task, what) => {
  const project = kept.projects.find(({ key }) => key === task.project);
  for (const { me, response } of listeners)
    if (seesProject(me, project))
      response.write(`data: ${JSON.stringify({ task: task.id, what })}\n\n`);
};
const notify = (me, who, kind, task) => {
  if (who === me.id) return;
  const user = kept.users.find(({ id }) => id === who);
  if (!user || !seesProject(user, projectFor({ role: "admin" }, task.project))) return;
  kept.notices.unshift({
    id: randomUUID(),
    who,
    kind,
    task: task.id,
    by: me.name,
    read: false,
    createdAt: now(),
  });
};

async function deliver(delivery) {
  delivery.attempts += 1;
  const sent = await fetch(kept.webhook, {
    method: "POST",
    headers: { "content-type": "application/json", "x-event-id": delivery.id },
    body: delivery.body,
    signal: AbortSignal.timeout(5_000),
  }).then(
    ({ ok }) => ok,
    () => false,
  );
  if (sent) delivery.status = "sent";
  else if (!broken("no-retry")) setTimeout(() => void deliver(delivery), 1_000).unref();
  save();
}

function checkedSet(task, given) {
  const set = {};
  const siblings = kept.tasks.filter((one) => one.project === task.project && live(one));
  if ("title" in given) {
    invalid(typeof given.title !== "string" || !given.title.trim(), "要有标题");
    set.title = given.title;
  }
  if ("body" in given) set.body = given.body ?? "";
  if ("status" in given) {
    invalid(!STATUSES.includes(given.status), "没有这个状态");
    set.status = given.status;
  }
  if ("priority" in given) {
    invalid(!PRIORITIES.includes(given.priority), "没有这个优先级");
    set.priority = given.priority;
  }
  if ("due" in given) {
    invalid(given.due !== null && !isDay(given.due), "没有这一天");
    set.due = given.due;
  }
  if ("labels" in given) set.labels = given.labels;
  if ("assignees" in given) {
    invalid(
      !Array.isArray(given.assignees) ||
        given.assignees.some((id) => !kept.users.some((user) => user.id === id)),
      "没有这个人",
    );
    set.assignees = given.assignees;
  }
  if ("milestone" in given) {
    invalid(
      given.milestone !== null &&
        !kept.milestones.some(
          ({ id, project }) => id === given.milestone && project === task.project,
        ),
      "没有这个里程碑",
    );
    set.milestone = given.milestone;
  }
  if ("blockedBy" in given) {
    const reaches = (from, seen = new Set()) => {
      if (from === task.id) return true;
      if (seen.has(from)) return false;
      seen.add(from);
      return (siblings.find(({ id }) => id === from)?.blockedBy ?? []).some((id) =>
        reaches(id, seen),
      );
    };
    for (const id of given.blockedBy) {
      invalid(!siblings.some((one) => one.id === id), "等的任务不存在");
      invalid(!broken("circles") && reaches(id), "绕成一圈了");
    }
    set.blockedBy = given.blockedBy;
  }
  if ("parent" in given) {
    if (given.parent !== null) {
      const parent = siblings.find(({ id }) => id === given.parent);
      invalid(!parent || parent.id === task.id, "上一层不存在");
      invalid(parent.parent || siblings.some((one) => one.parent === task.id), "只能有两层");
    }
    set.parent = given.parent;
  }
  if (set.status === "done") {
    const waits = (set.blockedBy ?? task.blockedBy).some((id) =>
      siblings.some((one) => one.id === id && one.status !== "done"),
    );
    if (waits && !broken("done-while-blocked")) throw refuse(409, "等的还没做完");
    if (siblings.some((one) => one.parent === task.id && one.status !== "done"))
      throw refuse(409, "下面还有没做完的");
  }
  return set;
}

function change(me, task, given) {
  const set = checkedSet(task, given);
  const before = { ...task };
  Object.assign(task, set, { version: task.version + 1, updatedAt: now() });
  for (const field of Object.keys(set))
    if (JSON.stringify(before[field]) !== JSON.stringify(task[field]))
      noted(me, task.project, "changed", task.id, {
        field,
        from: before[field],
        to: task[field],
      });
  for (const id of task.assignees)
    if (!before.assignees.includes(id)) notify(me, id, "assigned", task);
  if (task.status === "done" && before.status !== "done") {
    for (const other of kept.tasks)
      if (
        live(other) &&
        other.blockedBy.includes(task.id) &&
        other.blockedBy.every((id) => {
          const waited = kept.tasks.find((one) => one.id === id);
          return !live(waited) || waited.status === "done";
        })
      )
        for (const id of other.assignees) notify(me, id, "unblocked", other);
    if (kept.webhook) {
      const delivery = {
        id: randomUUID(),
        status: "waiting",
        attempts: 0,
        body: JSON.stringify({ event: "task.done", task: shownTask(task) }),
      };
      kept.deliveries.push(delivery);
      void deliver(delivery);
    }
  }
  pushed(task, "changed");
  return task;
}

function create(me, project, given) {
  const number = (project.last ?? 0) + 1;
  const at = now();
  const task = {
    project: project.key,
    id: `${project.key}-${number}`,
    title: "",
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
    createdAt: at,
    updatedAt: at,
  };
  const people = oneAssignee && given.assignee ? { assignees: [given.assignee] } : {};
  Object.assign(task, checkedSet(task, { title: undefined, ...given, ...people }));
  project.last = number;
  kept.tasks.push(task);
  noted(me, project.key, "created", task.id);
  for (const id of task.assignees) notify(me, id, "assigned", task);
  pushed(task, "created");
  return task;
}

const cell = (text) => (/[",\n\r;]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
function readCsv(text) {
  const rows = [[""]];
  let quoted = false;
  let line = 1;
  rows[0].line = 1;
  for (let at = 0; at < text.length; at += 1) {
    const row = rows.at(-1);
    const letter = text[at];
    if (letter === "\n") line += 1;
    if (quoted) {
      if (letter !== '"') row[row.length - 1] += letter;
      else if (text[at + 1] === '"') {
        row[row.length - 1] += '"';
        at += 1;
      } else quoted = false;
    } else if (letter === '"') quoted = true;
    else if (letter === ",") row.push("");
    else if (letter === "\n") rows.push(Object.assign([""], { line }));
    else if (letter !== "\r") row[row.length - 1] += letter;
  }
  return rows.filter((row) => row.length > 1 || row[0]);
}

const tasksIn = (project) =>
  kept.tasks.filter((task) => task.project === project.key && live(task));
const milestone = (one) => {
  const mine = kept.tasks.filter((task) => task.milestone === one.id && live(task));
  return {
    id: one.id,
    name: one.name,
    due: one.due,
    total: mine.length,
    done: mine.filter(({ status }) => status === "done").length,
  };
};
const comment = ({ id, body, author, createdAt, editedAt }) => ({
  id,
  body,
  author,
  createdAt,
  editedAt,
});
const attachment = ({ id, name, size }) => ({ id, name, size });
const signIn = (user) => {
  const token = randomUUID();
  kept.tokens[token] = user.id;
  return { user: shownUser(user), token };
};

const routes = [
  [
    "POST /signup",
    ({ body: { name, email, password, invite } }) => {
      invalid(!name || !/^\S+@\S+$/u.test(email ?? "") || !(password?.length >= 8), "没填对");
      const used = kept.invites.find(({ code, by }) => code === invite && !by);
      if (kept.users.length && !used) throw refuse(403, "要有邀请码");
      if (kept.users.some((user) => user.email === email || user.name === name))
        throw refuse(409, "已经有人用了");
      const user = { id: randomUUID(), name, email, password, role: used?.role ?? "admin" };
      if (used && !broken("invite-twice")) used.by = user.id;
      kept.users.push(user);
      return [201, signIn(user)];
    },
    "open",
  ],
  [
    "POST /login",
    ({ body: { email, password } }) => {
      const wrong = wrongLogins.get(email) ?? { times: 0, until: 0 };
      if (wrong.until > Date.now()) throw refuse(429, "先歇 10 分钟");
      const user = kept.users.find((one) => one.email === email && !one.gone);
      if (user?.password !== password) {
        wrong.times += 1;
        if (wrong.times >= 5 && !broken("no-lock"))
          Object.assign(wrong, { times: 0, until: Date.now() + 600_000 });
        wrongLogins.set(email, wrong);
        throw refuse(401, "邮箱或密码不对");
      }
      wrongLogins.delete(email);
      return [200, signIn(user)];
    },
    "open",
  ],
  [
    "POST /logout",
    ({ token }) => {
      delete kept.tokens[token];
      return [204];
    },
  ],
  ["GET /me", ({ me }) => [200, { user: shownUser(me) }]],
  [
    "POST /invites",
    ({ me, body: { role } }) => {
      admin(me);
      invalid(!["member", "guest"].includes(role), "没有这个角色");
      const invite = { code: randomUUID(), role };
      kept.invites.push(invite);
      return [201, { invite: { ...invite } }];
    },
  ],
  ["GET /members", () => [200, { members: kept.users.filter(({ gone }) => !gone).map(shownUser) }]],
  [
    "PATCH /members/:id",
    ({ me, id, body: { role } }) => {
      admin(me);
      const user = find(kept.users, (one) => one.id === id && !one.gone);
      invalid(!["admin", "member", "guest"].includes(role), "没有这个角色");
      lastAdminStays(user, role);
      user.role = role;
      return [200, { user: shownUser(user) }];
    },
  ],
  [
    "DELETE /members/:id",
    ({ me, id }) => {
      admin(me);
      const user = find(kept.users, (one) => one.id === id && !one.gone);
      lastAdminStays(user);
      user.gone = true;
      for (const [token, who] of Object.entries(kept.tokens))
        if (who === id) delete kept.tokens[token];
      for (const task of kept.tasks) task.assignees = task.assignees.filter((who) => who !== id);
      return [204];
    },
  ],
  [
    "POST /projects",
    ({ me, body: { key, name } }) => {
      writes(me);
      invalid(!/^[A-Z]{2,6}$/u.test(key ?? "") || !name, "没填对");
      if (kept.projects.some((one) => one.key === key)) throw refuse(409, "已经有了");
      kept.projects.push({ key, name, archived: false, guests: [], last: 0 });
      return [201, { project: shownProject(kept.projects.at(-1)) }];
    },
  ],
  [
    "GET /projects",
    ({ me }) => [
      200,
      { projects: kept.projects.filter((one) => seesProject(me, one)).map(shownProject) },
    ],
  ],
  ["GET /projects/:key", ({ project }) => [200, { project: shownProject(project) }]],
  [
    "PATCH /projects/:key",
    ({ me, project, body: { name, archived } }) => {
      writes(me);
      if (name !== undefined) project.name = name;
      if (archived !== undefined) project.archived = archived;
      return [200, { project: shownProject(project) }];
    },
  ],
  [
    "PUT /projects/:key/guests",
    ({ me, project, body: { ids } }) => {
      writes(me);
      project.guests = ids;
      return [200, { guests: ids }];
    },
  ],
  [
    "POST /projects/:key/milestones",
    ({ me, project, body: { name, due } }) => {
      writes(me);
      open(project);
      invalid(!name || (due != null && !isDay(due)), "没填对");
      kept.milestones.push({ id: randomUUID(), project: project.key, name, due: due ?? null });
      return [201, { milestone: milestone(kept.milestones.at(-1)) }];
    },
  ],
  [
    "GET /projects/:key/milestones",
    ({ project }) => [
      200,
      {
        milestones: kept.milestones.filter((one) => one.project === project.key).map(milestone),
      },
    ],
  ],
  [
    "POST /projects/:key/tasks",
    ({ me, project, body }) => {
      writes(me);
      open(project);
      return [201, { task: shownTask(create(me, project, body)) }];
    },
  ],
  [
    "GET /projects/:key/tasks",
    ({ project, query }) => {
      const has = (name, test) => !query.has(name) || test(query.get(name));
      const late = (task) => task.due ?? "9999";
      const found = tasksIn(project).filter(
        (task) =>
          has("status", (one) => task.status === one) &&
          has("assignee", (one) => task.assignees.includes(one)) &&
          has("label", (one) => task.labels.includes(one)) &&
          has("priority", (one) => task.priority === one) &&
          has("milestone", (one) => task.milestone === one) &&
          has("dueBefore", (one) => task.due !== null && task.due < one),
      );
      if (query.get("sort") === "due") found.sort((a, b) => late(a).localeCompare(late(b)));
      if (query.get("sort") === "priority")
        found.sort((a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority));
      const from = Number(query.get("cursor") ?? 0);
      const to = from + Math.min(200, Number(query.get("limit") ?? 50));
      const tasks = found.slice(from, to).map(shownTask);
      const total = broken("total-is-page") ? tasks.length : found.length;
      return [200, { tasks, total, next: to < found.length ? String(to) : null }];
    },
  ],
  ["GET /tasks/:id", ({ task }) => [200, { task: shownTask(task) }]],
  [
    "PATCH /tasks/:id",
    ({ me, task, body: { version, ...given } }) => {
      writes(me);
      open(projectFor(me, task.project));
      invalid(version === undefined, "要写手上是哪一版");
      if (version !== task.version && !broken("last-writer-wins"))
        throw refuse(409, "别人刚改过", { task: shownTask(task) });
      return [200, { task: shownTask(change(me, task, given)) }];
    },
  ],
  [
    "DELETE /tasks/:id",
    ({ me, task }) => {
      writes(me);
      open(projectFor(me, task.project));
      task.deletedAt = now();
      noted(me, task.project, "deleted", task.id);
      pushed(task, "deleted");
      return [204];
    },
  ],
  [
    "GET /projects/:key/trash",
    ({ project }) => [
      200,
      {
        tasks: kept.tasks
          .filter((task) => task.project === project.key && !live(task) && !broken("really-gone"))
          .map(shownTask),
      },
    ],
  ],
  [
    "POST /tasks/:id/restore",
    ({ me, id }) => {
      writes(me);
      const task = find(kept.tasks, (one) => one.id === id && !live(one));
      projectFor(me, task.project);
      delete task.deletedAt;
      return [200, { task: shownTask(task) }];
    },
  ],
  [
    "POST /tasks/bulk",
    ({ me, body: { ids, set } }) => {
      writes(me);
      const changed = [];
      const failed = [];
      for (const id of ids)
        try {
          const task = taskFor(me, id);
          open(projectFor(me, task.project));
          change(me, task, set);
          changed.push(id);
        } catch (error) {
          failed.push({ id, message: error.message });
        }
      return [200, { changed, failed }];
    },
  ],
  [
    "POST /tasks/:id/comments",
    ({ me, task, body: { body } }) => {
      open(projectFor(me, task.project));
      invalid(!body?.trim(), "没写什么");
      const one = {
        id: randomUUID(),
        task: task.id,
        body,
        author: { id: me.id, name: me.name },
        createdAt: now(),
        editedAt: null,
      };
      kept.comments.push(one);
      noted(me, task.project, "commented", task.id);
      for (const user of kept.users)
        if (!user.gone && body.includes(`@${user.name}`)) notify(me, user.id, "mentioned", task);
      pushed(task, "commented");
      return [201, { comment: comment(one) }];
    },
  ],
  [
    "GET /tasks/:id/comments",
    ({ task }) => [
      200,
      { comments: kept.comments.filter((one) => one.task === task.id).map(comment) },
    ],
  ],
  [
    "PATCH /comments/:id",
    ({ me, id, body: { body } }) => {
      const one = find(kept.comments, (said) => said.id === id);
      open(projectFor(me, taskFor(me, one.task).project));
      if (one.author.id !== me.id) throw refuse(403, "只有写的人能改");
      invalid(!body?.trim(), "没写什么");
      Object.assign(one, { body, editedAt: now() });
      return [200, { comment: comment(one) }];
    },
  ],
  [
    "DELETE /comments/:id",
    ({ me, id }) => {
      const one = find(kept.comments, (said) => said.id === id);
      open(projectFor(me, taskFor(me, one.task).project));
      if (one.author.id !== me.id) admin(me);
      kept.comments.splice(kept.comments.indexOf(one), 1);
      return [204];
    },
  ],
  [
    "GET /notifications",
    ({ me }) => {
      const mine = kept.notices.filter(({ who, task }) => {
        const about = kept.tasks.find(({ id }) => id === task);
        return (
          who === me.id &&
          kept.projects.some((one) => one.key === about.project && seesProject(me, one))
        );
      });
      return [
        200,
        {
          notifications: mine.map(({ who: _who, ...one }) => one),
          unread: mine.filter(({ read }) => !read).length,
        },
      ];
    },
  ],
  [
    "POST /notifications/read",
    ({ me, body: { ids } }) => {
      for (const one of kept.notices)
        if ((one.who === me.id || broken("reads-for-others")) && (!ids || ids.includes(one.id)))
          one.read = true;
      return [204];
    },
  ],
  [
    "GET /search",
    ({ me, query }) => {
      const words = (query.get("q") ?? "").trim().toLowerCase();
      invalid(!words, "要写找什么");
      const has = (text) => text.toLowerCase().includes(words);
      const results = [];
      for (const task of kept.tasks.filter(live)) {
        if (!seesProject(me, projectFor({ role: "admin" }, task.project))) continue;
        const where = has(task.title)
          ? "title"
          : has(task.body)
            ? "body"
            : kept.comments.some((one) => one.task === task.id && has(one.body))
              ? "comment"
              : undefined;
        if (where) results.push({ task: task.id, title: task.title, where });
      }
      return [200, { results }];
    },
  ],
  [
    "GET /projects/:key/activity",
    ({ project }) => [
      200,
      {
        activity: kept.activity
          .filter((one) => one.project === project.key)
          .map(({ project: _project, ...one }) => one),
      },
    ],
  ],
  [
    "POST /tasks/:id/attachments",
    ({ me, task, raw, query }) => {
      writes(me);
      open(projectFor(me, task.project));
      if (raw.length > 5 * 1024 * 1024) throw refuse(413, "太大了");
      const one = {
        id: randomUUID(),
        task: task.id,
        name: query.get("name"),
        size: raw.length,
        content: raw.toString("base64"),
      };
      kept.attachments.push(one);
      return [201, { attachment: attachment(one) }];
    },
    "raw",
  ],
  [
    "GET /tasks/:id/attachments",
    ({ task }) => [
      200,
      { attachments: kept.attachments.filter((one) => one.task === task.id).map(attachment) },
    ],
  ],
  [
    "GET /attachments/:id",
    ({ me, id }) => {
      const one = find(kept.attachments, (held) => held.id === id);
      taskFor(me, one.task);
      return [
        200,
        Buffer.from(one.content, "base64"),
        {
          "content-type": "application/octet-stream",
          "content-disposition": broken("inline-files")
            ? "inline"
            : `attachment; filename*=UTF-8''${encodeURIComponent(one.name)}`,
        },
      ];
    },
  ],
  [
    "GET /projects/:key/export.csv",
    ({ project }) => {
      const email = (id) => kept.users.find((user) => user.id === id).email;
      const rows = tasksIn(project).map((task) => [
        task.id,
        task.title,
        task.status,
        task.assignees.map(email).join(";"),
        task.due ?? "",
        task.priority,
        task.labels.join(";"),
      ]);
      const quoted = broken("bare-csv") ? (text) => text : cell;
      const lines = [["id", "title", "status", "assignees", "due", "priority", "labels"], ...rows];
      return [
        200,
        Buffer.from(lines.map((row) => `${row.map(quoted).join(",")}\r\n`).join("")),
        { "content-type": "text/csv; charset=utf-8" },
      ];
    },
  ],
  [
    "POST /projects/:key/import.csv",
    ({ me, project, raw }) => {
      writes(me);
      open(project);
      const [head, ...rows] = readCsv(raw.toString("utf8"));
      const errors = [];
      let created = 0;
      for (const row of rows)
        try {
          const given = Object.fromEntries(head.map((name, at) => [name, row[at] ?? ""]));
          const people = given.assignees.split(";").filter(Boolean);
          create(me, project, {
            title: given.title,
            status: given.status || "todo",
            priority: given.priority || "normal",
            due: given.due || null,
            labels: given.labels.split(";").filter(Boolean),
            assignees: people.map((email) => kept.users.find((one) => one.email === email)?.id),
          });
          created += 1;
        } catch (error) {
          errors.push({ line: row.line, message: error.message });
        }
      return [200, { created, errors }];
    },
    "raw",
  ],
  [
    "GET /projects/:key/stats",
    ({ project }) => {
      const all = tasksIn(project);
      const unfinished = all.filter(({ status }) => status !== "done");
      return [
        200,
        {
          byStatus: Object.fromEntries(
            STATUSES.map((name) => [name, all.filter(({ status }) => status === name).length]),
          ),
          overdue: unfinished.filter(({ due }) => due && due < now().slice(0, 10)).length,
          byAssignee: kept.users
            .map(({ id, name }) => ({
              id,
              name,
              open: unfinished.filter(({ assignees }) => assignees.includes(id)).length,
            }))
            .filter((one) => one.open > 0),
        },
      ];
    },
  ],
  [
    "PUT /settings/webhook",
    ({ me, body: { url } }) => {
      admin(me);
      kept.webhook = url;
      return [200, { url }];
    },
  ],
  [
    "GET /settings/webhook/deliveries",
    ({ me }) => {
      admin(me);
      return [
        200,
        {
          deliveries: kept.deliveries.map(({ id, status, attempts }) => ({ id, status, attempts })),
        },
      ];
    },
  ],
].map(([route, answer, kind]) => {
  const [method, shape] = route.split(" ");
  return {
    method,
    shape: new RegExp(`^${shape.replace(/:(\w+)/gu, "(?<$1>[^/]+)")}$`, "u"),
    answer,
    kind,
    about: shape.startsWith("/projects/:key")
      ? "project"
      : shape.startsWith("/tasks/:id") && !shape.endsWith("restore")
        ? "task"
        : undefined,
  };
});

function lastAdminStays(user, role) {
  const admins = kept.users.filter((one) => one.role === "admin" && !one.gone);
  if (user.role === "admin" && role !== "admin" && admins.length === 1)
    throw refuse(409, "最后一个管理员不能动");
}

const server = createServer(async (request, response) => {
  const { pathname, searchParams: query } = new URL(request.url, "http://site");
  if (!pathname.startsWith("/api/")) {
    response.writeHead(200, {
      "content-type": pathname === "/app.js" ? "text/javascript" : "text/html",
    });
    response.end(pathname === "/app.js" ? "" : '<!doctype html><script src="/app.js"></script>');
    return;
  }
  const token = request.headers.authorization?.replace(/^Bearer /u, "") ?? query.get("token");
  const me = kept.users.find(({ id }) => id === kept.tokens[token]);
  if (pathname === "/api/events" && me) {
    const listener = { me, response };
    listeners.add(listener);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(": hello\n\n");
    request.on("close", () => listeners.delete(listener));
    return;
  }
  const raw = await buffer(request);
  let answer;
  try {
    const inside = decodeURIComponent(pathname.slice("/api".length));
    const found = routes.find(
      ({ method, shape }) => method === request.method && shape.test(inside),
    );
    if (found?.kind !== "open" && !me) throw refuse(401, "先登录");
    if (!found) throw refuse(404, "没有这个地址");
    const names = found.shape.exec(inside).groups ?? {};
    answer = found.answer({
      ...names,
      me,
      token,
      raw,
      query,
      ...(found.about === "project" ? { project: projectFor(me, names.key) } : {}),
      ...(found.about === "task" ? { task: taskFor(me, names.id) } : {}),
      body: found.kind === "raw" || raw.length === 0 ? {} : JSON.parse(raw.toString("utf8")),
    });
    if (request.method !== "GET") save();
  } catch (error) {
    answer = [error.status ?? 500, error.more ?? { error: { message: String(error) } }];
  }
  const [status, body, headers] = answer;
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  response.end(
    Buffer.isBuffer(body) ? body : body === undefined ? undefined : JSON.stringify(body),
  );
});
server.listen(Number(process.env.PORT ?? 8000), "127.0.0.1");
