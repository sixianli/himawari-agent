import { createHash } from "node:crypto";

export function pushTopic(sourceKey: string): string {
  return createHash("sha256").update(sourceKey).digest().subarray(0, 24).toString("base64url");
}
