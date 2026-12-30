import { createHash, randomBytes } from "node:crypto";

const TICKET_BYTES = 32;
const TICKET_PATTERN = /^Bearer ([A-Za-z0-9_-]{43})$/u;

export interface VoiceFrontLink {
  send(frame: string | Uint8Array): void;
  close(): void;
}

export interface VoiceFrontLine {
  connected(link: VoiceFrontLink): void;
  received(frame: string | Uint8Array): void;
  disconnected(): void;
}

function digest(ticket: string): string {
  return createHash("sha256").update(ticket).digest("hex");
}

export class VoiceFrontLines {
  readonly #expected = new Map<string, VoiceFrontLine>();

  expect(line: VoiceFrontLine): { readonly ticket: string; forget(): void } {
    const ticket = randomBytes(TICKET_BYTES).toString("base64url");
    const key = digest(ticket);
    this.#expected.set(key, line);
    return { ticket, forget: () => void this.#expected.delete(key) };
  }

  claim(authorization: string | undefined): VoiceFrontLine | null {
    const ticket = TICKET_PATTERN.exec(authorization ?? "")?.[1];
    if (!ticket) return null;
    const key = digest(ticket);
    const line = this.#expected.get(key) ?? null;
    this.#expected.delete(key);
    return line;
  }
}
