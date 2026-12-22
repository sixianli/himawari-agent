import { resizeImage } from "@earendil-works/pi-coding-agent";

export interface ShrunkChatImage {
  readonly mediaType: string;
  readonly base64: string;
}

export async function shrinkChatImage(
  bytes: Uint8Array,
  mediaType: string,
  maximumBase64Characters: number,
): Promise<ShrunkChatImage | null> {
  const image = await resizeImage(bytes, mediaType, { maxBytes: maximumBase64Characters }).catch(
    () => null,
  );
  return image === null || image.data.length > maximumBase64Characters
    ? null
    : { mediaType: image.mimeType, base64: image.data };
}
