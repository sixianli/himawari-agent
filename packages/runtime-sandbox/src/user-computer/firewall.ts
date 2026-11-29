import { type DockerCommand, dockerCli } from "../execution-backend/docker-command.ts";

export const FIREWALL_COMMENT = "himawari-computers-egress";

export interface ComputerFirewallRule {
  readonly subnet: string;
  readonly gateway: string;
  readonly port: number;
}

export interface ComputerFirewall {
  allow(rule: ComputerFirewallRule): Promise<() => Promise<void>>;
  purge(): Promise<void>;
}

const SUBNET = /^[0-9]{1,3}(\.[0-9]{1,3}){3}\/[0-9]{1,2}$/;
const ADDRESS = /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/;

function specification(rule: ComputerFirewallRule): readonly string[] {
  if (!SUBNET.test(rule.subnet) || !ADDRESS.test(rule.gateway))
    throw new Error(`FIREWALL_RULE_INVALID: ${rule.subnet} ${rule.gateway}`);
  if (!Number.isInteger(rule.port) || rule.port < 1 || rule.port > 65535)
    throw new Error(`FIREWALL_RULE_INVALID: port ${rule.port}`);
  return [
    "INPUT",
    "-s",
    rule.subnet,
    "-d",
    rule.gateway,
    "-p",
    "tcp",
    "--dport",
    String(rule.port),
    "-m",
    "comment",
    "--comment",
    FIREWALL_COMMENT,
    "-j",
    "ACCEPT",
  ];
}

export function iptablesFirewall(
  executable = "iptables",
  run: DockerCommand = dockerCli(executable, ["-w", "5"]),
): ComputerFirewall {
  const call = async (args: readonly string[]) => {
    const result = await run(args, { timeoutMs: 15_000, maxOutputBytes: 1024 * 1024 });
    if (result.exitCode !== 0)
      throw new Error(`FIREWALL_COMMAND_FAILED: ${args[0]} ${result.stderr.trim().slice(0, 300)}`);
    return result;
  };
  return {
    async allow(rule) {
      const spec = specification(rule);
      await call(["-I", ...spec.slice(0, 1), "1", ...spec.slice(1)]);
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        await call(["-D", ...spec]).catch(() => undefined);
      };
    },
    async purge() {
      const listed = await call(["-S", "INPUT"]);
      for (const line of listed.stdout.split("\n")) {
        if (!line.startsWith("-A INPUT ") || !line.includes(` ${FIREWALL_COMMENT} `)) continue;
        await call(["-D", ...line.slice("-A ".length).split(" ")]).catch(() => undefined);
      }
    },
  };
}
