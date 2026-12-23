import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ConfiguredPiModelBindingPort } from "../../packages/runtime-pi/src/configured-model-binding.ts";
import { findVercel } from "../../scripts/check-no-vercel.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repository(files) {
  const root = mkdtempSync(path.join(tmpdir(), "no-vercel-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  return root;
}

describe("[ADR-0403] nothing goes through Vercel any more", () => {
  it.each([
    ["packages/runtime-pi/src/call.ts", 'const url = "https://ai-gateway.vercel.sh/v1";\n'],
    ["scripts/evals/run.py", "key = os.environ['AI_GATEWAY_API_KEY']\n"],
    [".github/workflows/eval.yml", "env:\n  AI_GATEWAY_API_KEY: x\n"],
    ["scripts/delivery-mode/instances/one.json", '{"secretRef":"vercel-ai-gateway-api-key"}\n'],
    ["package.json", '{"dependencies":{"@ai-sdk/gateway":"1.0.0"}}\n'],
  ])("stops a way back in through %s", (file, content) => {
    const root = repository({ [file]: content });
    expect(findVercel({ root }).findings.map((finding) => finding.file)).toEqual([file]);
  });

  it.each([
    ["refuses a model that still names the retired gateway", "vercel-ai-gateway", false],
    ["REVERSE: takes the same model through Magpie", "magpie", true],
  ])("%s", (_name, provider, accepted) => {
    const bind = () =>
      new ConfiguredPiModelBindingPort({
        descriptors: [
          {
            ref: "primary",
            routingClass: "primary",
            priority: 1,
            provider,
            ...(accepted ? {} : { providerRouting: { order: ["deepinfra"], sort: "cost" } }),
            model: "deepseek/deepseek-v4.1-flash",
            version: "catalog-2026-10-06",
            name: "DeepSeek V4.1 Flash",
            api: "openai-completions",
            reasoning: true,
            input: ["text"],
            contextWindow: 131072,
            maxTokens: 8192,
            cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0 },
            capabilities: ["text", "tool_calling"],
            disclosure: "external_remote",
            secretRequirement: {
              secretRef: "model-key",
              secretVersion: "v1",
              purpose: "model-provider-auth",
            },
            baseUrl: "http://127.0.0.1:3425/v1",
          },
        ],
        secretSource: { productionSuitable: true, resolve: async () => "fixture-value" },
      });
    if (accepted) expect(bind).not.toThrow();
    else expect(bind).toThrow("provider is unsupported");
  });

  it("REVERSE: leaves alone recorded results, documents and names that only look alike", () => {
    const root = repository({
      "evals/browser-step-check/result.json": '{"url":"https://ai-gateway.vercel.sh/v1"}\n',
      "docs/adr/0403.md": "以前经过 https://ai-gateway.vercel.sh\n",
      "packages/runtime-pi/src/errors.ts": 'const code = "AI_GATEWAY_RATE_LIMITED";\n',
      "apps/site/node_modules/pkg/index.js": 'fetch("https://ai-gateway.vercel.sh");\n',
    });
    expect(findVercel({ root }).findings).toEqual([]);
  });

  it("keeps this repository free of it", () => {
    const script = fileURLToPath(new URL("../../scripts/check-no-vercel.mjs", import.meta.url));
    const { status, stdout, stderr } = spawnSync(process.execPath, [script], { encoding: "utf8" });
    expect(stderr).toBe("");
    expect(stdout).toContain("NO_VERCEL passed");
    expect(status).toBe(0);
  });
});
