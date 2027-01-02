export const DEVICE_ID_RANDOM_BYTES = 16;

const DEVICE_ID = /^dev_[A-Za-z0-9_-]{22}$/u;
const IDENTIFIER_FIELD = /(?:^id|Ids?|_ids?)$/u;

export function deviceIdFrom(random: { toString(encoding: "base64url"): string }): string {
  return `dev_${random.toString("base64url")}`;
}

export function isOwnId(token: string): boolean {
  return DEVICE_ID.test(token);
}

export function namesIdentifier(field: string | null): boolean {
  return field !== null && IDENTIFIER_FIELD.test(field);
}
