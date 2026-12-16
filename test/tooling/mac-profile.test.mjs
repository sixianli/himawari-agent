import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  certificateWithSerialIn,
  grantsAssociatedDomains,
  profilePlist,
  sameSerial,
  usableProfile,
} from "../../clients/apple/scripts/mac-profile.mjs";

const plist = (entitlements) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Name</key>
	<string>Himawari Mac Developer ID</string>
	<key>Entitlements</key>
	<dict>
${entitlements}
		<key>com.apple.developer.team-identifier</key>
		<string>WS6PVS5YQP</string>
	</dict>
	<key>UUID</key>
	<string>5B0E2A9C-1F3D-4B6A-9C2E-7D8F0A1B2C3D</string>
</dict>
</plist>`;

const signed = (body) =>
  Buffer.concat([
    Buffer.from([0x30, 0x80, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02]),
    Buffer.from(body, "utf8"),
    Buffer.from([0xa0, 0x82, 0x0b, 0x45, 0x30, 0x82, 0x04, 0x00, 0x00, 0x00]),
  ]).toString("base64");

const withDomains = signed(
  plist("\t\t<key>com.apple.developer.associated-domains</key>\n\t\t<string>*</string>"),
);
const withoutDomains = signed(plist(""));

const profile = (id, content, certificateIds, overrides = {}) => ({
  id,
  certificateIds,
  attributes: {
    profileType: "MAC_APP_DIRECT",
    profileState: "ACTIVE",
    profileContent: content,
    uuid: id,
    ...overrides,
  },
});

describe("[I-261214-kokt] Developer ID 描述文件：要带关联域名、要用这次导入的证书", () => {
  it("从签名包里取出 plist，认得有没有关联域名", () => {
    expect(profilePlist(withDomains)).toContain("<key>UUID</key>");
    expect(grantsAssociatedDomains(withDomains)).toBe(true);
    expect(grantsAssociatedDomains(withoutDomains)).toBe(false);
  });

  it("证书序列号比较不管大小写和前导零", () => {
    expect(sameSerial("0A1b2C", "a1B2c")).toBe(true);
    expect(sameSerial("0A1b2C", "a1B2d")).toBe(false);
  });

  it("只复用同证书、仍有效、带关联域名的 Developer ID 描述文件，否则要新建", () => {
    const picked = usableProfile(
      [
        profile("old-capability", withoutDomains, ["cert"]),
        profile("other-cert", withDomains, ["another"]),
        profile("expired", withDomains, ["cert"], { profileState: "INVALID" }),
        profile("store", withDomains, ["cert"], { profileType: "MAC_APP_STORE" }),
        profile("good", withDomains, ["another", "cert"]),
      ],
      "cert",
    );
    expect(picked.id).toBe("good");
    expect(usableProfile([profile("old-capability", withoutDomains, ["cert"])], "cert")).toBe(null);
  });

  it("关系接口（/v1/类型/编号/...）不带 limit 等参数，苹果对它们回 400 PARAMETER_ERROR.ILLEGAL（出包 49484666942）", () => {
    const source = readFileSync(
      new URL("../../clients/apple/scripts/mac-profile.mjs", import.meta.url),
      "utf8",
    );
    const relationships = [...source.matchAll(/`(\/v1\/[A-Za-z]+\/\$\{[^}]+\}\/[^`]*)`/gu)].map(
      (m) => m[1],
    );
    expect(relationships.length).toBe(3);
    for (const path of relationships) expect(path).not.toContain("?");
  });

  it("Developer ID 证书新旧两种类型（G2 是 2019 年后签发的）都认，出包 49544436408 只查旧类型找不到", () => {
    const cert = (id, certificateType, serialNumber) => ({
      id,
      attributes: { certificateType, serialNumber },
    });
    const team = [
      cert("dist", "DISTRIBUTION", "36584C15A6DB0510104EB8D63558E026"),
      cert("g2", "DEVELOPER_ID_APPLICATION_G2", "36584C15A6DB0510104EB8D63558E026"),
    ];
    expect(certificateWithSerialIn(team, "36584c15a6db0510104eb8d63558e026").id).toBe("g2");
    expect(certificateWithSerialIn([team[0]], "36584C15A6DB0510104EB8D63558E026")).toBe(null);
  });
});
