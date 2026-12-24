import { createHmac, generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GithubApp } from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import { type ProjectGithub, productionProjectGithub } from "../src/production-project-github.js";

const PEM = Buffer.from(
  generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
    type: "pkcs1",
    format: "pem",
  }),
);
const folders: string[] = [];

afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true });
});

async function configured(projectsGithub: object | undefined, key: Buffer | undefined = PEM) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "project-github-"));
  folders.push(stateRoot);
  await mkdir(path.join(stateRoot, "secrets"), { mode: 0o700 });
  await writeFile(path.join(stateRoot, "secrets", "projects-github.v1"), key, { mode: 0o600 });
  const notified: string[] = [];
  const github = await productionProjectGithub({
    configuration: {
      ownerId: "owner",
      agentId: "agent",
      stateRoot,
      publicOrigin: "https://himawari.test",
      secretReferences: [
        { ref: "projects-github", version: "v1", purpose: "projects-github", scope: "agent" },
      ],
      runPolicy: { ...(projectsGithub ? { projectsGithub } : {}) },
    } as never,
    store: {
      notify: async ({ repository }: { readonly repository: string }) => {
        notified.push(repository);
        return { projects: 1 };
      },
    } as never,
    payloads: {} as never,
    protector: {} as never,
    clock: { now: () => "2026-12-22T00:00:00.000Z" },
  });
  return { github, notified };
}

const SETTINGS = { secretRef: "projects-github", appId: "4242", requestTimeoutSeconds: 20 };

describe("[ADR-0366] 启动时接上写项目用的 GitHub 身份", () => {
  it("用配置里登记的那把私钥认通知，认了就叫醒收件箱；反向：签名不对的不认、不叫醒", async () => {
    const { github: made, notified } = await configured(SETTINGS);
    const github = made as ProjectGithub;
    let woken = 0;
    github.onHeard(() => {
      woken += 1;
    });
    const events = github.receive.bind(github);
    const body = Buffer.from(JSON.stringify({ repository: { full_name: "andy/ledger" } }));
    const same = new GithubApp({ appId: "4242", privateKey: PEM, requestTimeoutMs: 1 });
    const signed = (repository: string) =>
      `sha256=${createHmac("sha256", same.hookSecret(repository)).update(body).digest("hex")}`;
    expect(await events({ body, signature: signed("andy/other") })).toBe(false);
    expect(await events({ body, signature: undefined })).toBe(false);
    expect(await events({ body: Buffer.from("[]"), signature: signed("andy/ledger") })).toBe(false);
    expect([woken, notified]).toEqual([0, []]);
    expect(await events({ body, signature: signed("andy/ledger") })).toBe(true);
    expect([woken, notified]).toEqual([1, ["andy/ledger"]]);
  });

  it("没配置就不接；私钥文件坏了启动时就说，不等到派活", async () => {
    expect((await configured(undefined)).github).toBeUndefined();
    await expect(configured(SETTINGS, Buffer.from("not a key"))).rejects.toThrow(
      "Secret material must be one PEM private key",
    );
  });
});
