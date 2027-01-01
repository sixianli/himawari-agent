import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request as requestHttps } from "node:https";
import {
  buildDeviceTestRequest,
  type DeviceTestKeyPair,
  generateDeviceTestKeyPair,
  SoftwarePasskey,
} from "@himawari-agent/testing";
import { WebSocket } from "ws";

const DEVICE_API = "/api/device/v1";

export interface DeviceResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: Buffer;
  json<T = Record<string, unknown>>(): T;
}

export interface ExecutionRecord {
  readonly id: string;
  readonly sequence: number;
  readonly itemId: string;
  readonly kind: "message" | "tool" | "status";
  readonly phase: string;
  readonly name: string;
  readonly text: string;
  readonly input: string;
  readonly output: string;
  readonly activity: string;
}

export interface ThreadMessage {
  readonly messageId: string;
  readonly sequence: number;
  readonly role: "owner" | "agent" | "system";
  readonly contentRef: string;
  readonly status: "committed" | "partial" | "failed";
  readonly runId: string | null;
}

export interface ThreadRun {
  readonly runId: string;
  readonly revision: number;
  readonly status: string;
}

export interface ThreadDetail {
  readonly thread: { readonly threadId: string; readonly revision: number };
  readonly messages: readonly ThreadMessage[];
  readonly runs: readonly ThreadRun[];
  readonly nextSequence: number | null;
}

export interface PendingApproval {
  readonly approvalRequestId: string;
  readonly revision: number;
  readonly status: string;
  readonly semanticSnapshotHash: string;
  readonly finalRisk: string;
  readonly display?: {
    readonly displayTitle: string | null;
    readonly bodyPreview: string | null;
    readonly purchase?: Record<string, unknown> | null;
    readonly card?: {
      readonly rows: readonly { readonly label: string; readonly value: string }[];
      readonly newLogin?: { readonly name: string; readonly username: string } | null;
    } | null;
    readonly handOver: { readonly browser: string; readonly spot?: string | null } | null;
  } | null;
  readonly intent: {
    readonly runId: string;
    readonly capabilityRef: string;
    readonly operation: string;
  };
}

export interface StreamEvent {
  readonly event: string;
  readonly data: string;
}

function identifier() {
  return randomBytes(16).toString("hex");
}

export class ProductPathDevice {
  readonly #origin: string;
  readonly #port: number;
  readonly #ca: Buffer;
  readonly #host: string;
  readonly #passkey: SoftwarePasskey;
  readonly #keys: DeviceTestKeyPair = generateDeviceTestKeyPair();
  readonly #confirmKeys: DeviceTestKeyPair = generateDeviceTestKeyPair();
  #deviceId: string | null = null;

  private constructor(origin: string, port: number, ca: Buffer) {
    this.#origin = origin;
    this.#port = port;
    this.#ca = ca;
    this.#host = new URL(origin).host;
    this.#passkey = new SoftwarePasskey(origin);
  }

  static async connect(input: {
    readonly origin: string;
    readonly frontPort: number;
    readonly certificateAuthority: string;
  }) {
    return new ProductPathDevice(
      input.origin,
      input.frontPort,
      await readFile(input.certificateAuthority),
    );
  }

