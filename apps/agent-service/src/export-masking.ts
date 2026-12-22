import {
  EGRESS_RULESET_FIRST_LOOSE_PASSWORDS,
  redactForEgress,
  replaceMaskedLabels,
} from "@himawari-agent/sensitive-capture";

export function maskForExport(text: string): string {
  return redactForEgress(text).text;
}

export function maskForChatApp(text: string, replacement: string): string {
  return replaceMaskedLabels(
    redactForEgress(text, { ruleset: EGRESS_RULESET_FIRST_LOOSE_PASSWORDS }).text,
    replacement,
  );
}
