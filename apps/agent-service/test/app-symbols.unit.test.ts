import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { appSymbolsReader, decodeSymbolTable } from "../src/developer-screens/app-symbols.js";
import type { StackFrame } from "../src/developer-screens/call-stack.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const fixtures = path.join(root, "test/fixtures/app-symbols");
const UUID = "1A2B3C4D-0000-4000-8000-00000000ABCD";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const DRIVER = `
import gzip, importlib.util, json, sys
spec = importlib.util.spec_from_file_location("app_symbols", sys.argv[1])
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
fixtures, out = sys.argv[2], sys.argv[3]
read = lambda name: open(f"{fixtures}/{name}").read()
pretty = {
    "main": "main",
    "$s8Himawari12BubbleLayoutV5placeyyF": "BubbleLayout.place(_:)",
    "$s8Himawari8ChatViewV10transcriptQrvg": "ChatView.transcript.getter",
}
found = tool.symbols(read("nm.txt"))
uuid = tool.uuids(read("uuid.txt"))["arm64"]
result = tool.table(uuid, "Himawari", tool.text_address(read("otool.txt")),
                    [(address, pretty[name]) for address, name in found], tool.line_rows(read("debug-line.txt")))
with gzip.open(f"{out}/{uuid}.json.gz", "wt") as handle:
    json.dump(result, handle)
picked = tool.samples(result, 6)
print(json.dumps({
    "uuid": uuid,
    "names": result["names"],
    "files": result["files"],
    "samples": [[address, *tool.lookup(result, address)] for address in picked],
    "dwarfdump": [list(tool.looked_up(read(name))) for name in ["lookup-function.txt", "lookup-plain.txt", "lookup-line-zero.txt"]],
}))
`;

async function built(): Promise<{
  dir: string;
  summary: {
    uuid: string;
    names: string[];
    files: string[];
    samples: [number, string, number][];
    dwarfdump: [string, number][];
  };
}> {
  const dir = await mkdtemp(path.join(tmpdir(), "himawari-app-symbols-"));
  directories.push(dir);
  const run = spawnSync(
    "python3",
    ["-I", "-c", DRIVER, path.join(root, "clients/apple/scripts/app-symbols.py"), fixtures, dir],
    { encoding: "utf8" },
  );
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  return { dir, summary: JSON.parse(run.stdout) };
}

const frame = (offset: number | null, top = false, uuid: string | null = UUID): StackFrame => ({
  binary: "Himawari",
  uuid,
  offset,
  top,
});

describe("app symbol tables from a TestFlight build", () => {
  it("turns the build's own frames into function names and file lines, one byte before each return address", async () => {
    const { dir, summary } = await built();
    expect({ uuid: summary.uuid, names: summary.names, files: summary.files }).toEqual({
      uuid: UUID,
      names: ["BubbleLayout.place(_:)", "ChatView.transcript.getter", "main"],
      files: ["", "Main.swift", "BubbleLayout.swift", "ChatView.swift"],
    });
    const resolve = await appSymbolsReader(dir)([UUID.toLowerCase()]);
    expect(resolve(frame(0x4014, true))).toEqual({
      name: "BubbleLayout.place(_:)",
      location: "BubbleLayout.swift:88",
    });
    expect(resolve(frame(0x4040, true))).toEqual({
      name: "BubbleLayout.place(_:)",
      location: "BubbleLayout.swift:90",
    });
    expect(resolve(frame(0x4040))).toEqual({
      name: "BubbleLayout.place(_:)",
      location: "BubbleLayout.swift:88",
    });
    expect(resolve(frame(0x4201))).toEqual({
      name: "ChatView.transcript.getter",
      location: "ChatView.swift:462",
    });
    expect(resolve(frame(0x3f10, true))).toEqual({ name: "main", location: "Main.swift:5" });
    expect(resolve(frame(0x4290, true))).toEqual({
      name: "ChatView.transcript.getter",
      location: null,
    });
  });

  it("reads a line the way Apple's dwarfdump --lookup reports it, so the Mac build can check the table against it", async () => {
    const { dir, summary } = await built();
    expect(summary.dwarfdump).toEqual([
      ["BubbleLayout.swift", 88],
      ["ChatView.swift", 462],
      ["", 0],
    ]);
    expect(summary.samples.length).toBeGreaterThan(1);
    const resolve = await appSymbolsReader(dir)([UUID]);
    for (const [address, file, line] of summary.samples) {
      expect(resolve(frame(address, true))?.location ?? null).toBe(line ? `${file}:${line}` : null);
    }
  });

  it("leaves frames alone when the build, the offset or the table is not there", async () => {
    const { dir } = await built();
    const resolve = await appSymbolsReader(dir)([UUID]);
    expect(resolve(frame(0x100, true))).toBeNull();
    expect(resolve(frame(null, true))).toBeNull();
    expect(resolve(frame(0x4014, true, "00000000-0000-4000-8000-000000000000"))).toBeNull();
    expect(resolve(frame(0x4014, true, null))).toBeNull();
    const other = "00000000-0000-4000-8000-000000000001";
    await writeFile(path.join(dir, `${other}.json.gz`), gzipSync('{"schema":"something-else"}'));
    expect((await appSymbolsReader(dir)([other]))(frame(0x4014, true, other))).toBeNull();
    expect(
      (await appSymbolsReader(path.join(dir, "missing"))([UUID]))(frame(0x4014, true)),
    ).toBeNull();
  });

  it("refuses a table whose indexes point past its names or files", () => {
    const words = (values: number[]) =>
      Buffer.from(new Uint32Array(values).buffer).toString("base64");
    const table = {
      schema: "himawari-app-symbols.v1",
      uuid: UUID,
      binary: "Himawari",
      functions: { start: words([16]), name: words([0]) },
      names: ["main"],
      files: [""],
      lines: { address: words([16]), file: words([0]), line: words([0]) },
    };
    expect(decodeSymbolTable(table).functionStarts[0]).toBe(16);
    expect(() =>
      decodeSymbolTable({ ...table, functions: { start: words([16]), name: words([1]) } }),
    ).toThrow();
    expect(() =>
      decodeSymbolTable({
        ...table,
        lines: { address: words([16]), file: words([3]), line: words([1]) },
      }),
    ).toThrow();
    expect(() => decodeSymbolTable({ ...table, uuid: "not-a-uuid" })).toThrow();
  });
});
