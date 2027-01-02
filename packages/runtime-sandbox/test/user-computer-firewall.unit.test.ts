import { connect } from "node:net";
import { describe, expect, it } from "vitest";
import type { DockerCommand } from "../src/user-computer/docker-command.ts";
import { openComputerEgress } from "../src/user-computer/egress.ts";
import {
  type ComputerFirewall,
  FIREWALL_COMMENT,
  iptablesFirewall,
} from "../src/user-computer/firewall.ts";

function recorder(listing = "") {
  const calls: string[][] = [];
  const run: DockerCommand = async (args) => {
    calls.push([...args]);
    return {
      exitCode: 0,
      stdout: args[0] === "-S" ? listing : "",
      stderr: "",
      truncated: false,
    };
  };
  return { calls, run };
}

const rule = { subnet: "172.18.0.0/16", gateway: "172.18.0.1", port: 39015 };

describe("每人一台电脑的防火墙放行", () => {
  it("只放行电脑网络到网关上这一个代理端口，插在拒绝规则前，放行后能撤掉且只撤一次", async () => {
    const { calls, run } = recorder();
    const release = await iptablesFirewall("iptables", run).allow(rule);
    const spec = [
      "INPUT",
      "-s",
      "172.18.0.0/16",
      "-d",
      "172.18.0.1",
      "-p",
      "tcp",
      "--dport",
      "39015",
      "-m",
      "comment",
      "--comment",
      FIREWALL_COMMENT,
      "-j",
      "ACCEPT",
    ];
    expect(calls).toEqual([["-I", "INPUT", "1", ...spec.slice(1)]]);
    await release();
    await release();
    expect(calls).toEqual([
      ["-I", "INPUT", "1", ...spec.slice(1)],
      ["-D", ...spec],
    ]);
  });

  it("反向：网段、地址或端口不合规时拒绝，不会去执行任何命令", async () => {
    const { calls, run } = recorder();
    const firewall = iptablesFirewall("iptables", run);
    await expect(firewall.allow({ ...rule, subnet: "0.0.0.0/0; reboot" })).rejects.toThrow(
      "FIREWALL_RULE_INVALID",
    );
    await expect(firewall.allow({ ...rule, gateway: "172.18.0.1 -j ACCEPT" })).rejects.toThrow(
      "FIREWALL_RULE_INVALID",
    );
    await expect(firewall.allow({ ...rule, port: 0 })).rejects.toThrow("FIREWALL_RULE_INVALID");
    expect(calls).toEqual([]);
  });

  it("启动时只清掉自己留下的规则，别人的规则不动", async () => {
    const listing = [
      "-P INPUT ACCEPT",
      "-A INPUT -p tcp -m state --state NEW -m tcp --dport 22 -j ACCEPT",
      `-A INPUT -s 172.18.0.0/16 -d 172.18.0.1/32 -p tcp -m tcp --dport 39015 -m comment --comment ${FIREWALL_COMMENT} -j ACCEPT`,
      "-A INPUT -j REJECT --reject-with icmp-host-prohibited",
      "",
    ].join("\n");
    const { calls, run } = recorder(listing);
    await iptablesFirewall("iptables", run).purge();
    expect(calls).toEqual([
      ["-S", "INPUT"],
      [
        "-D",
        "INPUT",
        "-s",
        "172.18.0.0/16",
        "-d",
        "172.18.0.1/32",
        "-p",
        "tcp",
        "-m",
        "tcp",
        "--dport",
        "39015",
        "-m",
        "comment",
        "--comment",
        FIREWALL_COMMENT,
        "-j",
        "ACCEPT",
      ],
    ]);
  });

  it("在旁边另起的一份用自己的记号，清规则时不碰正在用的那一份", async () => {
    const line = (comment: string) =>
      `-A INPUT -s 172.18.0.0/16 -d 172.18.0.1/32 -p tcp -m tcp --dport 39015 -m comment --comment ${comment} -j ACCEPT`;
    const beside = "himawari-computers-beside";
    const serving = recorder(line(FIREWALL_COMMENT));
    await iptablesFirewall("iptables", serving.run, beside).purge();
    expect(serving.calls).toEqual([["-S", "INPUT"]]);
    const left = recorder(`${line(FIREWALL_COMMENT)}\n${line(beside)}`);
    await iptablesFirewall("iptables", left.run, beside).purge();
    expect(left.calls.slice(1).map((call) => call.includes(beside))).toEqual([true]);
    const release = await iptablesFirewall("iptables", left.run, beside).allow(rule);
    await release();
    expect(left.calls.slice(2).every((call) => call.includes(beside))).toBe(true);
  });

  it("出口代理开起来时按它真实的端口放行，关掉时撤掉规则", async () => {
    const opened: number[] = [];
    let released = 0;
    const firewall: ComputerFirewall = {
      allow: async (entry) => {
        expect(entry.gateway).toBe("127.0.0.1");
        expect(entry.subnet).toBe("127.0.0.0/8");
        opened.push(entry.port);
        return async () => {
          released += 1;
        };
      },
      purge: async () => {},
    };
    const egress = await openComputerEgress("127.0.0.1", "127.0.0.0/8", firewall);
    expect(opened).toEqual([Number(new URL(egress.proxyUrl).port)]);
    expect(released).toBe(0);
    await egress.close();
    expect(released).toBe(1);
  });

  it("反向：放行失败时不留下开着的代理，也不装作成功", async () => {
    let port = 0;
    const firewall: ComputerFirewall = {
      allow: async (entry) => {
        port = entry.port;
        throw new Error("FIREWALL_COMMAND_FAILED: iptables not permitted");
      },
      purge: async () => {},
    };
    await expect(openComputerEgress("127.0.0.1", "127.0.0.0/8", firewall)).rejects.toThrow(
      "FIREWALL_COMMAND_FAILED",
    );
    await new Promise<void>((resolve, reject) => {
      const socket = connect({ host: "127.0.0.1", port });
      socket.once("connect", () => {
        socket.destroy();
        reject(new Error("proxy still listening"));
      });
      socket.once("error", () => resolve());
    });
  });
});
