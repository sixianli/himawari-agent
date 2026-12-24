import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  createMitmCA,
  generateCa,
  type MitmCA,
  validateCaPair,
} from "@anthropic-ai/sandbox-runtime/dist/sandbox/mitm-ca.js";

const AUTHORITY_NAME = "Himawari project computers";
const DAY_MS = 86_400_000;
const VALIDITY_DAYS = 3650;
const RENEW_BEFORE_DAYS = 365;

export const TRUST_MOUNT = "/himawari-trust";
const CERTIFICATE_FILE = "himawari-egress.crt";
const INSTALLED_CERTIFICATE = `/usr/local/share/ca-certificates/${CERTIFICATE_FILE}`;
const SYSTEM_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";
const BROWSER_STORE = "$HOME/.pki/nssdb";

export const TRUST_ENVIRONMENT = Object.freeze({
  NODE_EXTRA_CA_CERTS: INSTALLED_CERTIFICATE,
  SSL_CERT_FILE: SYSTEM_BUNDLE,
  REQUESTS_CA_BUNDLE: SYSTEM_BUNDLE,
  PIP_CERT: SYSTEM_BUNDLE,
  CURL_CA_BUNDLE: SYSTEM_BUNDLE,
  GIT_SSL_CAINFO: SYSTEM_BUNDLE,
  CARGO_HTTP_CAINFO: SYSTEM_BUNDLE,
  AWS_CA_BUNDLE: SYSTEM_BUNDLE,
  DENO_TLS_CA_STORE: "system",
});

const given = `${TRUST_MOUNT}/${CERTIFICATE_FILE}`;
export const INSTALL_TRUST_SCRIPT = [
  "set -e",
  `cmp -s ${given} ${INSTALLED_CERTIFICATE} && exit 0`,
  `mkdir -p "${BROWSER_STORE}" ${path.posix.dirname(INSTALLED_CERTIFICATE)}`,
  `[ -f "${BROWSER_STORE}/cert9.db" ] || certutil -d "sql:${BROWSER_STORE}" -N --empty-password`,
  `certutil -d "sql:${BROWSER_STORE}" -D -n "${AUTHORITY_NAME}" 2>/dev/null || true`,
  `certutil -d "sql:${BROWSER_STORE}" -A -t "C,," -n "${AUTHORITY_NAME}" -i ${given}`,
  `cp ${given} ${INSTALLED_CERTIFICATE}.new`,
  `mv ${INSTALLED_CERTIFICATE}.new ${INSTALLED_CERTIFICATE}`,
  `update-ca-certificates >/dev/null || { rm -f ${INSTALLED_CERTIFICATE}; exit 1; }`,
].join("\n");

export interface EgressAuthority {
  readonly authority: MitmCA;
  readonly trustDirectory: string;
}

async function usablePair(file: string, now: number) {
  const kept = await readFile(file, "utf8").catch(() => null);
  if (kept === null) return null;
  const { keyPem, certPem } = JSON.parse(kept) as {
    readonly keyPem: string;
    readonly certPem: string;
  };
  const checked = validateCaPair(certPem, keyPem);
  return checked.ok && checked.notAfter.getTime() - now > RENEW_BEFORE_DAYS * DAY_MS
    ? { keyPem, certPem }
    : null;
}

async function replace(file: string, content: string, mode: number): Promise<void> {
  await writeFile(`${file}.partial`, content, { mode });
  await rename(`${file}.partial`, file);
}

export async function openEgressAuthority(
  stateDirectory: string,
  now: number,
): Promise<EgressAuthority> {
  const directory = path.join(stateDirectory, "egress-authority");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, "authority.json");
  let pair = await usablePair(file, now);
  if (!pair) {
    const made = generateCa({ cn: AUTHORITY_NAME, validityDays: VALIDITY_DAYS });
    pair = { keyPem: made.keyPem, certPem: made.certPem };
    await replace(file, `${JSON.stringify(pair)}\n`, 0o600);
  }
  const trustDirectory = path.join(stateDirectory, "egress-trust");
  await mkdir(trustDirectory, { recursive: true, mode: 0o755 });
  await replace(path.join(trustDirectory, CERTIFICATE_FILE), pair.certPem, 0o644);
  return {
    authority: createMitmCA({ caCertPem: pair.certPem, caKeyPem: pair.keyPem }),
    trustDirectory,
  };
}
