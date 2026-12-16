#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ascClient } from "./asc-api.mjs";

export const profileType = "MAC_APP_DIRECT";
export const associatedDomains = "com.apple.developer.associated-domains";

export function profilePlist(content) {
  const text = Buffer.from(content, "base64").toString("latin1");
  const start = text.indexOf("<?xml");
  const end = text.indexOf("</plist>");
  if (start < 0 || end < start)
    throw new Error("MAC_PROFILE_UNREADABLE the profile holds no plist");
  return Buffer.from(text.slice(start, end + "</plist>".length), "latin1").toString("utf8");
}

export function grantsAssociatedDomains(content) {
  const plist = profilePlist(content);
  const entitlements = plist.slice(plist.indexOf("<key>Entitlements</key>"));
  return entitlements.includes(`<key>${associatedDomains}</key>`);
}

export const sameSerial = (a, b) =>
  a.replace(/^0+/u, "").toUpperCase() === b.replace(/^0+/u, "").toUpperCase();

export function usableProfile(profiles, certificateId) {
  return (
    profiles.find(
      (profile) =>
        profile.attributes.profileType === profileType &&
        profile.attributes.profileState === "ACTIVE" &&
        profile.certificateIds.includes(certificateId) &&
        grantsAssociatedDomains(profile.attributes.profileContent),
    ) ?? null
  );
}

async function bundleIdOf(api, identifier) {
  const found = (
    await api(`/v1/bundleIds?filter[identifier]=${encodeURIComponent(identifier)}&limit=20`)
  ).data.find((bundle) => bundle.attributes.identifier === identifier);
  if (found) return found;
  const created = await api.send("POST", "/v1/bundleIds", {
    data: {
      type: "bundleIds",
      attributes: { identifier, name: "Himawari Mac", platform: "MAC_OS" },
    },
  });
  console.error(`MAC_PROFILE_BUNDLE_CREATED ${identifier}`);
  return created.data;
}

async function allowAssociatedDomains(api, bundle) {
  const capabilities = (await api(`/v1/bundleIds/${bundle.id}/bundleIdCapabilities`)).data;
  if (capabilities.some((c) => c.attributes.capabilityType === "ASSOCIATED_DOMAINS")) return;
  await api.send("POST", "/v1/bundleIdCapabilities", {
    data: {
      type: "bundleIdCapabilities",
      attributes: { capabilityType: "ASSOCIATED_DOMAINS" },
      relationships: { bundleId: { data: { type: "bundleIds", id: bundle.id } } },
    },
  });
  console.error(`MAC_PROFILE_CAPABILITY_ADDED ASSOCIATED_DOMAINS ${bundle.attributes.identifier}`);
}

export const developerIdApplicationTypes = [
  "DEVELOPER_ID_APPLICATION",
  "DEVELOPER_ID_APPLICATION_G2",
];

export function certificateWithSerialIn(certificates, serial) {
  return (
    certificates.find(
      (c) =>
        developerIdApplicationTypes.includes(c.attributes.certificateType) &&
        sameSerial(c.attributes.serialNumber, serial),
    ) ?? null
  );
}

async function certificateWithSerial(api, serial) {
  const certificates = (
    await api(
      `/v1/certificates?filter[certificateType]=${developerIdApplicationTypes.join(",")}&limit=200`,
    )
  ).data;
  const certificate = certificateWithSerialIn(certificates, serial);
  if (!certificate)
    throw new Error(
      `MAC_PROFILE_NO_CERTIFICATE no Developer ID Application certificate with serial ${serial} among ${certificates.length} in the team`,
    );
  return certificate;
}

async function profilesOf(api, bundle) {
  const profiles = (await api(`/v1/bundleIds/${bundle.id}/profiles`)).data;
  return Promise.all(
    profiles.map(async (profile) => ({
      ...profile,
      certificateIds: (await api(`/v1/profiles/${profile.id}/relationships/certificates`)).data.map(
        (c) => c.id,
      ),
    })),
  );
}

export async function developerIdProfile({ api, identifier, serial }) {
  const bundle = await bundleIdOf(api, identifier);
  await allowAssociatedDomains(api, bundle);
  const certificate = await certificateWithSerial(api, serial);
  const existing = usableProfile(await profilesOf(api, bundle), certificate.id);
  if (existing) return existing.attributes;
  const created = await api.send("POST", "/v1/profiles", {
    data: {
      type: "profiles",
      attributes: { name: `Himawari Mac Developer ID ${serial}`, profileType },
      relationships: {
        bundleId: { data: { type: "bundleIds", id: bundle.id } },
        certificates: { data: [{ type: "certificates", id: certificate.id }] },
      },
    },
  });
  console.error(`MAC_PROFILE_CREATED ${created.data.attributes.uuid}`);
  if (!grantsAssociatedDomains(created.data.attributes.profileContent))
    throw new Error("MAC_PROFILE_NO_ASSOCIATED_DOMAINS the new profile does not grant them");
  return created.data.attributes;
}

async function main() {
  const [identifier, serial, output] = process.argv.slice(2);
  if (!identifier || !serial || !output) {
    console.error("usage: mac-profile.mjs <bundle id> <certificate serial> <output file>");
    process.exit(2);
  }
  const profile = await developerIdProfile({
    api: ascClient(process.env, "MAC_PROFILE_MISSING_KEY"),
    identifier,
    serial,
  });
  writeFileSync(output, Buffer.from(profile.profileContent, "base64"));
  console.log(profile.uuid);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
