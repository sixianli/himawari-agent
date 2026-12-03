export const ATTACHMENT_CONTENT_TYPE = "text/x-himawari-attachment";
export const IMAGE_CONTENT_TYPE = "text/x-himawari-image";
export const UNREADABLE_ATTACHMENT = "[附件无法读取]";
export const ATTACHMENT_TAG =
  /<file name="([^"<>\n]*)" ref="([^"<>\s]+)"(?: [a-z]+="[^"<>\n]*")*\/>/g;
const IMAGE_DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;
const IMAGE_KIND = / kind="image"/;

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
