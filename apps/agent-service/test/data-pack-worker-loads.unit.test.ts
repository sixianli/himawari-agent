import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPOSITORY = fileURLToPath(new URL("../../../", import.meta.url));
const WORKSPACE_SCOPE = "@himawari-agent/";
const LOADS = /^[ \t]*(?:import|export)(?!\s+type\b)\b(?:[^;"]*?\bfrom)?\s*"([^"]+)"/gmu;

function workspaceFile(specifier: string): string {
  const [name = "", ...rest] = specifier.slice(WORKSPACE_SCOPE.length).split("/");
  const root = path.join(REPOSITORY, "packages", name);
  const { exports } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
    readonly exports: Readonly<Record<string, string>>;
  };
  const target = exports[rest.length === 0 ? "." : `./${rest.join("/")}`];
  if (!target) throw new Error(`没有这个入口：${specifier}`);
  return path.join(root, target);
}

function packagesLoadedBy(entry: string): ReadonlyMap<string, string> {
  const loaded = new Map<string, string>();
  const seen = new Set<string>();
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, specifier = ""] of readFileSync(file, "utf8").matchAll(LOADS)) {
      if (specifier.startsWith("node:")) continue;
      if (specifier.startsWith(WORKSPACE_SCOPE)) queue.push(workspaceFile(specifier));
      else if (specifier.startsWith(".")) {
        const written = path.resolve(path.dirname(file), specifier);
        queue.push(existsSync(written) ? written : written.replace(/\.js$/u, ".ts"));
      } else if (!loaded.has(specifier)) loaded.set(specifier, path.relative(REPOSITORY, file));
    }
  }
  return loaded;
}

const source = (name: string) => path.join(REPOSITORY, "apps/agent-service/src", name);

describe("导出包的后台线程", () => {
  it("[I-261216-2qxj] 不装整套 Pi，不然每次导出光启动就多等一秒多", () => {
    const loaded = packagesLoadedBy(source("data-pack/data-pack-worker.ts"));
    expect(loaded.has("better-sqlite3")).toBe(true);
    expect([...loaded].filter(([name]) => name.startsWith("@earendil-works/"))).toEqual([]);
  });

  it("量法认得出 Pi：开技能的那个文件是装 Pi 的，所以留在主进程里", () => {
    const loaded = packagesLoadedBy(source("data-pack/open-skill.ts"));
    expect(loaded.has("@earendil-works/pi-coding-agent")).toBe(true);
  });
});
