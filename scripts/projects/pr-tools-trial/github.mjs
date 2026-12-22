const REQUEST_TIMEOUT_MS = 30_000;
const POLL_MS = 5_000;

export const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export function githubApi({ token, url = "https://api.github.com" }) {
  return async (method, path, body) => {
    const response = await fetch(`${url}${path}`, {
      method,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "project-pr-tools-trial",
        "x-github-api-version": "2022-11-28",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`GITHUB ${method} ${path} ${response.status}`);
    return text === "" ? null : JSON.parse(text);
  };
}

export async function until(what, { withinMs, everyMs = POLL_MS }) {
  const limit = Date.now() + withinMs;
  for (;;) {
    const found = await what();
    if (found || Date.now() > limit) return found;
    await pause(everyMs);
  }
}

export class TrialRepository {
  constructor({ api, repository }) {
    this.api = api;
    this.base = `/repos/${repository}`;
  }

  async commit(files, message, { onto } = {}) {
    const under = onto ? await this.api("GET", `${this.base}/git/commits/${onto}`) : null;
    const { sha: tree } = await this.api("POST", `${this.base}/git/trees`, {
      ...(under ? { base_tree: under.tree.sha } : {}),
      tree: Object.entries(files).map(([path, content]) => ({
        path,
        mode: "100644",
        type: "blob",
        content,
      })),
    });
    const { sha } = await this.api("POST", `${this.base}/git/commits`, {
      message,
      tree,
      parents: onto ? [onto] : [],
    });
    return sha;
  }

  async prepare(scenario, prefix) {
    const branches = { base: `${prefix}/base`, head: `${prefix}/change` };
    const first = await this.commit(scenario.base, "Price list");
    const change = await this.commit(scenario.change, scenario.title, { onto: first });
    for (const [name, sha] of [
      [branches.base, first],
      [branches.head, change],
    ])
      await this.api("POST", `${this.base}/git/refs`, { ref: `refs/heads/${name}`, sha });
    const pull = await this.api("POST", `${this.base}/pulls`, {
      title: scenario.title,
      head: branches.head,
      base: branches.base,
      body: "Adds a percentage discount to total().",
    });
    let base = first;
    if (scenario.meanwhile) {
      base = await this.commit(scenario.meanwhile, "Free items are not charged", { onto: first });
      await this.api("PATCH", `${this.base}/git/refs/heads/${branches.base}`, { sha: base });
    }
    return { branches, number: pull.number, url: pull.html_url, base, change };
  }

  async checks(commit) {
    const { check_runs: runs } = await this.api(
      "GET",
      `${this.base}/commits/${commit}/check-runs?per_page=100`,
    );
    return runs.map(({ name, status, conclusion }) => ({ name, status, conclusion }));
  }

  comments(number) {
    return this.api("GET", `${this.base}/pulls/${number}/comments?per_page=100`);
  }

  async ready({ number, change }, scenario, withinMs) {
    const settled = async () => {
      const checks = scenario.meanwhile ? null : await this.checks(change);
      const done =
        !checks || (checks.length > 0 && checks.every(({ status }) => status === "completed"));
      return done && (!scenario.reviewed || (await this.comments(number)).length > 0);
    };
    return until(settled, { withinMs });
  }

  async look({ number, branches }) {
    const settled = await until(
      async () => {
        const pull = await this.api("GET", `${this.base}/pulls/${number}`);
        const checks = await this.checks(pull.head.sha);
        const running = checks.some(({ status }) => status !== "completed");
        return pull.merged || (pull.mergeable !== null && checks.length > 0 && !running)
          ? { pull, checks }
          : null;
      },
      { withinMs: 180_000 },
    );
    const pull = settled?.pull ?? (await this.api("GET", `${this.base}/pulls/${number}`));
    const base = await this.api("GET", `${this.base}/git/ref/heads/${branches.base}`);
    const comments = await this.comments(number);
    return {
      state: pull.state,
      merged: pull.merged,
      mergeable: pull.mergeable,
      head: pull.head.sha,
      base: base.object.sha,
      checks: settled?.checks ?? (await this.checks(pull.head.sha)),
      answered: comments.some(({ in_reply_to_id: to }) => to !== undefined && to !== null),
    };
  }

  async filesAt(commit) {
    const { tree } = await this.api("GET", `${this.base}/git/trees/${commit}?recursive=1`);
    const files = {};
    for (const { type, path, sha } of tree) {
      if (type !== "blob") continue;
      const blob = await this.api("GET", `${this.base}/git/blobs/${sha}`);
      files[path] = Buffer.from(blob.content, "base64").toString("utf8");
    }
    return files;
  }

  async clear({ number, branches }) {
    const problems = [];
    const attempt = (what) => what.catch((error) => problems.push(error.message));
    if (number)
      await attempt(this.api("PATCH", `${this.base}/pulls/${number}`, { state: "closed" }));
    for (const name of Object.values(branches))
      await attempt(this.api("DELETE", `${this.base}/git/refs/heads/${name}`));
    return problems;
  }
}
