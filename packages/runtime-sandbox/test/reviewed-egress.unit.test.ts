import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer as createPlainServer } from "node:http";
import { createServer } from "node:https";
import { type AddressInfo, connect, type LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import { promisify } from "node:util";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { createMitmCA } from "@anthropic-ai/sandbox-runtime/dist/sandbox/mitm-ca.js";
import { mintLeafCert } from "@anthropic-ai/sandbox-runtime/dist/sandbox/mitm-leaf.js";
import { afterEach, describe, expect, it } from "vitest";
import { UserComputerClient } from "../src/user-computer/client.ts";
import { ANY_PUBLIC_SITE, openComputerEgress } from "../src/user-computer/egress.ts";
import { openEgressAuthority } from "../src/user-computer/egress-authority.ts";
import {
  type EgressReview,
  EgressReviewDesk,
  type EgressSubmission,
} from "../src/user-computer/egress-review.ts";
import { serveUserComputers } from "../src/user-computer/protocol.ts";
import { openReviewedEgress, publicAddressesOnly } from "../src/user-computer/reviewed-egress.ts";
import { trafficLogClosedAfterTest } from "./traffic-log.ts";

const run = promisify(execFile);
const LINE = { ownerId: "owner-1", project: "shop", line: "one" };
const SITE = "shop.example";
const cleanups: (() => Promise<unknown> | unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function directory() {
  const made = await mkdtemp(path.join(tmpdir(), "reviewed-egress-"));
  cleanups.push(() => rm(made, { recursive: true, force: true }));
  return made;
}

const toThisMachine: LookupFunction = (_host, options, callback) => {
  if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
};

async function website(answer = "site answered") {
  const received: { method: string; path: string; body: string; proxyHeader: boolean }[] = [];
  const authority = createMitmCA({});
  const leaf = mintLeafCert(authority, SITE);
  const server = createServer(
    { key: leaf.keyPem, cert: leaf.certPem },
    async (request, response) => {
      const body = (await buffer(request)).toString("latin1");
      received.push({
        method: request.method ?? "",
        path: request.url ?? "",
        body,
        proxyHeader: "proxy-authorization" in request.headers,
      });
      response.end(answer);
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  cleanups.push(() => server.closeAllConnections());
  return { received, port: (server.address() as AddressInfo).port, roots: authority.certPem };
}

async function door(
  review: EgressReview,
  options: {
    readonly allows?: (target: string) => boolean;
    readonly lookup?: LookupFunction;
    readonly answer?: string;
  } = {},
) {
  const site = await website(options.answer);
  const state = await directory();
  const { authority, trustDirectory } = await openEgressAuthority(state, Date.now());
  const trafficFile = path.join(state, "traffic.jsonl");
  const traffic = await trafficLogClosedAfterTest(trafficFile, cleanups);
  const proxy = await openReviewedEgress({
    host: "127.0.0.1",
    port: 0,
    token: "a".repeat(64),
    line: LINE,
    authority,
    allows: options.allows ?? (() => true),
    review,
    traffic,
    relay: null,
    lookup: options.lookup ?? toThisMachine,
    upstreamAuthorities: site.roots,
  });
  cleanups.push(() => proxy.close());
  const curl = async (args: readonly string[], url = `https://${SITE}:${site.port}/`) => {
    const { stdout } = await run(
      "curl",
      [
        "-sS",
        "--max-time",
        "15",
        "--cacert",
        path.join(trustDirectory, "himawari-egress.crt"),
        "--proxy",
        proxy.proxyUrl,
        "-w",
        "\n%{http_code}/%{http_connect}",
        ...args,
        url,
      ],
      { env: { PATH: process.env["PATH"] } },
    ).catch((error: { readonly stdout: string }) => error);
    const at = stdout.lastIndexOf("\n");
    return { body: stdout.slice(0, at), status: stdout.slice(at + 1) };
  };
  return {
    ...site,
    curl,
    proxy,
    traffic,
    trafficFile,
    certificate: path.join(trustDirectory, "himawari-egress.crt"),
  };
}

const judged = (seen: EgressSubmission[], action: "allow" | "deny"): EgressReview => {
  return async (submission) => {
    seen.push(submission);
    return action === "allow" ? { action } : { action, reason: "LEAVES_SOMETHING_BEHIND" as const };
  };
};

describe("[ADR-0376] 能上网的电脑的出口看得见每个请求", () => {
  it("查看和下载直接过，不去问；提交类的先问，问到的是解开后的网址和内容", async () => {
    const seen: EgressSubmission[] = [];
    const { curl, received, port } = await door(judged(seen, "allow"));
    expect(await curl([])).toEqual({ body: "site answered", status: "200/200" });
    expect(seen).toEqual([]);
    expect(
      await curl(["-H", "content-type: application/json", "-d", '{"q":"房租"}']),
    ).toMatchObject({ status: "200/200" });
    expect(seen).toEqual([
      {
        line: LINE,
        method: "POST",
        url: `https://${SITE}:${port}/`,
        contentType: "application/json",
        body: '{"q":"房租"}',
        bodyIsText: true,
        bodyTruncated: false,
      },
    ]);
    expect(received.map(({ method }) => method)).toEqual(["GET", "POST"]);
    expect(received.some(({ proxyHeader }) => proxyHeader)).toBe(false);
  });

  it("会留下东西的拦下，网站一个字也收不到，并告诉里面的程序交回主对话", async () => {
    const { curl, received } = await door(judged([], "deny"));
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const answer = await curl(["-X", method, "-d", "name=x"]);
      expect(answer.status).toBe("403/200");
      expect(answer.body).toContain("由主对话问用户");
    }
    expect(received).toEqual([]);
  });

  it("查看类请求里夹带内容不放行", async () => {
    const seen: EgressSubmission[] = [];
    const { curl, received } = await door(judged(seen, "allow"));
    expect((await curl(["-X", "GET", "-d", "hidden"])).status).toBe("403/200");
    expect(received).toEqual([]);
  });

  it("记下连过哪些网站、拦下了什么，同样的只记一次；网址里问号后面的不记，重开以后还在", async () => {
    const seen: EgressSubmission[] = [];
    let allowed = true;
    const { curl, port, traffic, trafficFile } = await door(
      async (submission) => {
        seen.push(submission);
        return allowed
          ? { action: "allow" }
          : { action: "deny", reason: "LEAVES_SOMETHING_BEHIND" };
      },
      { allows: (target) => target.startsWith(`${SITE}:`) },
    );
    const site = `${SITE}:${port}`;
    const at = (place: string) => `https://${site}${place}`;
    await curl([], at("/data?month=11"));
    await curl([], at("/other"));
    expect(await traffic.read()).toEqual({
      sites: [{ host: site, submitted: false }],
      blocked: [],
      more: false,
    });
    await curl(["-d", "q=1"], at("/search"));
    allowed = false;
    await curl(["-d", "x=1"], at("/orders?secret=1"));
    await curl(["-d", "x=2"], at("/orders?secret=2"));
    await curl([], "https://elsewhere.example/?d=secret");
    const expected = {
      sites: [{ host: site, submitted: true }],
      blocked: [
        { host: site, method: "POST", path: "/orders", reason: "LEAVES_SOMETHING_BEHIND" },
        { host: "elsewhere.example", method: null, path: null, reason: "SITE_NOT_ALLOWED" },
      ],
      more: false,
    };
    expect(await traffic.read()).toEqual(expected);
    expect(await (await trafficLogClosedAfterTest(trafficFile, cleanups)).read()).toEqual(expected);
    expect(await readFile(trafficFile, "utf8")).not.toContain("secret");
  });

  it("记录写到上限就停，并标明没有记全；收掉以后不再写", async () => {
    const file = path.join(await directory(), "line/traffic.jsonl");
    const log = await trafficLogClosedAfterTest(file, cleanups);
    for (let number = 0; number < 1200; number += 1)
      log.visited({ host: `site-${number}.example`, submitted: false });
    const { sites, more } = await log.read();
    expect(more).toBe(true);
    expect(sites).toHaveLength(1000);
    await log.close();
    await rm(path.dirname(file), { recursive: true });
    log.visited({ host: "late.example", submitted: false });
    await log.read();
    expect(await stat(file).catch(() => null)).toBeNull();
  });

  it("大文件只拿开头去判断，放行后整份送到；不是文字的标明不是文字", async () => {
    const seen: EgressSubmission[] = [];
    const { curl, received } = await door(judged(seen, "allow"));
    const file = path.join(await directory(), "big.bin");
    const content = Buffer.alloc(2 * 1024 * 1024, 0x61);
    content[1] = 0;
    await writeFile(file, content);
    expect((await curl(["--data-binary", `@${file}`])).status).toBe("200/200");
    expect(received[0]?.body.length).toBe(content.length);
    expect(seen[0]).toMatchObject({ bodyIsText: false, bodyTruncated: true });
    expect(seen[0]?.body.length).toBeLessThanOrEqual(16 * 1024);
  });

  it("压缩过的内容解开再给人判断，送到网站的还是原样；解不开的标明不是文字", async () => {
    const seen: EgressSubmission[] = [];
    const { curl, received } = await door(judged(seen, "allow"));
    const folder = await directory();
    const send = async (name: string, bytes: Buffer, encoding: string) => {
      const file = path.join(folder, name);
      await writeFile(file, bytes);
      await curl(["-H", `content-encoding: ${encoding}`, "--data-binary", `@${file}`]);
    };
    const words = '{"query":"房租"}';
    const packed = {
      gzip: gzipSync(words),
      deflate: deflateSync(words),
      br: brotliCompressSync(words),
    };
    for (const [encoding, bytes] of Object.entries(packed)) await send(encoding, bytes, encoding);
    expect(seen.map(({ body, bodyIsText }) => [body, bodyIsText])).toEqual(
      Object.keys(packed).map(() => [words, true]),
    );
    expect(received.map(({ body }) => body)).toEqual(
      Object.values(packed).map((bytes) => bytes.toString("latin1")),
    );
    await send("long", gzipSync("很长".repeat(100_000)), "gzip");
    expect(seen.at(-1)).toMatchObject({ bodyIsText: true, bodyTruncated: true });
    await send("broken", Buffer.from([0x1f, 0x8b, 0xff, 0x00, 0xfe]), "gzip");
    expect(seen.at(-1)).toMatchObject({ bodyIsText: false });
  });

  it("没有口令、不在这次允许的网站里、或者不是 https 的隧道，都过不去", async () => {
    const { curl, received, proxy, port } = await door(judged([], "allow"), {
      allows: (target) => target.startsWith(SITE),
    });
    const other = await curl([], "https://other.example/");
    expect(other.status).toBe("000/403");
    const { host } = new URL(proxy.proxyUrl);
    const { stdout } = await run(
      "curl",
      [
        "-sS",
        "-o",
        "/dev/null",
        "-w",
        "%{http_connect}",
        "-x",
        `http://${host}`,
        `https://${SITE}/`,
      ],
      { env: { PATH: process.env["PATH"] } },
    ).catch((error: { readonly stdout: string }) => error);
    expect(stdout).toBe("407");
    const target = new URL(proxy.proxyUrl);
    const heard = await new Promise<string>((resolve) => {
      const socket = connect(Number(target.port), target.hostname, () => {
        socket.write(
          `CONNECT ${SITE}:${port} HTTP/1.1\r\nHost: ${SITE}:${port}\r\nProxy-Authorization: Basic ${Buffer.from(`srt:${"a".repeat(64)}`).toString("base64")}\r\n\r\nSSH-2.0-test\r\n`,
        );
      });
      let text = "";
      socket.on("data", (chunk) => {
        text += chunk.toString("latin1");
      });
      socket.on("error", () => undefined);
      socket.on("close", () => resolve(text));
    });
    expect(heard).not.toContain("SSH-2.0");
    expect(received).toEqual([]);
  });

  it("先不带口令连一次、被要口令才带上的程序（git）也过得去", async () => {
    const commit = "1".repeat(40);
    const { proxy, port, certificate, received } = await door(judged([], "deny"), {
      answer: `${commit}\trefs/heads/main\n`,
    });
    const { stdout } = await run("git", ["ls-remote", `https://${SITE}:${port}/code.git`], {
      env: {
        PATH: process.env["PATH"],
        HOME: await directory(),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_SSL_CAINFO: certificate,
        https_proxy: proxy.proxyUrl,
      },
    });
    expect(stdout).toBe(`${commit}\trefs/heads/main\n`);
    expect(received.map(({ method }) => method)).toContain("GET");
    expect(received.some(({ proxyHeader }) => proxyHeader)).toBe(false);
  });

  it("内网地址连不到：写成数字、写成域名、解析到内网的都不行", async () => {
    const plain = createPlainServer((_request, response) => response.end("inside"));
    await new Promise<void>((resolve) => plain.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => plain.close(resolve)));
    const inside = (plain.address() as AddressInfo).port;
    const { curl } = await door(judged([], "allow"), { lookup: publicAddressesOnly });
    for (const host of ["127.0.0.1", "localhost", "169.254.169.254", "[::1]"]) {
      const answer = await curl(["--noproxy", ""], `http://${host}:${inside}/`);
      expect(answer.body, host).not.toContain("inside");
      expect(answer.status, host).toMatch(/^(?:403|502)/u);
    }
  });

  it("[I-261231-fbpa] 网站的名字指到内网时说清楚是我们不连，不冒充对方网站坏了", async () => {
    const { curl, port, received } = await door(judged([], "allow"), {
      lookup: publicAddressesOnly,
    });
    const answer = await curl([], `https://localhost:${port}/`);
    expect(answer.status).toBe("403/200");
    expect(answer.body).toContain("指到了内网地址");
    expect(answer.body).toContain("不是对方网站坏了");
    expect(received).toEqual([]);
    const unanswered = await curl([], "https://nowhere.invalid/");
    expect(unanswered).toEqual({ body: "Bad Gateway", status: "502/200" });
  });
});

describe("[ADR-0376] 电脑开出来的出口", () => {
  it("没放行的网站连不上；放行以后，提交要先问过才送", async () => {
    const state = await directory();
    const { authority, trustDirectory } = await openEgressAuthority(state, Date.now());
    const seen: EgressSubmission[] = [];
    const egress = await openComputerEgress("127.0.0.1", "127.0.0.0/8", null, {
      port: 0,
      token: "b".repeat(64),
      line: LINE,
      authority,
      review: judged(seen, "deny"),
      traffic: await trafficLogClosedAfterTest(path.join(state, "traffic.jsonl"), cleanups),
      github: async () => null,
      relay: { host: "models.example", handle: (_request, response) => response.end() },
    });
    cleanups.push(() => egress.close());
    const submit = async () => {
      const { stdout } = await run(
        "curl",
        [
          "-s",
          "--max-time",
          "15",
          "--cacert",
          path.join(trustDirectory, "himawari-egress.crt"),
          "--proxy",
          egress.proxyUrl,
          "-w",
          "\n%{http_code}/%{http_connect}",
          "-d",
          "name=x",
          `https://${SITE}/register`,
        ],
        { env: { PATH: process.env["PATH"] } },
      ).catch((error: { readonly stdout: string }) => error);
      return stdout;
    };
    expect(await submit()).toMatch(/000\/403$/u);
    expect(seen).toEqual([]);
    egress.allowlist.open([ANY_PUBLIC_SITE]);
    const answer = await submit();
    expect(answer).toContain("由主对话问用户");
    expect(answer).toMatch(/403\/200$/u);
    expect(seen).toMatchObject([{ line: LINE, url: `https://${SITE}/register`, body: "name=x" }]);
  });
});

describe("[ADR-0376] 出口问 Himawari 要判断", () => {
  const submission: EgressSubmission = {
    line: LINE,
    method: "POST",
    url: "https://shop.example/",
    contentType: null,
    body: "",
    bodyIsText: true,
    bodyTruncated: false,
  };

  async function served(waitMs: number) {
    const desk = new EgressReviewDesk(waitMs);
    const socketPath = path.join(await directory(), "computers.sock");
    const server = await serveUserComputers(
      { reviewEgress: desk.attach.bind(desk) } as never,
      socketPath,
    );
    cleanups.push(() => server.close());
    const connected = (review: EgressReview, ownerId = LINE.ownerId) => {
      const stop = new AbortController();
      cleanups.push(() => stop.abort());
      new UserComputerClient(socketPath).reviewEgress(ownerId, review, stop.signal);
      return stop;
    };
    return { desk, connected };
  }

  it("Himawari 换版本时先等着，新的连上来接着问；连不上就不放行", async () => {
    const { desk, connected } = await served(5_000);
    const first = connected(() => new Promise(() => undefined));
    const waiting = desk.review(submission, new AbortController().signal);
    await new Promise((resolve) => setTimeout(resolve, 100));
    first.abort();
    connected(async () => ({ action: "allow" }));
    expect(await waiting).toEqual({ action: "allow" });

    const nobody = new EgressReviewDesk(50);
    expect(await nobody.review(submission, new AbortController().signal)).toEqual({
      action: "deny",
      reason: "NOT_JUDGED",
    });
  });

  it("电脑管理关门时放掉连着的 Himawari，等着的请求不放行，马上能换新的接着问", async () => {
    const socketPath = path.join(await directory(), "computers.sock");
    const open = async (waitMs: number) => {
      const desk = new EgressReviewDesk(waitMs);
      const server = await serveUserComputers(
        { reviewEgress: desk.attach.bind(desk) } as never,
        socketPath,
      );
      return { desk, server };
    };
    const { signal } = new AbortController();
    const old = await open(60_000);
    let asked: (() => void) | undefined;
    const reached = new Promise<void>((resolve) => {
      asked = resolve;
    });
    let slow = true;
    const stop = new AbortController();
    cleanups.push(() => stop.abort());
    new UserComputerClient(socketPath).reviewEgress(
      LINE.ownerId,
      async () => {
        asked?.();
        return slow ? new Promise(() => undefined) : { action: "allow" };
      },
      stop.signal,
    );
    const waiting = old.desk.review(submission, signal);
    await reached;
    const closed = new Promise((resolve) => old.server.close(resolve));
    old.desk.close();
    expect(await waiting).toEqual({ action: "deny", reason: "NOT_JUDGED" });
    await closed;
    slow = false;
    const fresh = await open(5_000);
    cleanups.push(() => fresh.server.close());
    expect(await fresh.desk.review(submission, signal)).toEqual({ action: "allow" });
  });

  it("每个人的请求只问他自己的 Himawari；新换上的那个断了，还在的旧的接着答", async () => {
    const { desk, connected } = await served(700);
    const signal = new AbortController().signal;
    connected(async () => ({ action: "allow" }), "someone-else");
    expect(await desk.review(submission, signal)).toEqual({ action: "deny", reason: "NOT_JUDGED" });
    connected(async () => ({ action: "allow" }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const newer = connected(() => new Promise(() => undefined));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const waiting = desk.review(submission, signal);
    newer.abort();
    expect(await waiting).toEqual({ action: "allow" });
  });

  it("判断出错、回答看不懂，都不放行", async () => {
    const { desk, connected } = await served(5_000);
    connected(async ({ url }) => {
      if (url.endsWith("/broken")) throw new Error("down");
      return { action: "maybe" } as never;
    });
    const signal = new AbortController().signal;
    for (const url of ["https://shop.example/broken", "https://shop.example/odd"])
      expect(await desk.review({ ...submission, url }, signal)).toEqual({
        action: "deny",
        reason: "NOT_JUDGED",
      });
  });
});

describe("[ADR-0376] 出口的证书", () => {
  it("重启后还是同一张，私钥只有主机自己能读，也不在给电脑看的目录里", async () => {
    const state = await directory();
    const first = await openEgressAuthority(state, Date.now());
    const second = await openEgressAuthority(state, Date.now());
    expect(second.authority.certPem).toBe(first.authority.certPem);
    const secret = path.join(state, "egress-authority", "authority.json");
    expect((await stat(secret)).mode & 0o777).toBe(0o600);
    const shown = await readdir(first.trustDirectory);
    expect(shown).toEqual(["himawari-egress.crt"]);
    expect(
      await readFile(path.join(first.trustDirectory, "himawari-egress.crt"), "utf8"),
    ).not.toContain("PRIVATE KEY");
    const nineYears = Date.now() + 9.5 * 365 * 86_400_000;
    expect((await openEgressAuthority(state, nineYears)).authority.certPem).not.toBe(
      first.authority.certPem,
    );
  });
});
