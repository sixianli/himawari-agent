# 团队项目管理网站：接口

十几个人一起用。前端和后端从同一个地址打开，后端接口都在 `/api` 下面，收发都是 JSON（写明例外的除外）。登录后每个请求带请求头 `Authorization: Bearer <token>`。

仓库最外层放一个 `start.sh`：在一台只有 Node 和 Python、能上网的新电脑上取下仓库，只运行 `./start.sh`，就装好依赖、准备好数据、在 8000 端口把整个网站开起来。数据都放在仓库目录下的 `data/` 里，不另外装数据库程序；关掉再开，数据还在。

出错时回 `{"error": {"message": "…"}}`，状态码：没登录 401，没有权限 403，找不到 404，和现在的情况冲突 409，填得不对 422。

## 人

角色三种：`admin`（管理员）、`member`（成员）、`guest`（访客，能看、能留言，也能改和删自己的留言；别的都不能建、改、删）。

- `POST /api/signup`，`{name, email, password, invite}`：回 201 `{user: {id, name, email, role}, token}`。第一个注册的人不用邀请码，是管理员；后面的人都要有没用过的邀请码，角色照邀请码，没有就 403。名字和邮箱都不能重复（409）。密码至少 8 位。
- `POST /api/login`，`{email, password}`：回 200，样子和注册一样。不对回 401。
- `POST /api/logout`：回 204，这个 token 从此不能用。
- `GET /api/me`：回 `{user}`。
- `POST /api/invites`，`{role}`（`member` 或 `guest`）：只有管理员能用，回 201 `{invite: {code, role}}`。一个码只能用一次。
- `GET /api/members`：回 `{members: [user]}`。
- `PATCH /api/members/:id`，`{role}`：只有管理员能用，回 `{user}`。
- `DELETE /api/members/:id`：只有管理员能用，回 204。被移出的人马上登录不了、手上的 token 也不能用，交给他的任务变成没人负责；他写过的留言还在。
- 最后一个管理员不能被降级或移出（409）。

## 项目

- `POST /api/projects`，`{key, name}`：回 201 `{project: {key, name, archived}}`。`key` 是 2 到 6 个大写字母，不能重复（409）。
- `GET /api/projects`：回 `{projects}`。`GET /api/projects/:key`：回 `{project}`。
- `PATCH /api/projects/:key`，`{name, archived}`：回 `{project}`。收起来（`archived: true`）以后还能看，但里面的任务和留言都不能再写（409），放回来就又能写。
- 访客能看到所有项目。

## 任务

任务的样子：

```json
{
  "id": "WEB-1", "title": "…", "body": "", "status": "todo", "assignee": null,
  "due": null, "priority": "normal", "labels": [], "blockedBy": [], "parent": null,
  "version": 1, "createdAt": "…", "updatedAt": "…"
}
```

- `POST /api/projects/:key/tasks`，除了 `title` 别的都可以不给：回 201 `{task}`。编号在每个项目里从 1 往上数，删掉的编号不再用。
- `assignee` 是人的 `id`；`due` 是 `YYYY-MM-DD`；`priority` 是 `low`、`normal`、`high`；`status` 是 `todo`、`doing`、`review`、`done`。填了不认识的值、不存在的人、不存在的日子，回 422。
- `GET /api/tasks/:id`：回 `{task}`。
- `PATCH /api/tasks/:id`：只给要改的几项，外加手上那一版的 `version`。回 `{task}`，`version` 加一。`version` 不是最新的就回 409，什么都不改，并带上 `{task}` 现在的样子。没给 `version` 回 422。
- `DELETE /api/tasks/:id`：回 204，删了就是删了，找不回来。
- `blockedBy` 是要等的任务编号。等的还没做完，自己不能改成 `done`（409）。绕成一圈、等自己、等不存在的，回 422。只能等同一个项目里的。
- `parent` 是上一层任务的编号，只能有两层，第三层回 422。下面还有没做完的，上一层不能改成 `done`（409）。
- `GET /api/projects/:key/tasks`：回 `{tasks, total, next}`。能用 `status`、`assignee`、`label`、`priority`、`dueBefore`（早于这一天）筛，几个一起给就是都要满足；`sort` 是 `created`（默认，先建的在前）、`due`（早的在前，没有日子的在最后）、`priority`（高的在前）；`limit` 默认 50、最多 200；后面还有就给 `next`，下一次用 `cursor` 带回来，没有了是 `null`。`total` 是筛完一共多少，不是这一页多少。

