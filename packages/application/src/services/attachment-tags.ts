export const ATTACHMENT_CONTENT_TYPE = "text/x-himawari-attachment";
export const IMAGE_CONTENT_TYPE = "text/x-himawari-image";
export const UNREADABLE_ATTACHMENT = "[附件无法读取]";
export const ATTACHMENT_TAG =
  /<file name="([^"<>\n]*)" ref="([^"<>\s]+)"(?: [a-z]+="[^"<>\n]*")*\/>/g;
const IMAGE_DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;
const IMAGE_KIND = / kind="image"/;

export interface AttachmentTag {
  readonly name: string;
  readonly ref: string;
  readonly original: string | null;
  readonly kind: string | null;
}

export interface AttachmentImage {
  readonly mimeType: string;
  readonly data: string;
}

export type AttachmentLoader = (ref: string, contentType: string) => Promise<string | null>;

export async function expandAttachmentTags(
  text: string,
  load: AttachmentLoader,
  images?: AttachmentImage[],
): Promise<{ readonly text: string; readonly tagCount: number }> {
  const tags = [...text.matchAll(ATTACHMENT_TAG)];
  if (!tags.length) return { text, tagCount: 0 };
  const expanded = await Promise.all(
    tags.map(async ([tag, name, ref]) => {
      if (IMAGE_KIND.test(tag)) {
        if (!images) return `<image name="${name}"/>`;
        const raw = await load(ref as string, IMAGE_CONTENT_TYPE);
        const image = raw === null ? null : IMAGE_DATA_URL.exec(raw);
        if (!image) return `<image name="${name}">${UNREADABLE_ATTACHMENT}</image>`;
        return { name: name as string, mimeType: image[1] as string, data: image[2] as string };
      }
      const content = (await load(ref as string, ATTACHMENT_CONTENT_TYPE)) ?? UNREADABLE_ATTACHMENT;
      return `<file name="${name}">\n${content}\n</file>`;
    }),
  );
  let index = 0;
  const expandedText = text.replace(ATTACHMENT_TAG, () => {
    const item = expanded[index++];
    if (typeof item !== "object") return item ?? "";
    images?.push({ mimeType: item.mimeType, data: item.data });
    return `<image name="${item.name}" index="${images?.length ?? 0}"/>`;
  });
  return { text: expandedText, tagCount: tags.length };
}

export interface ShownMessageFile {
  readonly name: string;
  readonly kind: string;
}

export interface ShownMessageText {
  readonly text: string;
  readonly files: readonly ShownMessageFile[];
}

const REPLY_PREFIX = /^<reply to="[^"<>\s]*"\/>\n?/u;
const NAMED_SKILL_PREFIX = /^<skill name="[^"<>\s]*" title="([^"<>\n]*)"\/>\n?/u;
const SHOWN_FILE_TAG = /<file name="([^"<>\n]*)" ref="[^"<>\s]*"((?: [a-z]+="[^"<>\n]*")*)\/>/gu;
const SHOWN_PLACE_TAG = /<place((?: [a-z]+="[^"<>\n]*")*)\/>/gu;
const CUT_FILE_TAG = /<file name="([^"<>\n]*)[^<>]*$/u;
const CUT_TAG = /<[a-z]+ [^<>]*$/u;
const TAG_ATTRIBUTE = / ([a-z]+)="([^"<>\n]*)"/gu;

function tagAttributes(source: string): ReadonlyMap<string, string> {
  return new Map(
    [...source.matchAll(TAG_ATTRIBUTE)].map(([, key, value]) => [key ?? "", value ?? ""]),
  );
}

export function attachmentTags(text: string): readonly AttachmentTag[] {
  return [...text.matchAll(ATTACHMENT_TAG)].map(([tag, name, ref]) => {
    const attributes = tagAttributes(tag);
    return {
      name: name ?? "",
      ref: ref ?? "",
      original: attributes.get("original") ?? null,
      kind: attributes.get("kind") ?? null,
    };
  });
}

export function namedAttachments(text: string): string {
  return text.replace(ATTACHMENT_TAG, (_tag, name: string) => `[附件：${name}]`);
}

export function shownMessageText(raw: string): ShownMessageText {
  const files: ShownMessageFile[] = [];
  const named = (name: string) => name.replace(/[…]$/u, "").trim();
  let text = raw.replace(REPLY_PREFIX, "").replace(NAMED_SKILL_PREFIX, "$1 ");
  text = text.replace(SHOWN_FILE_TAG, (_tag, name: string, attributes: string) => {
    const shown = named(name);
    if (shown) files.push({ name: shown, kind: tagAttributes(attributes).get("kind") ?? "text" });
    return " ";
  });
  text = text.replace(SHOWN_PLACE_TAG, (_tag, attributes: string) => {
    const address = tagAttributes(attributes).get("address")?.trim();
    if (address) files.push({ name: address, kind: "place" });
    return " ";
  });
  const cutFile = CUT_FILE_TAG.exec(text);
  if (cutFile) {
    const shown = named(cutFile[1] ?? "");
    if (shown) files.push({ name: shown, kind: "file" });
    text = text.slice(0, cutFile.index);
  } else {
    const cut = CUT_TAG.exec(text);
    if (cut) text = text.slice(0, cut.index);
  }
  return { text: text.replace(/\s+/gu, " ").trim(), files };
}
