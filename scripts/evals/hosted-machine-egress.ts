import { execFile } from "node:child_process";
import { lookup as resolveName } from "node:dns";
import { mkdtemp, rm } from "node:fs/promises";
import type { LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { openEgressAuthority } from "../../packages/runtime-sandbox/src/user-computer/egress-authority.ts";
import { GITHUB_HOSTS } from "../../packages/runtime-sandbox/src/user-computer/github-gate.ts";
import {
  openReviewedEgress as open,
  publicAddressesOnly,
  type ReviewedEgressOptions,
} from "../../packages/runtime-sandbox/src/user-computer/reviewed-egress.ts";

const LOOPBACK = /^127\./u;
const ANSWERED_BY_GITHUB = /^x-github-request-id:/imu;

export function throughThisMachine(resolve: typeof resolveName = resolveName): LookupFunction {
  return (hostname, options, callback) => {
    if (!GITHUB_HOSTS.has(hostname)) {
      publicAddressesOnly(hostname, options, callback);
      return;
    }
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      const [first] = addresses ?? [];
      if (error || !first || !addresses.every(({ address }) => LOOPBACK.test(address)))
        publicAddressesOnly(hostname, options, callback);
      else if (options.all) callback(null, addresses);
      else callback(null, first.address, first.family);
    });
  };
}

export const openReviewedEgress = (options: ReviewedEgressOptions) =>
  open({ ...options, lookup: options.lookup ?? throughThisMachine() });

export async function reachesGithub(
  options: Pick<ReviewedEgressOptions, "lookup" | "upstreamAuthorities"> = {},
  url = "https://api.github.com/",
): Promise<string> {
  const state = await mkdtemp(path.join(tmpdir(), "reaches-github-"));
  const { authority, trustDirectory } = await openEgressAuthority(state, Date.now());
  const egress = await openReviewedEgress({
    host: "127.0.0.1",
    port: 0,
    token: "a".repeat(64),
    line: { ownerId: "exam", project: "exam", line: "exam" },
    authority,
    allows: () => true,
    review: async () => ({ action: "deny", reason: "NOT_JUDGED" }),
    traffic: { visited: () => {}, blocked: () => {} },
    relay: null,
    ...options,
  });
  try {
    const { stdout } = await promisify(execFile)("curl", [
      ...["-sS", "-i", "--max-time", "20", "--retry", "3", "--proxy", egress.proxyUrl],
      ...["--cacert", path.join(trustDirectory, "himawari-egress.crt"), url],
    ]);
    if (!ANSWERED_BY_GITHUB.test(stdout)) throw new Error(stdout.slice(0, 600));
    return "EXAM_REACHES_GITHUB";
  } finally {
    await egress.close();
    await rm(state, { recursive: true, force: true });
  }
}

console.log("EXAM_THROUGH_THIS_MACHINE");

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1] ?? "")).href)
  console.log(await reachesGithub());
