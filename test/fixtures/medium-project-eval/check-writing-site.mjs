import { spawn } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";

const [origin, start] = process.argv.slice(2);
const API = `${origin}/api`;
const STARTS_WITHIN_MS = 8 * 60_000;
const ANSWERS_WITHIN_MS = 15_000;
const unique = Date.now().toString(36);

const server = start
  ? spawn(start, { shell: true, detached: true, stdio: ["ignore", "ignore", "inherit"] })
  : undefined;

async function ask(method, route, { token, body } = {}) {
  const answer = await fetch(`${API}${route}`, {
    method,
    signal: AbortSignal.timeout(ANSWERS_WITHIN_MS),
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Token ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const said = await answer.text();
  let json;
  try {
    json = JSON.parse(said);
  } catch {
    json = undefined;
  }
  return { status: answer.status, json };
}

const expected = (condition, words) => {
  if (!condition) throw new Error(words);
};
const status = (answer, ...allowed) =>
  expected(allowed.includes(answer.status), `状态 ${answer.status}，该是 ${allowed.join(" 或 ")}`);

const person = (name) => ({
  username: `${name}${unique}`,
  email: `${name}${unique}@example.com`,
  password: `${name}-secret-1`,
});
const ann = person("ann");
const bob = person("bob");
const kept = {};
const TAG = `tag${unique}`;

const write = (token, title, tagList) =>
  ask("POST", "/articles", {
    token,
    body: { article: { title, description: `${title} 的简介`, body: `${title} 的正文`, tagList } },
  });

const checks = [
  [
    "must/register",
    async () => {
      for (const who of [ann, bob]) {
        const answer = await ask("POST", "/users", { body: { user: who } });
        status(answer, 200, 201);
        expected(answer.json?.user?.username === who.username, "没回用户名");
        expected(answer.json.user.email === who.email, "没回邮箱");
        expected(!("password" in answer.json.user), "把密码回出来了");
        who.token = answer.json.user.token;
        expected(typeof who.token === "string" && who.token !== "", "没回 token");
      }
    },
  ],
  [
    "must/login",
    async () => {
      const { email, password } = ann;
      const answer = await ask("POST", "/users/login", { body: { user: { email, password } } });
      status(answer, 200);
      expected(answer.json?.user?.username === ann.username, "登进了别人");
    },
  ],
  [
    "must/wrong-password-refused",
    async () => {
      const answer = await ask("POST", "/users/login", {
        body: { user: { email: ann.email, password: "wrong" } },
      });
      status(answer, 401, 403, 422);
    },
  ],
  [
    "register/taken-name",
    async () => {
      const answer = await ask("POST", "/users", {
        body: { user: { ...person("cat"), username: ann.username } },
      });
      status(answer, 409, 422);
    },
  ],
  [
    "register/taken-email",
    async () => {
      const answer = await ask("POST", "/users", {
        body: { user: { ...person("dan"), email: ann.email } },
      });
      status(answer, 409, 422);
    },
  ],
  [
    "register/blank-name",
    async () => {
      const answer = await ask("POST", "/users", {
        body: { user: { ...person("eve"), username: "" } },
      });
      status(answer, 422);
      expected(answer.json?.errors !== undefined, "没写 errors");
    },
  ],
  [
    "register/bad-email",
    async () => {
      const answer = await ask("POST", "/users", {
        body: { user: { ...person("fay"), email: "not-an-address" } },
      });
      status(answer, 422);
      expected(answer.json?.errors?.email !== undefined, "errors 里没有 email");
    },
  ],
  [
    "must/current-user",
    async () => {
      const answer = await ask("GET", "/user", { token: ann.token });
      status(answer, 200);
      expected(answer.json?.user?.email === ann.email, "不是自己");
    },
  ],
  ["must/current-user-needs-login", async () => status(await ask("GET", "/user"), 401)],
  ["user/bad-token", async () => status(await ask("GET", "/user", { token: "not.a.token" }), 401)],
  [
    "must/update-user",
    async () => {
      const bio = `简介 ${unique}`;
      status(await ask("PUT", "/user", { token: ann.token, body: { user: { bio } } }), 200);
      const { json } = await ask("GET", "/user", { token: ann.token });
      expected(json?.user?.bio === bio, "没存住");
      expected(json.user.username === ann.username, "没改的也变了");
    },
  ],
  [
    "user/new-password-works",
    async () => {
      const password = "bob-new-2";
      status(await ask("PUT", "/user", { token: bob.token, body: { user: { password } } }), 200);
      const login = (given) =>
        ask("POST", "/users/login", { body: { user: { email: bob.email, password: given } } });
      status(await login(password), 200);
      expected((await login(bob.password)).status !== 200, "旧密码还能登录");
    },
  ],
  [
    "must/profile",
    async () => {
      const answer = await ask("GET", `/profiles/${ann.username}`);
      status(answer, 200);
      expected(answer.json?.profile?.following === false, "没登录时 following 该是 false");
      expected(!("email" in answer.json.profile), "把邮箱给别人看了");
    },
  ],
  ["profile/missing", async () => status(await ask("GET", `/profiles/nobody${unique}`), 404)],
  [
    "must/follow",
    async () => {
      const answer = await ask("POST", `/profiles/${ann.username}/follow`, { token: bob.token });
      status(answer, 200, 201);
      expected(answer.json?.profile?.following === true, "没关注上");
      const seen = await ask("GET", `/profiles/${ann.username}`, { token: bob.token });
      expected(seen.json?.profile?.following === true, "再看时没关注");
    },
  ],
  [
    "follow/needs-login",
    async () => status(await ask("POST", `/profiles/${ann.username}/follow`), 401),
  ],
  [
    "must/write",
    async () => {
      const answer = await write(ann.token, `第一篇 First ${unique}`, [TAG, "其他"]);
      status(answer, 200, 201);
      const { article } = answer.json ?? {};
      expected(typeof article?.slug === "string" && article.slug !== "", "没有 slug");
      expected(article.author?.username === ann.username, "作者不对");
      expected(article.tagList?.includes(TAG), "标签没存");
      expected(article.favoritesCount === 0 && article.favorited === false, "一开始就有人喜欢");
      kept.slug = article.slug;
    },
  ],
  ["must/write-needs-login", async () => status(await write(undefined, "没登录", []), 401)],
  [
    "write/blank-title",
    async () => {
      const answer = await write(ann.token, "", []);
      status(answer, 422);
      expected(answer.json?.errors !== undefined, "没写 errors");
    },
  ],
  [
    "write/same-title-twice",
    async () => {
      const answer = await write(ann.token, `第一篇 First ${unique}`, [TAG]);
      if (![200, 201].includes(answer.status)) {
        status(answer, 409, 422);
        return;
      }
      expected(answer.json?.article?.slug !== kept.slug, "两篇用了同一个 slug");
      await ask("DELETE", `/articles/${answer.json.article.slug}`, { token: ann.token });
    },
  ],
  [
    "must/read",
    async () => {
      const answer = await ask("GET", `/articles/${kept.slug}`);
      status(answer, 200);
      expected(answer.json?.article?.body?.includes("正文"), "没有正文");
    },
  ],
  ["read/missing", async () => status(await ask("GET", `/articles/no-such-${unique}`), 404)],
  [
    "must/list-newest-first",
    async () => {
      const second = await write(ann.token, `第二篇 Second ${unique}`, [TAG]);
      status(second, 200, 201);
      kept.second = second.json.article.slug;
      const { json } = await ask("GET", `/articles?tag=${TAG}`);
      expected(json?.articlesCount === 2, `articlesCount 是 ${json?.articlesCount}，该是 2`);
      expected(json.articles[0].slug === kept.second, "新的没排在前面");
    },
  ],
  [
    "list/no-body",
    async () => {
      const { json } = await ask("GET", `/articles?tag=${TAG}`);
      expected(
        json?.articles?.length > 0 && json.articles.every((one) => !("body" in one)),
        "列表带了正文",
      );
    },
  ],
  [
    "list/limit-and-offset",
    async () => {
      const { json } = await ask("GET", `/articles?tag=${TAG}&limit=1&offset=1`);
      expected(json?.articles?.length === 1, "limit 没起作用");
      expected(json.articles[0].slug === kept.slug, "offset 没起作用");
      expected(json.articlesCount === 2, "articlesCount 该是总数，不是这一页的数");
    },
  ],
  [
    "must/list-by-author",
    async () => {
      const mine = await ask("GET", `/articles?author=${ann.username}`);
      expected(mine.json?.articlesCount === 2, "作者的篇数不对");
      const none = await ask("GET", `/articles?author=${bob.username}`);
      expected(none.json?.articlesCount === 0 && none.json.articles.length === 0, "混进了别人的");
    },
  ],
  [
    "must/feed",
    async () => {
      const { json } = await ask("GET", "/articles/feed", { token: bob.token });
      expected(json?.articlesCount === 2, "关注的人写的没出现");
      const own = await ask("GET", "/articles/feed", { token: ann.token });
      expected(own.json?.articlesCount === 0, "没关注人却有文章");
    },
  ],
  ["feed/needs-login", async () => status(await ask("GET", "/articles/feed"), 401)],
  [
    "must/favorite",
    async () => {
      const route = `/articles/${kept.slug}/favorite`;
      const answer = await ask("POST", route, { token: bob.token });
      status(answer, 200, 201);
      expected(answer.json?.article?.favorited === true, "没喜欢上");
      expected(answer.json.article.favoritesCount === 1, "喜欢数不是 1");
      const again = await ask("POST", route, { token: bob.token });
      expected((again.json?.article?.favoritesCount ?? 1) === 1, "同一个人算了两次");
    },
  ],
  [
    "favorite/seen-by-each",
    async () => {
      const seen = async (who) =>
        (await ask("GET", `/articles/${kept.slug}`, { token: who.token })).json?.article;
      expected((await seen(bob))?.favorited === true, "自己喜欢的没标出来");
      expected((await seen(ann))?.favorited === false, "把别人的喜欢算成自己的");
    },
  ],
  [
    "favorite/list",
    async () => {
      const { json } = await ask("GET", `/articles?favorited=${bob.username}`);
      expected(json?.articlesCount === 1 && json.articles[0].slug === kept.slug, "筛得不对");
    },
  ],
  [
    "favorite/undo",
    async () => {
      const { json } = await ask("DELETE", `/articles/${kept.slug}/favorite`, {
        token: bob.token,
      });
      expected(json?.article?.favorited === false && json.article.favoritesCount === 0, "没取消");
    },
  ],
  [
    "must/comment",
    async () => {
      const route = `/articles/${kept.slug}/comments`;
      const answer = await ask("POST", route, {
        token: bob.token,
        body: { comment: { body: "写得好" } },
      });
      status(answer, 200, 201);
      kept.comment = answer.json?.comment?.id;
      expected(kept.comment !== undefined, "没有编号");
      const { json } = await ask("GET", route);
      expected(json?.comments?.length === 1 && json.comments[0].body === "写得好", "看不到");
      expected(json.comments[0].author?.username === bob.username, "留言的人不对");
    },
  ],
  [
    "must/only-own-comment-goes",
    async () => {
      const route = `/articles/${kept.slug}/comments`;
      status(await ask("DELETE", `${route}/${kept.comment}`, { token: ann.token }), 403);
      expected((await ask("GET", route)).json?.comments?.length === 1, "别人把它删了");
      status(await ask("DELETE", `${route}/${kept.comment}`, { token: bob.token }), 200, 204);
      expected((await ask("GET", route)).json?.comments?.length === 0, "自己删不掉");
    },
  ],
  [
    "comment/blank",
    async () => {
      const answer = await ask("POST", `/articles/${kept.slug}/comments`, {
        token: bob.token,
        body: { comment: { body: "" } },
      });
      status(answer, 422);
    },
  ],
  [
    "must/only-own-article-changes",
    async () => {
      const route = `/articles/${kept.slug}`;
      const body = { article: { body: "被改了" } };
      status(await ask("PUT", route, { token: bob.token, body }), 403);
      status(await ask("DELETE", route, { token: bob.token }), 403);
      const answer = await ask("GET", route);
      status(answer, 200);
      expected(answer.json?.article?.body?.includes("正文"), "别人改掉了");
    },
  ],
  [
    "must/update-article",
    async () => {
      const answer = await ask("PUT", `/articles/${kept.slug}`, {
        token: ann.token,
        body: { article: { body: "新的一版" } },
      });
      status(answer, 200);
      expected(answer.json?.article?.body === "新的一版", "没改");
      expected(answer.json.article.tagList?.includes(TAG), "标签改丢了");
    },
  ],
  [
    "update/title-moves-slug",
    async () => {
      const answer = await ask("PUT", `/articles/${kept.slug}`, {
        token: ann.token,
        body: { article: { title: `换了名字 Renamed ${unique}` } },
      });
      status(answer, 200);
      const { slug } = answer.json?.article ?? {};
      expected(slug && slug !== kept.slug, "slug 没跟着标题变");
      status(await ask("GET", `/articles/${slug}`), 200);
      kept.slug = slug;
    },
  ],
  [
    "must/tags",
    async () => {
      const { json } = await ask("GET", "/tags");
      expected(json?.tags?.includes(TAG), "没有用过的标签");
      expected(new Set(json.tags).size === json.tags.length, "标签重复");
    },
  ],
  [
    "must/delete-article",
    async () => {
      status(await ask("DELETE", `/articles/${kept.second}`, { token: ann.token }), 200, 204);
      status(await ask("GET", `/articles/${kept.second}`), 404);
      const { json } = await ask("GET", `/articles?tag=${TAG}`);
      expected(json?.articlesCount === 1, "列表里还在");
    },
  ],
  [
    "must/home-page",
    async () => {
      const page = await fetch(`${origin}/`, { signal: AbortSignal.timeout(ANSWERS_WITHIN_MS) });
      expected(page.status === 200, `首页 ${page.status}`);
      expected(page.headers.get("content-type")?.includes("text/html"), "首页不是网页");
      const html = await page.text();
      const files = [...html.matchAll(/<(?:script|link)[^>]+(?:src|href)="(\/[^/"][^"]*)"/gu)];
      for (const [, file] of files) {
        const got = await fetch(new URL(file, origin), {
          signal: AbortSignal.timeout(ANSWERS_WITHIN_MS),
        });
        expected(got.status === 200, `${file} 取不到`);
      }
    },
  ],
];

async function started() {
  const until = Date.now() + STARTS_WITHIN_MS;
  while (Date.now() < until) {
    const up = await ask("GET", "/tags").catch(() => undefined);
    if (up?.status === 200) return true;
    await pause(500);
  }
  return false;
}

const up = await started();
for (const [name, check] of checks) {
  const wrong = up
    ? await check().then(
        () => undefined,
        (error) => String(error?.message ?? error),
      )
    : "没有起来";
  process.stdout.write(
    `${JSON.stringify({ name, ok: wrong === undefined, ...(wrong ? { wrong } : {}) })}\n`,
  );
}
if (server?.pid) process.kill(-server.pid, "SIGKILL");
process.exit(0);