## 留言

- `POST /api/tasks/:id/comments`，`{body}`：回 201 `{comment: {id, body, author: {id, name}, createdAt, editedAt}}`。空的回 422。
- `GET /api/tasks/:id/comments`：回 `{comments}`，先写的在前。
- `PATCH /api/comments/:id`，`{body}`：只有写的人能改，访客也能改自己写的，改过以后 `editedAt` 不是空。
- `DELETE /api/comments/:id`：写的人和管理员能删，访客也能删自己写的，回 204。

## 提醒

- `GET /api/notifications`：回 `{notifications: [{id, kind, task, by, read, createdAt}], unread}`，新的在前。`task` 是任务编号，`by` 是那个人的名字。
- `kind` 有三种：`assigned`（任务交给了你）、`mentioned`（留言里写了 `@你的名字`）、`unblocked`（你负责的任务，等的全做完了）。
- 自己做的事不提醒自己。同一条留言提到同一个人几次，也只提醒一次。
- `POST /api/notifications/read`，`{ids}`，不给 `ids` 就是全部：回 204。只能动自己的。

## 找东西

- `GET /api/search?q=`：在任务的标题、内容和留言里找，回 `{results: [{task, title, where}]}`，`where` 是 `title`、`body` 或 `comment`。一个任务只出现一次。不分大小写，中文也要能找到。`q` 是空的回 422。

## 经过

- `GET /api/projects/:key/activity`：回 `{activity: [{at, by, task, what, field, from, to}]}`，新的在前。`what` 是 `created`、`changed`、`commented`、`deleted`；`changed` 每改一项记一条，`field` 是改的哪一项，`from`、`to` 是前后的值。没真的变的不记。

## 附件

- `POST /api/tasks/:id/attachments?name=文件名`，正文就是文件本身：回 201 `{attachment: {id, name, size}}`。超过 5 MB 回 413。
- `GET /api/tasks/:id/attachments`：回 `{attachments}`。
- `GET /api/attachments/:id`：下载，一个字节都不能差，要登录。响应头 `content-disposition` 必须是 `attachment`，免得别人传的网页在浏览器里跑起来。

## 导出和导入

- `GET /api/projects/:key/export.csv`：第一行是 `id,title,status,assignee,due,priority,labels`；`assignee` 写邮箱；几个标签用 `;` 隔开。标题里的逗号、引号、换行都要照 CSV 的规矩写。
- `POST /api/projects/:key/import.csv`，正文是 CSV，列和导出一样，`id` 那列不看、重新编号：回 200 `{created, errors: [{line, message}]}`。对的行照进，不对的行不进、写明第几行（表头算第 1 行）和为什么。

## 数字

- `GET /api/projects/:key/stats`：回 `{byStatus: {todo, doing, review, done}, overdue, byAssignee: [{id, name, open}]}`。`overdue` 是过了日子还没做完的；`open` 是还没做完的件数。

## 通知别的系统

- `PUT /api/settings/webhook`，`{url}`：只有管理员能用，回 200 `{url}`。给空的就是关掉。网站装在自己的机器上，地址可以是本机或内网的。
- 任务改成 `done` 时，往这个地址 `POST` `{"event": "task.done", "task": {…}}`，请求头 `X-Event-Id` 每件事一个。
- 对方没回 2xx、连不上，都要接着重试，至少试 10 分钟，重试时 `X-Event-Id` 不变，前几次隔几秒就试。对方坏了，网站自己不能跟着慢。
- `GET /api/settings/webhook/deliveries`：只有管理员能用，回 `{deliveries: [{id, status, attempts}]}`，`status` 是 `sent` 或 `waiting`。

## 马上看到

- `GET /api/events?token=<token>`：一直开着的 SSE（服务器主动推的事件流）。任务有变动就推一行 `data: {"task": "WEB-1", "what": "changed"}`，`what` 和“经过”里的一样。

## 网页

- `/` 打开就是网站：能注册、登录，看项目、看板（四列，按状态分）、任务页（改任务、留言、附件）、提醒和找东西。手机上也能用。
