import { randomUUID } from "node:crypto";
import { ApplicationPortError, PORT_ERROR_CODES } from "@himawari-agent/application";
import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";

export const MAC_CHROME_VERSION_CHARACTERS = 64;

export type MacChromeMessage = Readonly<Record<string, unknown>>;

export interface MacChromeConnection {
  send(message: MacChromeMessage): void;
  onMessage(listener: (message: MacChromeMessage) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

export interface MacChromeIdentity {
  readonly ownerId: string;
  readonly agentId: string;
  readonly deviceId: string;
}

export interface MacChromeStatus {
  readonly connected: boolean;
  readonly extension: string | null;
  readonly chrome: string | null;
  readonly connectedAt: string | null;
}

export class MacChromeError extends Error {
  readonly code: ToolFailureCode;
  constructor(code: ToolFailureCode) {
    super(code);
    this.code = code;
  }
}

interface Attached {
  readonly identity: MacChromeIdentity;
  readonly toExtension: ((message: MacChromeMessage) => void)[];
  readonly closeSocket: (() => void)[];
  readonly pending: Map<
    string,
    {
      readonly resolve: (response: MacChromeMessage) => void;
      readonly reject: (error: Error) => void;
    }
  >;
  hello: { readonly extension: string; readonly chrome: string; readonly at: string } | null;
  closed: boolean;
}

function version(value: unknown): string | null {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAC_CHROME_VERSION_CHARACTERS &&
    /^[0-9A-Za-z._-]+$/u.test(value)
    ? value
    : null;
}

export class MacChromeBridge {
  readonly #ownerId: string;
  readonly #agentId: string;
  readonly #now: () => string;
  #current: Attached | null = null;

  constructor(options: {
    readonly ownerId: string;
    readonly agentId: string;
    readonly now: () => string;
  }) {
    this.#ownerId = options.ownerId;
    this.#agentId = options.agentId;
    this.#now = options.now;
  }

  open(identity: MacChromeIdentity): MacChromeConnection {
    if (identity.ownerId !== this.#ownerId || identity.agentId !== this.#agentId)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "MAC_CHROME_SCOPE_MISMATCH",
      );
    const attached: Attached = {
      identity,
      toExtension: [],
      closeSocket: [],
      pending: new Map(),
      hello: null,
      closed: false,
    };
    const previous = this.#current;
    this.#current = attached;
    if (previous) this.#end(previous);
    return {
      send: (message) => this.#fromExtension(attached, message),
      onMessage: (listener) => {
        attached.toExtension.push(listener);
      },
      onClose: (listener) => {
        attached.closeSocket.push(listener);
      },
      close: () => this.#closed(attached),
    };
  }

  status(): MacChromeStatus {
    const hello = this.#current?.hello ?? null;
    return {
      connected: hello !== null,
      extension: hello?.extension ?? null,
      chrome: hello?.chrome ?? null,
      connectedAt: hello?.at ?? null,
    };
  }

  connected(): boolean {
    return this.#current?.hello != null;
  }

  exec(request: MacChromeMessage, timeoutMs: number): Promise<MacChromeMessage> {
    const attached = this.#current;
    if (!attached?.hello) return Promise.reject(new MacChromeError("BROWSER_MAC_CHROME_GONE"));
    const id = randomUUID();
    return new Promise<MacChromeMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        attached.pending.delete(id);
        reject(new MacChromeError("BROWSER_MAC_CHROME_TIMEOUT"));
      }, timeoutMs);
      attached.pending.set(id, {
        resolve: (response) => {
          clearTimeout(timer);
          resolve(response);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.#send(attached, { type: "request", id, request });
    });
  }

  release(run: string, close: boolean): void {
    const attached = this.#current;
    if (attached?.hello) this.#send(attached, { type: "release", run, close });
  }

  #send(attached: Attached, message: MacChromeMessage): void {
    for (const listener of attached.toExtension) listener(message);
  }

  #fromExtension(attached: Attached, message: MacChromeMessage): void {
    if (attached.closed || this.#current !== attached) return;
    if (message["type"] === "hello") {
      const extension = version(message["extension"]);
      const chrome = version(message["chrome"]);
      if (!extension || !chrome) {
        this.#end(attached);
        return;
      }
      attached.hello = { extension, chrome, at: this.#now() };
      return;
    }
    if (message["type"] === "response" && typeof message["id"] === "string") {
      const pending = attached.pending.get(message["id"]);
      const response = message["response"];
      if (!pending || !response || typeof response !== "object" || Array.isArray(response)) return;
      attached.pending.delete(message["id"]);
      pending.resolve(response as MacChromeMessage);
    }
  }

  #closed(attached: Attached): void {
    if (attached.closed) return;
    attached.closed = true;
    if (this.#current === attached) this.#current = null;
    for (const pending of attached.pending.values())
      pending.reject(new MacChromeError("BROWSER_MAC_CHROME_GONE"));
    attached.pending.clear();
  }

  #end(attached: Attached): void {
    this.#closed(attached);
    for (const listener of attached.closeSocket) listener();
  }
}
