import { describe, expect, it } from "vitest";
import { unusedDependencies } from "../../scripts/check-unused-dependencies.mjs";

const found = (manifest, files, extra = {}) =>
  unusedDependencies({
    manifests: [{ directory: "packages/a", manifest }],
    files: Object.entries(files).map(([file, text]) => ({ file, text })),
    commandsOf: () => [],
    ...extra,
  }).map(({ name }) => name);

describe("装了没人用的依赖", () => {
  it("没有代码引用就点名，引用过就放行", () => {
    expect(
      found(
        { dependencies: { ignore: "7.0.5", ws: "8.21.3", modal: "0.12.0" } },
        {
          "packages/a/src/one.ts":
            'import { WebSocket } from "ws";\nspawn(x, { stdio: ["ignore", log] });',
          "packages/a/src/two.ts": 'const load = () => import("modal/client");',
        },
      ),
    ).toEqual(["ignore"]);
  });

  it("别的包引用它不算，要看写着它的那个包", () => {
    expect(
      found(
        { dependencies: { ws: "8.21.3" } },
        { "packages/b/src/one.ts": 'import { WebSocket } from "ws";' },
      ),
    ).toEqual(["ws"]);
  });

  it("只有类型的包跟着它描述的那个包走", () => {
    const manifest = { devDependencies: { "@types/ws": "8", "@types/web-push": "3" } };
    expect(found(manifest, { "packages/a/src/one.ts": 'import { WebSocket } from "ws";' })).toEqual(
      ["@types/web-push"],
    );
  });

  it("只当命令用、或者由另一个工具加载的也算在用", () => {
    expect(
      found(
        {
          scripts: { lint: "biome check .", test: "vitest run" },
          devDependencies: {
            "@biomejs/biome": "2",
            vitest: "4",
            "@vitest/coverage-v8": "4",
            ajv: "8",
          },
        },
        {},
        {
          commandsOf: (name) => ({ "@biomejs/biome": ["biome"], vitest: ["vitest"] })[name] ?? [],
          pluginsOf: (name) => (name === "vitest" ? ["@vitest/coverage-v8"] : []),
        },
      ),
    ).toEqual(["ajv"]);
  });
});
