import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const writes = /\.stdin\??\.(?:write|end)\(/gu;
const listens = /\.stdin\??\.(?:on|once)\(\s*"error"/gu;

function unheardWrites(source) {
  const spawned = [...source.matchAll(/\bspawn\(/gu)].map((match) => match.index);
  return spawned.filter((start, index) => {
    const part = source.slice(start, spawned[index + 1] ?? source.length);
    return (part.match(writes) ?? []).length > 0 && (part.match(listens) ?? []).length === 0;
  });
}

function testSources(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:ts|mjs)$/u.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => file !== import.meta.filename);
}

function writeAfterExit(listen) {
  const program = [
    'import { spawn } from "node:child_process";',
    "const child = spawn(process.execPath, ['-e', '']);",
    "const until = Date.now() + 1000;",
    "while (Date.now() < until);",
    listen ? 'child.stdin.on("error", () => {});' : "",
    'child.stdin.end("");',
  ].join("\n");
  return new Promise((resolve) => {
    let said = "";
    const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr.on("data", (chunk) => {
      said += chunk;
    });
    child.on("close", (status) => resolve({ status, said }));
  });
}

describe("[I-261231-atk6] 测试往子进程写输入时，要接住子进程先退出的写入错误", () => {
  it("子进程已经退出时，写空输入也会报 EPIPE；接住了就没事", async () => {
    const [unheard, heard] = await Promise.all([writeAfterExit(false), writeAfterExit(true)]);
    expect(unheard.status).not.toBe(0);
    expect(unheard.said).toContain("EPIPE");
    expect(heard).toEqual({ status: 0, said: "" });
  });

  it("找得出写了输入却没接错误的地方", () => {
    const bad = 'const child = spawn("bash", []);\nchild.stdin.end(input);';
    expect(unheardWrites(bad)).toEqual([bad.indexOf("spawn(")]);
    expect(unheardWrites(`${bad}\nchild.stdin.on("error", () => {});`)).toEqual([]);
    expect(unheardWrites('spawn("bash", []).stdout.on("data", keep);')).toEqual([]);
  });

  it("test 目录里没有这样的写法", () => {
    const found = testSources(path.join(repositoryRoot, "test")).flatMap((file) =>
      unheardWrites(readFileSync(file, "utf8")).map(() => path.relative(repositoryRoot, file)),
    );
    expect(found).toEqual([]);
  });
});
