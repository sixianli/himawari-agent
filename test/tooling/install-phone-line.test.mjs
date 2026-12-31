import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const directory = path.resolve(import.meta.dirname, "../../scripts/phone-line");
const settingsFile = path.join(directory, "phone-line.json");
const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
const image = `sha256:${"b".repeat(64)}`;
const password = "a1".repeat(32);
const made = [];

afterEach(() => {
  for (const out of made.splice(0)) rmSync(out, { recursive: true, force: true });
});

function render(account, { address = "203.0.113.9", from = image } = {}) {
  const out = mkdtempSync(path.join(os.tmpdir(), "phone-line-"));
  made.push(out);
  const child = spawnSync(
    "python3",
    ["-I", path.join(directory, "render.py"), settingsFile, address, from, out],
    { encoding: "utf8", input: `${account}\n${password}\n` },
  );
  return { child, out, read: (name) => readFileSync(path.join(out, name), "utf8") };
}

describe("电话线路的生产安装", () => {
  it("registers with the server in the account and only answers programs on the same machine", () => {
    const { child, out, read } = render("0501234:se;cret@sip.example.jp:5070");
    expect(child.stderr).toBe("");
    const line = read("config/pjsip.conf");
    expect(line).toContain("server_uri=sip:sip.example.jp:5070\n");
    expect(line).toContain("client_uri=sip:0501234@sip.example.jp:5070\n");
    expect(line).toContain("password=se\\;cret\n");
    expect(line).toContain("external_media_address=203.0.113.9\n");
    expect(read("config/http.conf")).toContain(`bindaddr=127.0.0.1\nbindport=${settings.port}\n`);
    expect(read("config/ari.conf")).toContain(
      `[${settings.user}]\ntype=user\npassword=${password}\n`,
    );
    for (const name of readdirSync(path.join(out, "config")))
      expect(statSync(path.join(out, "config", name)).mode & 0o077, name).toBe(0);
    const unit = read(settings.host.service);
    expect(unit).toContain(` ${image}\n`);
    expect(unit).not.toContain("cret");
    expect(unit).not.toContain(password);
  });

  it("[ADR-0402] adds one practice extension, whatever number is dialed, only when the account names it", () => {
    const { child, read } = render("line:secret@sip.example.org/my-phone");
    expect(child.stderr).toBe("");
    const line = read("config/pjsip.conf");
    expect(line).toContain("[practice]\ntype=aor\ncontact=sip:my-phone@sip.example.org\n");
    expect(line).toContain("server_uri=sip:sip.example.org\n");
    expect(line).toMatch(/\[practice\]\ntype=endpoint\n[^[]*aors=practice\n/u);
    expect(render("line:secret@sip.example.org").read("config/pjsip.conf")).not.toContain(
      "[practice]",
    );
    expect(settings.practiceEndpoint).toBe("PJSIP/practice");
  });

  it("refuses an account it cannot read without repeating it", () => {
    for (const account of [
      "0501234@sip.example.jp",
      "0501234:hunter2 hunter2@sip.example.jp",
      "0501234:hunter2\\@sip.example.jp",
      "0501234:hunter2@sip.example.jp]",
      "0501234:hunter2@sip.example.jp/",
      "0501234:hunter2@sip.example.jp/two words",
    ]) {
      const { child, out } = render(account);
      expect(child.status, account).toBe(1);
      expect(child.stderr).toBe("PHONE_LINE_REFUSED ACCOUNT_INVALID\n");
      expect(readdirSync(out)).toEqual([]);
    }
  });

  it("refuses an address or an image it was not meant to run", () => {
    expect(render("a:b@c", { address: "example.jp" }).child.stderr).toContain(
      "PUBLIC_ADDRESS_INVALID",
    );
    expect(render("a:b@c", { from: "himawari-phone-line:latest" }).child.stderr).toContain(
      "IMAGE_INVALID",
    );
  });
});
