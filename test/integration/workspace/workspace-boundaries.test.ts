import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  allowedInternalDependencies,
  isExactExternalVersion,
  isInternalDependencyAllowed,
  isNodeImportAllowed,
  isRetiredWebInterfacePackage,
  isSandboxImportAllowed,
  piDependencyOwner,
  srtDependencyOwner,
} from "../../../scripts/boundary-policy.mjs";

const workspaceNames = new Set(allowedInternalDependencies.keys());

describe("workspace dependency negative probes", () => {
  for (const source of workspaceNames) {
    for (const target of workspaceNames) {
      if (source === target || allowedInternalDependencies.get(source)?.has(target)) continue;

      it(`rejects ${source} -> ${target}`, () => {
        expect(isInternalDependencyAllowed(source, target)).toBe(false);
      });
    }
  }
});

describe("runtime-specific import negative probes", () => {
  it.each([
    "@himawari-agent/domain",
    "@himawari-agent/application",
    "@himawari-agent/gateway-contracts",
    "@himawari-agent/execution-contracts",
  ])("rejects node: imports from %s", (workspace) => {
    expect(isNodeImportAllowed(workspace)).toBe(false);
  });

  it("allows node: imports from a Node adapter", () => {
    expect(isNodeImportAllowed("@himawari-agent/platform-node")).toBe(true);
  });

  it.each(["react", "react-dom", "vite", "@vitejs/plugin-react"])(
    "rejects the web interface package %s now that the web is removed",
    (dependency) => {
      expect(isRetiredWebInterfacePackage(dependency)).toBe(true);
    },
  );

  it.each(["marked", "fastify", "better-sqlite3"])("allows %s", (dependency) => {
    expect(isRetiredWebInterfacePackage(dependency)).toBe(false);
  });

  it("keeps SRT dependencies owned by runtime-sandbox", () => {
    expect(srtDependencyOwner).toBe("@himawari-agent/runtime-sandbox");
    expect([...workspaceNames].filter((name) => name === srtDependencyOwner)).toHaveLength(1);
  });

  it("keeps Pi dependencies owned by runtime-pi", () => {
    expect(piDependencyOwner).toBe("@himawari-agent/runtime-pi");
    expect([...workspaceNames].filter((name) => name === piDependencyOwner)).toHaveLength(1);
  });
});

describe("committed manifest and lock constraints", () => {
  it.each(["^1.2.3", "~1.2.3", "latest", "file:../pi-mono", "../pi-mono", "1.2"])(
    "rejects non-exact external version %s",
    (version) => {
      expect(isExactExternalVersion(version)).toBe(false);
    },
  );

  it("pins every direct external dependency and every internal dependency to 0.0.0", async () => {
    const manifests = ["package.json"];
    for (const group of ["apps", "packages"]) {
      for (const entry of await readdir(group, { withFileTypes: true })) {
        if (entry.isDirectory()) manifests.push(path.join(group, entry.name, "package.json"));
      }
    }

    for (const manifestPath of manifests) {
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      const dependencies = {
        ...(manifest.dependencies ?? {}),
        ...(manifest.devDependencies ?? {}),
        ...(manifest.optionalDependencies ?? {}),
        ...(manifest.peerDependencies ?? {}),
      };
      for (const [name, version] of Object.entries(dependencies)) {
        if (workspaceNames.has(name)) {
          expect(version, `${manifestPath}: ${name}`).toBe("0.0.0");
        } else {
          expect(isExactExternalVersion(String(version)), `${manifestPath}: ${name}`).toBe(true);
        }
      }
    }
  });

  it("contains no local pi-mono or file/link dependency locator", async () => {
    const lockfile = await readFile("package-lock.json", "utf8");
    expect(lockfile).not.toContain("../pi-mono");
    expect(lockfile).not.toContain('"file:');
    expect(lockfile).not.toContain('"link:');
  });
});

it("[R2-S4] [R2-D4] limits Agent imports to risk-reducing sandbox control", async () => {
  for (const specifier of [
    "@himawari-agent/runtime-sandbox",
    "@himawari-agent/runtime-sandbox/src/job-host.ts",
  ])
    expect(isSandboxImportAllowed("@himawari-agent/agent-service", specifier)).toBe(false);
  expect(
    isSandboxImportAllowed(
      "@himawari-agent/agent-service",
      "@himawari-agent/runtime-sandbox/control",
    ),
  ).toBe(true);
  const control = await import("@himawari-agent/runtime-sandbox/control");
  expect(Object.keys(control).sort()).toEqual([
    "blockJobHostLaunch",
    "containerRunnerDigest",
    "gatewayJobHostRiskControl",
    "localJobHostRiskControl",
    "processGroupPresent",
    "queryJobHostControl",
    "readJobHostFinalEvidence",
    "readJobHostLaunchDecision",
    "readJobHostStartEvidence",
    "readLinuxHostGroup",
    "readLinuxNamespaceState",
    "readMachineBootId",
    "readProcessStartToken",
  ]);
});

it("[NL-2] lets the Agent share only the sandbox's public address rule", async () => {
  expect(
    isSandboxImportAllowed(
      "@himawari-agent/agent-service",
      "@himawari-agent/runtime-sandbox/public-address",
    ),
  ).toBe(true);
  const publicAddress = await import("@himawari-agent/runtime-sandbox/public-address");
  expect(Object.keys(publicAddress)).toEqual(["isPublicEgressAddress"]);
});

it("lets the Agent reach each owner's computer only through the computer client", async () => {
  expect(
    isSandboxImportAllowed(
      "@himawari-agent/agent-service",
      "@himawari-agent/runtime-sandbox/computers",
    ),
  ).toBe(true);
  expect(
    isSandboxImportAllowed("@himawari-agent/agent-service", "@himawari-agent/runtime-sandbox"),
  ).toBe(false);
  const computers = await import("@himawari-agent/runtime-sandbox/computers");
  expect(Object.keys(computers).sort()).toEqual([
    "ANY_PUBLIC_SITE",
    "BROWSER_PROGRAM",
    "COMPUTER_HOME",
    "COMPUTER_RUNTIME",
    "COMPUTER_WORKSPACE",
    "GITHUB_PLACEHOLDER_TOKEN",
    "PROJECT_DOOR_PORT",
    "PROJECT_LINE_HEADER",
    "PROJECT_PROGRAM",
    "PROJECT_RELAY_HOST",
    "UNSAVED_COPIES_DIRECTORY",
    "USER_COMPUTER_REQUEST_BYTES",
    "UserComputerClient",
    "UserComputerError",
    "decodeProjectLine",
    "encodeProjectLine",
    "isTrialDraft",
    "readLine",
    "trialDraft",
  ]);
});

it("[BG-10] lets the Agent share only the job host's session length limit", async () => {
  expect(
    isSandboxImportAllowed(
      "@himawari-agent/agent-service",
      "@himawari-agent/runtime-sandbox/job-host-limits",
    ),
  ).toBe(true);
  expect(
    isSandboxImportAllowed(
      "@himawari-agent/agent-service",
      "@himawari-agent/runtime-sandbox/job-host-protocol",
    ),
  ).toBe(false);
  const limits = await import("@himawari-agent/runtime-sandbox/job-host-limits");
  expect(Object.keys(limits)).toEqual(["JOB_HOST_MAXIMUM_SESSION_MS"]);
});
