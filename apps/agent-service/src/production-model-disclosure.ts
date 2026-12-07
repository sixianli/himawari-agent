import { createHash } from "node:crypto";
import type { ProductConfiguration } from "@himawari-agent/application";

export function configuredModelDisclosureIdentity(
  model: ProductConfiguration["modelDescriptors"][number],
): string {
  return `model:${model.provider}:${model.model}:${createHash("sha256").update(JSON.stringify(model)).digest("hex")}`;
}

export function configuredReviewDisclosureIdentity(
  model: ProductConfiguration["modelDescriptors"][number],
  configurationVersion: string,
): string {
  return `automatic-review:${configuredModelDisclosureIdentity(model)}:${createHash("sha256")
    .update(configurationVersion)
    .digest("hex")}`;
}
