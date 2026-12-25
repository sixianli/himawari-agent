import { randomBytes } from "node:crypto";
import type { MitmCA } from "@anthropic-ai/sandbox-runtime/dist/sandbox/mitm-ca.js";
import { openNetworkEgress } from "../network-egress.ts";
import type { EgressReview } from "./egress-review.ts";
import type { EgressRecorder } from "./egress-traffic.ts";
import type { ComputerFirewall } from "./firewall.ts";
import type { GithubAccessOf } from "./github-egress.ts";
import type { ProjectLine } from "./project-line.ts";
import { type EgressRelay, openReviewedEgress } from "./reviewed-egress.ts";
import { ANY_PUBLIC_SITE } from "./types.ts";

export { ANY_PUBLIC_SITE };

const HOST =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

export function normalizeAllowedDomains(domains: readonly string[]): readonly string[] {
  const targets = new Set<string>();
  for (const raw of domains) {
    const entry = raw.trim().toLowerCase();
    if (entry === ANY_PUBLIC_SITE) {
      targets.add(ANY_PUBLIC_SITE);
      continue;
    }
    const match = /^([^:]+)(?::([1-9][0-9]{0,4}))?$/.exec(entry);
    const host = match?.[1];
    const port = match?.[2] ? Number(match[2]) : null;
    if (!host || !HOST.test(host) || (port !== null && port > 65535))
      throw new Error(`COMPUTER_DOMAIN_INVALID: ${raw}`);
    if (port === null) {
      targets.add(`${host}:443`);
      targets.add(`${host}:80`);
    } else targets.add(`${host}:${port}`);
  }
  return [...targets].sort();
}

export class CallAllowlist {
  private readonly calls = new Map<number, readonly string[]>();
  private next = 0;

  open(targets: readonly string[]): () => void {
    const id = this.next++;
    this.calls.set(id, targets);
    return () => {
      this.calls.delete(id);
    };
  }

  allows(target: string): boolean {
    const web = target.endsWith(":443") || target.endsWith(":80");
    for (const targets of this.calls.values())
      if (targets.includes(target) || (web && targets.includes(ANY_PUBLIC_SITE))) return true;
    return false;
  }
}

export interface ComputerEgress {
  readonly proxyUrl: string;
  readonly allowlist: CallAllowlist;
  close(): Promise<void>;
}

export interface ComputerEgressIdentity {
  readonly port: number;
  readonly token: string;
  readonly line: ProjectLine;
  readonly authority: MitmCA;
  readonly review: EgressReview;
  readonly traffic: EgressRecorder;
  readonly github: GithubAccessOf;
  readonly relay: EgressRelay;
}

export const newEgressToken = () => randomBytes(32).toString("hex");

async function unreadEgress(host: string, allows: (target: string) => boolean) {
  const egress = await openNetworkEgress(allows, async () => {}, {
    host,
    port: 0,
    token: newEgressToken(),
  });
  return { proxyUrl: egress.parentProxy.http, close: egress.close };
}

export async function openComputerEgress(
  host: string,
  subnet: string,
  firewall: ComputerFirewall | null,
  fixed: ComputerEgressIdentity | null = null,
): Promise<ComputerEgress> {
  const allowlist = new CallAllowlist();
  const allows = (target: string) => allowlist.allows(target);
  const egress = fixed
    ? await openReviewedEgress({ ...fixed, host, allows })
    : await unreadEgress(host, allows);
  let release: (() => Promise<void>) | null = null;
  if (firewall) {
    try {
      const port = Number(new URL(egress.proxyUrl).port);
      release = await firewall.allow({ subnet, gateway: host, port });
    } catch (cause) {
      await egress.close();
      throw cause;
    }
  }
  return Object.freeze({
    proxyUrl: egress.proxyUrl,
    allowlist,
    close: async () => {
      await release?.();
      await egress.close();
    },
  });
}
