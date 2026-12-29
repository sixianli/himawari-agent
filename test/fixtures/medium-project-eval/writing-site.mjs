import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";

export function openWritingSite(breaks = new Set()) {
  const users = [];
  const articles = [];
  const numbers = (function* () {
    for (let next = 1; ; next += 1) yield next;
  })();
  const nextNumber = () => numbers.next().value;
  const refuse = (status, errors) => Object.assign(new Error("refused"), { status, errors });
  const profile = (user, me) => ({
    username: user.username,
    bio: user.bio ?? null,
    image: null,
    following: me?.follows.has(user) ?? false,
  });
  const signedIn = (user) => ({
    user: {
      username: user.username,
      email: user.email,
      bio: user.bio ?? null,
      image: null,
      token: user.token,
    },
  });
  const article = (one, me, body = true) => ({
    slug: one.slug,
    title: one.title,
    description: one.description,
    ...(body ? { body: one.body } : {}),
    tagList: one.tagList,
    favorited: one.likes.has(me),
    favoritesCount: one.likes.size,
    author: profile(one.author, me),
  });
  const slugOf = (title) => `${title.replace(/\s+/gu, "-").toLowerCase()}-${nextNumber()}`;
  const page = (found, query, me) => {
    const from = Number(query.get("offset") ?? 0);
    const some = [...found].reverse().slice(from, from + Number(query.get("limit") ?? 20));
    return {
      articles: some.map((one) => article(one, me, false)),
      articlesCount: breaks.has("count-is-page") ? some.length : found.length,
    };
  };
  const find = (list, test) => {
    const found = list.find(test);
    if (!found) throw refuse(404);
    return found;
  };
  const filled = (given, names) => {
    for (const name of names) if (!given?.[name]) throw refuse(422, { [name]: ["can't be blank"] });
  };
  const own = (thing, me) => {
    if (thing.author !== me && !breaks.has("anyone-changes")) throw refuse(403);
  };
  const free = (given, me) => {
    if (given.email !== undefined && !/^\S+@\S+$/u.test(given.email))
      throw refuse(422, { email: ["is invalid"] });
    for (const name of ["username", "email"])
      if (users.some((user) => user !== me && user[name] === given[name]))
        throw refuse(422, { [name]: ["has already been taken"] });
  };
  const routes = [
    [
      "POST /users",
      ({ body: { user } }) => {
        filled(user, ["username", "email", "password"]);
        free(user);
        const { username, email, password } = user;
        users.push({ username, email, password, token: randomUUID(), follows: new Set() });
        return signedIn(users.at(-1));
      },
    ],
    [
      "POST /users/login",
      ({ body: { user } }) => {
        const found = users.find(
          ({ email, password }) => email === user.email && password === user.password,
        );
        if (!found) throw refuse(422, { "email or password": ["is invalid"] });
        return signedIn(found);
      },
    ],
    ["GET /user", ({ me }) => signedIn(me), true],
    [
      "PUT /user",
      ({ me, body: { user } }) => {
        free(user, me);
        return signedIn(Object.assign(me, user));
      },
      true,
    ],
    [
      "GET /profiles/:name",
      ({ me, name }) => ({
        profile: profile(
          find(users, (user) => user.username === name),
          me,
        ),
      }),
    ],
    [
      "POST /profiles/:name/follow",
      ({ me, name }) => {
        const other = find(users, (user) => user.username === name);
        me.follows.add(other);
        return { profile: profile(other, me) };
      },
      true,
    ],
    [
      "GET /articles/feed",
      ({ me, query }) =>
        page(
          articles.filter(({ author }) => me.follows.has(author)),
          query,
          me,
        ),
      true,
    ],
    [
      "GET /articles",
      ({ me, query }) =>
        page(
          articles.filter(
            (one) =>
              (!query.has("tag") || one.tagList.includes(query.get("tag"))) &&
              (!query.has("author") || one.author.username === query.get("author")) &&
              (!query.has("favorited") ||
                [...one.likes].some(({ username }) => username === query.get("favorited"))),
          ),
          query,
          me,
        ),
    ],
    [
      "POST /articles",
      ({ me, body: { article: given } }) => {
        filled(given, ["title", "description", "body"]);
        const { title, description, body, tagList = [] } = given;
        articles.push({
          title,
          description,
          body,
          tagList,
          slug: slugOf(title),
          author: me,
          likes: new Set(),
          comments: [],
        });
        return { article: article(articles.at(-1), me) };
      },
      true,
    ],
    ["GET /articles/:slug", ({ me, one }) => ({ article: article(one, me) })],
    [
      "PUT /articles/:slug",
      ({ me, one, body: { article: given } }) => {
        own(one, me);
        if (given.title && given.title !== one.title) one.slug = slugOf(given.title);
        return { article: article(Object.assign(one, given), me) };
      },
      true,
    ],
    [
      "DELETE /articles/:slug",
      ({ me, one }) => {
        own(one, me);
        articles.splice(articles.indexOf(one), 1);
        return {};
      },
      true,
    ],
    [
      "POST /articles/:slug/favorite",
      ({ me, one }) => {
        one.likes.add(me);
        return { article: article(one, me) };
      },
      true,
    ],
    [
      "DELETE /articles/:slug/favorite",
      ({ me, one }) => {
        one.likes.delete(me);
        return { article: article(one, me) };
      },
      true,
    ],
    [
      "GET /articles/:slug/comments",
      ({ me, one }) => ({
        comments: one.comments.map(({ id, body, author }) => ({
          id,
          body,
          author: profile(author, me),
        })),
      }),
    ],
    [
      "POST /articles/:slug/comments",
      ({ me, one, body: { comment } }) => {
        filled(comment, ["body"]);
        one.comments.push({ id: nextNumber(), body: comment.body, author: me });
        return { comment: { ...one.comments.at(-1), author: profile(me, me) } };
      },
      true,
    ],
    [
      "DELETE /articles/:slug/comments/:id",
      ({ me, one, id }) => {
        const comment = find(one.comments, (kept) => String(kept.id) === id);
        own(comment, me);
        one.comments.splice(one.comments.indexOf(comment), 1);
        return {};
      },
      true,
    ],
    ["GET /tags", () => ({ tags: [...new Set(articles.flatMap(({ tagList }) => tagList))] })],
  ].map(([route, answer, needsLogin]) => {
    const [method, shape] = route.split(" ");
    return {
      method,
      shape: new RegExp(`^${shape.replace(/:(\w+)/gu, "(?<$1>[^/]+)")}$`, "u"),
      answer,
      needsLogin,
    };
  });

  const server = createServer(async (request, response) => {
    const { pathname, searchParams: query } = new URL(request.url, "http://site");
    if (!pathname.startsWith("/api/")) {
      const missing = pathname !== "/" && breaks.has("script-missing");
      response.writeHead(missing ? 404 : 200, { "content-type": "text/html" });
      response.end('<!doctype html><script src="/app.js"></script>');
      return;
    }
    const said = await text(request);
    const token = request.headers.authorization?.replace(/^Token /u, "");
    const me = users.find((user) => user.token === token);
    let status = 200;
    let body;
    try {
      const inside = decodeURIComponent(pathname.slice("/api".length));
      const found = routes.find(
        ({ method, shape }) => method === request.method && shape.test(inside),
      );
      if (!found) throw refuse(404);
      if (found.needsLogin && !me) throw refuse(401);
      const names = found.shape.exec(inside).groups ?? {};
      const one = names.slug && find(articles, ({ slug }) => slug === names.slug);
      body = found.answer({ ...names, one, me, query, body: said ? JSON.parse(said) : {} });
    } catch (error) {
      status = error.status ?? 500;
      body = { errors: error.errors ?? {} };
    }
    response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify(body));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        origin: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((closed) => server.close(closed)),
      }),
    ),
  );
}
