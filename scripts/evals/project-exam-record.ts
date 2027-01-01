import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import type { ExamGithub } from "../../test/fixtures/product-path-harness.ts";
import { projectProgress } from "./eval-projects.ts";
import type { ExamRepository } from "./project-github-exam.ts";
import { withoutRepositoryName } from "./whole-projects-github-score.mjs";

const NOTE_EVERY_MS = 5 * 60_000;
const PROJECT_TROUBLE = /"event":"(project\.[a-z0-9_]+)".*?"code":"([A-Z0-9_]+)"/u;

export function projectTroubles(logDirectory: string): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  if (!existsSync(logDirectory)) return counts;
  for (const name of readdirSync(logDirectory, { recursive: true, encoding: "utf8" })) {
    if (!name.endsWith(".log")) continue;
    for (const line of readFileSync(path.join(logDirectory, name), "utf8").split("\n")) {
      const [, event, code] = PROJECT_TROUBLE.exec(line) ?? [];
      if (event) counts[`${event} ${code}`] = (counts[`${event} ${code}`] ?? 0) + 1;
    }
  }
  return counts;
}

export function keepFiles(
  place: string,
  files: ReadonlyMap<string, Buffer>,
  repositoryName: string,
): void {
  for (const [name, content] of files) {
    const file = path.resolve(place, name);
    if (!file.startsWith(`${place}${path.sep}`)) throw new Error("EXAM_SITE_PATH_OUTSIDE");
    mkdirSync(path.dirname(file), { recursive: true });
    const text = content.toString("utf8");
    const plain = Buffer.from(text).equals(content);
    writeFileSync(file, plain ? withoutRepositoryName(text, repositoryName) : content);
  }
}

export function noteProgress(
  directory: string,
  id: string,
  repository: ExamRepository,
  spentUsd: () => number,
) {
  const startedAt = Date.now();
  let databasePath: string | undefined;
  const say = (words: string) => {
    const minutes = Math.round((Date.now() - startedAt) / 60_000);
    const line = withoutRepositoryName(`${id} 第 ${minutes} 分钟 ${words}`, repository.name);
    console.log(line);
    mkdirSync(directory, { recursive: true });
    appendFileSync(path.join(directory, "progress.txt"), `${line}\n`);
  };
  const timer = setInterval(() => {
    const pulls = repository.pulls.map(({ number, state }) => `${number} ${state}`).join("、");
    const now = databasePath && existsSync(databasePath) ? projectProgress(databasePath) : [];
    say(`$${spentUsd().toFixed(3)} PR：${pulls || "还没有"} ${now.join("；")}`);
  }, NOTE_EVERY_MS);
  return {
    say,
    from: (path: string) => {
      databasePath = path;
    },
    stop: () => clearInterval(timer),
  };
}

export async function openInterruptibleGithub(
  exam: ExamGithub,
  down: () => boolean,
): Promise<{ readonly exam: ExamGithub; close(): Promise<void> }> {
  const server = createServer(async (request, response) => {
    const asked = await buffer(request);
    if (down()) {
      response.writeHead(503, { "content-type": "application/json" });
      response.end('{"message":"Service Unavailable"}');
      return;
    }
    const { authorization = "", "content-type": type } = request.headers;
    const given = await fetch(`${exam.url}${request.url}`, {
      method: request.method ?? "GET",
      headers: { authorization, ...(type ? { "content-type": type } : {}) },
      ...(asked.length > 0 ? { body: new Uint8Array(asked) } : {}),
    }).catch(() => undefined);
    response.writeHead(given?.status ?? 502, { "content-type": "application/json" });
    response.end(given ? Buffer.from(await given.arrayBuffer()) : '{"message":"Bad Gateway"}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("EXAM_GITHUB_PROXY_PORT");
  return {
    exam: { ...exam, url: `http://127.0.0.1:${address.port}` },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