  get deviceId() {
    if (!this.#deviceId) throw new Error("PRODUCT_PATH_DEVICE_NOT_SIGNED_IN");
    return this.#deviceId;
  }

  #open(input: {
    readonly method: string;
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: Buffer | undefined;
  }) {
    const url = new URL(input.url);
    return requestHttps({
      host: "127.0.0.1",
      port: this.#port,
      servername: url.hostname,
      ca: this.#ca,
      method: input.method,
      path: url.pathname + url.search,
      headers: { ...input.headers, host: this.#host },
    });
  }

  async #exchange(input: {
    readonly method: string;
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: Buffer | undefined;
  }): Promise<DeviceResponse> {
    return new Promise((resolve, reject) => {
      const outgoing = this.#open(input);
      outgoing.on("response", (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
        incoming.on("error", reject);
        incoming.on("end", () => {
          const body = Buffer.concat(chunks);
          resolve({
            status: incoming.statusCode ?? 0,
            headers: incoming.headers,
            body,
            json: <T>() => JSON.parse(body.toString("utf8")) as T,
          });
        });
      });
      outgoing.on("error", reject);
      outgoing.setTimeout(120_000, () =>
        outgoing.destroy(new Error("PRODUCT_PATH_DEVICE_TIMEOUT")),
      );
      outgoing.end(input.body);
    });
  }

  #signed(input: {
    readonly method: string;
    readonly path: string;
    readonly query?: string;
    readonly body?: string;
    readonly confirmNonce?: string;
  }) {
    return buildDeviceTestRequest({
      method: input.method,
      origin: this.#origin,
      path: `${DEVICE_API}/${input.path}`,
      ...(input.query ? { query: input.query } : {}),
      ...(input.body === undefined ? {} : { body: input.body }),
      deviceId: this.deviceId,
      deviceKey: this.#keys.privateKey,
      ...(input.confirmNonce
        ? { confirmKey: this.#confirmKeys.privateKey, nonce: input.confirmNonce }
        : {}),
    });
  }

  async unsigned(method: string, path: string, body?: unknown): Promise<DeviceResponse> {
    return this.#exchange({
      method,
      url: new URL(`${DEVICE_API}/${path}`, this.#origin).toString(),
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
    });
  }

  async signIn(
    setupCode: string,
    name = "Release acceptance iPhone",
    kind: "iphone" | "mac" = "iphone",
  ) {
    const device = {
      kind,
      name,
      releaseChannel: "direct",
      devicePublicKey: this.#keys.publicKeySpkiBase64,
      confirmPublicKey: this.#confirmKeys.publicKeySpkiBase64,
    };
    const options = await this.unsigned("POST", "sign-in/setup/options", { setupCode, device });
    if (options.status !== 200)
      throw new Error(`PRODUCT_PATH_SIGN_IN_OPTIONS ${options.status} ${options.body}`);
    const started = options.json<{
      flowId: string;
      publicKey: Parameters<SoftwarePasskey["create"]>[0];
    }>();
    const finished = await this.unsigned("POST", "sign-in/setup/finish", {
      flowId: started.flowId,
      credential: this.#passkey.create(started.publicKey),
    });
    if (finished.status !== 201)
      throw new Error(`PRODUCT_PATH_SIGN_IN_FINISH ${finished.status} ${finished.body}`);
    this.#deviceId = finished.json<{ device: { id: string } }>().device.id;
  }

  async get(path: string, query?: string): Promise<DeviceResponse> {
    return this.#exchange(this.#signed({ method: "GET", path, ...(query ? { query } : {}) }));
  }

  async post(path: string, body: unknown, confirmNonce?: string): Promise<DeviceResponse> {
    return this.#exchange(
      this.#signed({
        method: "POST",
        path,
        body: JSON.stringify(body),
        ...(confirmNonce ? { confirmNonce } : {}),
      }),
    );
  }

  async #expectOk(response: Promise<DeviceResponse>, what: string) {
    const answered = await response;
    if (answered.status < 200 || answered.status > 299)
      throw new Error(`${what} ${answered.status} ${answered.body.toString("utf8")}`);
    return answered;
  }

  async read<T = Record<string, unknown>>(
    gateway: "v2" | "thread-v3",
    type: string,
    payload: Record<string, unknown> = {},
  ): Promise<T> {
    const response = await this.#expectOk(
      this.post("gateway", {
        gateway,
        type,
        messageId: `device-${identifier()}`,
        ...(gateway === "v2" ? { dataClassification: "private", risk: "low" } : {}),
        payload,
      }),
      type,
    );
    return response.json<{ payload: T }>().payload;
  }

  async command<T = Record<string, unknown>>(
    type: string,
    payload: Record<string, unknown>,
    risk: string,
  ): Promise<T> {
    return this.#confirmed<T>(type, (key) => ({
      gateway: "v2",
      type,
      messageId: key,
      idempotencyKey: key,
      dataClassification: "private",
      risk,
      payload,
    }));
  }

  async confirmed(path: string, body: unknown): Promise<DeviceResponse> {
    const challenge = (
      await this.#expectOk(this.post("approvals/challenge", {}), "approvals/challenge")
    ).json<{ challenge: string }>().challenge;
    return this.post(path, body, challenge);
  }

  async #confirmed<T = Record<string, unknown>>(
    what: string,
    body: (key: string) => Record<string, unknown>,
  ): Promise<T> {
    const challenge = (
      await this.#expectOk(this.post("approvals/challenge", {}), "approvals/challenge")
    ).json<{ challenge: string }>().challenge;
    const response = await this.#expectOk(
      this.post("gateway", body(`device-${identifier()}`), challenge),
      what,
    );
    return response.json<T>();
  }

  async chooseModel(modelRef: string, thinkingLevel: string | null): Promise<void> {
    const current = await this.read<Record<string, unknown> & { revision: number }>(
      "v2",
      "owner.preferences.read",
    );
    await this.command(
      "owner.preferences.set",
      {
        name: current["name"] ?? null,
        locale: current["locale"] ?? null,
        accent: current["accent"] ?? null,
        theme: current["theme"] ?? null,
        modelRef,
        thinkingLevel,
        expectedRevision: current.revision,
      },
      "medium",
    );
  }

  async mainThread(): Promise<ThreadDetail> {
    const main = await this.read<{ thread: { threadId: string } }>("thread-v3", "thread.main");
    return this.thread(main.thread.threadId);
  }

  async thread(threadId: string): Promise<ThreadDetail> {
    const messages: ThreadMessage[] = [];
    let after = 0;
    for (let page = 0; page < 100; page += 1) {
      const response = await this.#expectOk(
        this.get(`threads/${threadId}`, `after=${after}`),
        "thread detail",
      );
      const detail = response.json<{ payload: ThreadDetail }>().payload;
      messages.push(...detail.messages);
      if (detail.nextSequence === null || detail.messages.length === 0)
        return { ...detail, messages, nextSequence: null };
      after = detail.nextSequence;
    }
    throw new Error("PRODUCT_PATH_THREAD_PAGES_EXCEEDED");
  }

  async send(threadId: string, text: string): Promise<{ runIdsBefore: ReadonlySet<string> }> {
    const messageId = randomBytes(16).toString("base64url");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const detail = await this.thread(threadId);
      const runIdsBefore = new Set(detail.runs.map((run) => run.runId));
      const response = await this.#expectOk(
        this.post("messages", {
          messageId,
          threadId,
          expectedRevision: detail.thread.revision,
          text,
        }),
        "messages",
      );
      const type = response.json<{ type: string }>().type;
      if (type === "thread.command_result") return { runIdsBefore };
      if (type !== "thread.conflict") throw new Error(`PRODUCT_PATH_SEND_UNEXPECTED ${type}`);
    }
    throw new Error("PRODUCT_PATH_SEND_CONFLICTED");
  }

  async texts(refs: readonly string[]): Promise<Record<string, string>> {
    const found: Record<string, string> = {};
    let pending = [...new Set(refs)];
    for (let round = 0; round < 50 && pending.length > 0; round += 1) {
      const batch = pending.slice(0, 100);
      const response = await this.#expectOk(this.post("payloads/text", { refs: batch }), "texts");
      const page = response.json<{
        items: Record<string, { text: string } | null>;
        deferred?: string[];
      }>();
      for (const [ref, item] of Object.entries(page.items)) if (item) found[ref] = item.text;
      const deferred = (page.deferred ?? []).filter((ref) => batch.includes(ref));
      pending = [...deferred, ...pending.slice(batch.length)];
      if (deferred.length === batch.length)
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return found;
  }

  async execution(threadId: string, runId: string): Promise<ExecutionRecord[]> {
    const records: ExecutionRecord[] = [];
    let after = 0;
    for (let page = 0; page < 100; page += 1) {
      const response = await this.#expectOk(
        this.get(`threads/${threadId}/runs/${runId}/execution`, `after=${after}`),
        "execution",
      );
      const body = response.json<{
        payload: { records: ExecutionRecord[]; nextSequence: number | null };
      }>().payload;
      const seen = new Set(records.map((record) => record.id));
      records.push(...body.records.filter((record) => !seen.has(record.id)));
      if (body.nextSequence === null || body.nextSequence <= after)
        return records.sort((a, b) => a.sequence - b.sequence);
      after = body.nextSequence;
    }
    throw new Error("PRODUCT_PATH_EXECUTION_PAGES_EXCEEDED");
  }

  async approvals(status = "pending"): Promise<PendingApproval[]> {
    const refs: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const listed: { itemRefs: string[]; nextCursor: string | null } = await this.read(
        "v2",
        "approval.list",
        { status, afterCursor: cursor, limit: 50 },
      );
      refs.push(...listed.itemRefs);
      if (!listed.nextCursor) break;
      cursor = listed.nextCursor;
    }
    const found: PendingApproval[] = [];
    for (const ref of refs)
      found.push(
        await this.read<PendingApproval>("v2", "approval.detail", { approvalRequestId: ref }),
      );
    return found;
  }

  async approve(approval: PendingApproval, decision: "approved" | "denied" = "approved") {
    return this.command(
      "approval.respond",
      {
        approvalRequestId: approval.approvalRequestId,
        expectedRevision: approval.revision,
        decision,
        semanticSnapshotHash: approval.semanticSnapshotHash,
        editedPayloadRef: null,
        recentAuthenticationRef: "device",
        ...(approval.display?.purchase ? { purchase: approval.display.purchase } : {}),
      },
      approval.finalRisk,
    );
  }

  async stop(threadId: string, run: { runId: string; revision: number }) {
    const uploaded = await this.#expectOk(
      this.post("payloads/text/new", {
        idempotencyKey: `device-text-key-${identifier()}`,
        content: "thread-action:stop",
        dataClassification: "private",
      }),
      "stop reason",
    );
    return this.#confirmed("thread.run.cancel", (key) => ({
      gateway: "thread-v3",
      type: "thread.run.cancel",
      messageId: key,
      idempotencyKey: key,
      payload: {
        threadId,
        runId: run.runId,
        expectedRunRevision: run.revision,
        resultRef: uploaded.json<{ payloadRef: string }>().payloadRef,
      },
    }));
  }

  browserLive(threadId: string, query: string): WebSocket {
    const signed = this.#signed({
      method: "GET",
      path: `threads/${threadId}/browser/live`,
      query,
    });
    const url = new URL(signed.url);
    return new WebSocket(`wss://${url.hostname}:${this.#port}${url.pathname}${url.search}`, {
      ca: this.#ca,
      family: 4,
      lookup: (_hostname, _options, found) => found(null, "127.0.0.1", 4),
      headers: { ...signed.headers, host: this.#host },
    });
  }

  stream(
    onEvent: (event: StreamEvent) => void,
    path = "stream",
  ): { close(): void; opened: Promise<number> } {
    const signed = this.#signed({ method: "GET", path });
    const outgoing = this.#open(signed);
    let closed = false;
    const opened = new Promise<number>((resolve, reject) => {
      outgoing.on("response", (incoming) => {
        resolve(incoming.statusCode ?? 0);
        let buffered = "";
        incoming.setEncoding("utf8");
        incoming.on("data", (chunk: string) => {
          buffered += chunk.replace(/\r\n/gu, "\n");
          for (let end = buffered.indexOf("\n\n"); end >= 0; end = buffered.indexOf("\n\n")) {
            const block = buffered.slice(0, end);
            buffered = buffered.slice(end + 2);
            let event = "message";
            const data: string[] = [];
            for (const line of block.split("\n")) {
              if (line.startsWith("event:")) event = line.slice(6).trim();
              else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /u, ""));
            }
            if (data.length > 0) onEvent({ event, data: data.join("\n") });
          }
        });
        incoming.on("error", () => undefined);
      });
      outgoing.on("error", (error) => {
        if (!closed) reject(error);
      });
    });
    outgoing.end();
    return {
      opened,
      close: () => {
        closed = true;
        outgoing.destroy();
      },
    };
  }
}
