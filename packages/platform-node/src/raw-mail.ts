import { createHash } from "node:crypto";
import { isSensitiveUrlParameter, looksLikeSecretToken } from "@himawari-agent/sensitive-capture";
import PostalMime, { type Address, type Email } from "postal-mime";
import { mailHtmlText, tidyMailText } from "./mail-text.js";

const RECEIVING_SERVER = "mx.cloudflare.net";
const SUBJECT_LIMIT = 998;
const NAME_LIMIT = 200;
const FILENAME_LIMIT = 200;
const ANSWERS_LIMIT = 100;
const TOKEN_PIECE_MINIMUM = 12;
const HEX_TOKEN_MINIMUM = 16;

export interface RawMailAttachment {
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
  readonly bytes: Uint8Array;
}

export interface RawMail {
  readonly identity: string;
  readonly from: { readonly name: string; readonly address: string } | null;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly messageId: string | null;
  readonly answers: readonly string[];
  readonly sentAt: string | null;
  readonly text: string | null;
  readonly attachments: readonly RawMailAttachment[];
  readonly senderVerified: boolean;
}

function addresses(list: readonly Address[] | undefined): readonly string[] {
  return (list ?? [])
    .flatMap((entry) => ("group" in entry && entry.group ? entry.group : [entry]))
    .flatMap(({ address }) => (address ? [address.toLowerCase()] : []));
}

function mailIds(value: string | undefined): readonly string[] {
  return value?.match(/<[^<>\s]+>/gu) ?? [];
}

function withoutComments(value: string): string {
  let depth = 0;
  let out = "";
  for (const character of value) {
    if (character === "(") depth += 1;
    else if (character === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0) out += character;
  }
  return out;
}

function senderVerified(email: Email, from: string | undefined): boolean {
  if (from === undefined) return false;
  if (email.headers.filter(({ key }) => key === "from").length !== 1) return false;
  const result = email.headers.find(({ key }) => key === "authentication-results");
  if (!result) return false;
  const [server, ...methods] = withoutComments(result.value).split(";");
  if (server?.trim().split(/\s+/u)[0]?.toLowerCase() !== RECEIVING_SERVER) return false;
  const dmarc = methods
    .map((method) => method.trim().toLowerCase().split(/\s+/u))
    .filter(([verdict]) => verdict?.startsWith("dmarc="));
  const [only] = dmarc;
  if (dmarc.length !== 1 || only?.[0] !== "dmarc=pass") return false;
  const domain = only.find((part) => part.startsWith("header.from="))?.slice("header.from=".length);
  return domain === undefined || domain === from.slice(from.lastIndexOf("@") + 1);
}

function bodyOf(raw: Uint8Array): Uint8Array {
  for (let index = 0; index + 1 < raw.length; index += 1) {
    if (raw[index] !== 0x0a) continue;
    if (raw[index + 1] === 0x0a) return raw.subarray(index + 2);
    if (raw[index + 1] === 0x0d && raw[index + 2] === 0x0a) return raw.subarray(index + 3);
  }
  return new Uint8Array();
}

function isoTime(value: string | undefined): string | null {
  const at = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

export async function parseRawMail(raw: Uint8Array): Promise<RawMail> {
  const email = await PostalMime.parse(raw);
  const from = email.from?.address
    ? {
        name: tidyMailText(email.from.name ?? "").slice(0, NAME_LIMIT),
        address: email.from.address.toLowerCase(),
      }
    : null;
  const shown = email.html ? mailHtmlText(email.html, { keepLinks: true }) : "";
  const text = shown.length > 0 ? shown : tidyMailText(email.text ?? "");
  return Object.freeze({
    identity: createHash("sha256")
      .update(
        JSON.stringify([
          email.messageId ?? null,
          from?.address ?? null,
          email.date ?? null,
          email.subject ?? null,
        ]),
      )
      .update(bodyOf(raw))
      .digest("hex"),
    from,
    to: addresses(email.to),
    cc: addresses(email.cc),
    subject: tidyMailText(email.subject ?? "")
      .replace(/\s+/gu, " ")
      .slice(0, SUBJECT_LIMIT),
    messageId: mailIds(email.messageId)[0] ?? null,
    answers: Object.freeze(
      [...new Set([...mailIds(email.references), ...mailIds(email.inReplyTo)])].slice(
        -ANSWERS_LIMIT,
      ),
    ),
    sentAt: isoTime(email.date),
    text: text.length > 0 ? text : null,
    attachments: Object.freeze(
      email.attachments.map((attachment) => {
        const bytes =
          typeof attachment.content === "string"
            ? new TextEncoder().encode(attachment.content)
            : new Uint8Array(attachment.content);
        return Object.freeze({
          filename: tidyMailText(attachment.filename ?? "").slice(0, FILENAME_LIMIT),
          mimeType: attachment.mimeType.toLowerCase().slice(0, 100),
          size: bytes.byteLength,
          bytes,
        });
      }),
    ),
    senderVerified: senderVerified(email, from?.address),
  });
}

const LINK = /https?:\/\/[^\s<>"'“”「」（）]+/giu;
const LINK_END_PUNCTUATION = /[.,;:!?)\]}。、，；：！？]+$/u;

function carriesToken(part: string): boolean {
  let plain = part;
  try {
    plain = decodeURIComponent(part);
  } catch {}
  const joined = plain.replace(/[-_.~]/gu, "");
  if (joined.length >= HEX_TOKEN_MINIMUM && /^[0-9a-f]+$/iu.test(joined)) return true;
  return plain
    .split(/[-_.~]/u)
    .some(
      (piece) => piece.length >= TOKEN_PIECE_MINIMUM && /\d/u.test(piece) && /\p{L}/u.test(piece),
    );
}

function linkCarriesSecret(link: URL): boolean {
  if (link.username !== "" || link.password !== "") return true;
  if (link.pathname.split("/").some(carriesToken)) return true;
  const fragment = link.hash.slice(1);
  if (fragment.split(/[/?&=]/u).some(carriesToken)) return true;
  return [...link.searchParams].some(
    ([name, value]) =>
      value.length > 0 && (isSensitiveUrlParameter(name) || looksLikeSecretToken(value)),
  );
}

export function hideMailLinks(
  text: string,
  which: "all" | "secrets",
): { readonly text: string; readonly links: readonly string[] } {
  const links: string[] = [];
  const shown = text.replace(LINK, (match) => {
    const link = match.replace(LINK_END_PUNCTUATION, "");
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      return match;
    }
    links.push(link);
    if (which === "secrets" && !linkCarriesSecret(url)) return match;
    return `[链接 ${links.length}：${url.hostname}]${match.slice(link.length)}`;
  });
  return { text: shown, links };
}
