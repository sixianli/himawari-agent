import { createPrivateKey, sign } from "node:crypto";

const keyId = process.env.ASC_KEY_ID;
const issuer = process.env.ASC_ISSUER_ID;
const pem = process.env.ASC_KEY_P8;
const bundleId = process.env.ASC_BUNDLE_ID ?? "win.siyi.himawari.app";
if (!keyId || !issuer || !pem) {
  console.error("ASC_CRASH_MISSING ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8 are required");
  process.exit(2);
}

const b64 = (value) => Buffer.from(value).toString("base64url");
const header = b64(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }));
const now = Math.floor(Date.now() / 1000);
const payload = b64(
  JSON.stringify({ iss: issuer, iat: now, exp: now + 600, aud: "appstoreconnect-v1" }),
);
const signature = sign("sha256", Buffer.from(`${header}.${payload}`), {
  key: createPrivateKey(pem),
  dsaEncoding: "ieee-p1363",
});
const token = `${header}.${payload}.${signature.toString("base64url")}`;

async function get(path) {
  const response = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.status} ${path} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

function crashedThread(log) {
  const lines = log.split("\n");
  const head = lines.filter((line) =>
    /^(Exception Type|Exception Codes|Termination Reason|Triggered by Thread|Crashed Thread|Hardware Model|OS Version|Application Specific Information)/.test(
      line,
    ),
  );
  const trigger = /(?:Triggered by Thread|Crashed Thread):\s*(\d+)/.exec(log)?.[1];
  const frames = [];
  if (trigger !== undefined) {
    const start = lines.findIndex((line) =>
      new RegExp(`^Thread ${trigger}( Crashed)?:`).test(line),
    );
    if (start >= 0) {
      for (let index = start; index < Math.min(lines.length, start + 30); index += 1) {
        if (index > start && lines[index].trim() === "") break;
        frames.push(lines[index]);
      }
    }
  }
  return [...head, "", ...frames].join("\n");
}

const apps = (await get(`/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=5`)).data;
if (apps.length === 0) {
  console.log(`ASC_CRASH_NO_APP bundle ${bundleId}`);
  process.exit(0);
}
const app = apps[0];
console.log(`ASC_CRASH_APP ${app.id} ${app.attributes.name}`);

try {
  const list = await get(
    `/v1/apps/${app.id}/betaFeedbackCrashSubmissions?limit=10&sort=-createdDate`,
  );
  console.log(`ASC_CRASH_SUBMISSIONS ${list.data.length}`);
  for (const item of list.data) {
    const a = item.attributes;
    console.log(
      `--- submission ${item.id} ${a.createdDate} ${a.deviceModel} ${a.osVersion} build=${a.buildBundleId ?? ""}`,
    );
    try {
      const log = await get(`/v1/betaFeedbackCrashSubmissions/${item.id}/crashLog`);
      console.log(crashedThread(log.data.attributes.logText ?? ""));
    } catch (error) {
      console.log(`ASC_CRASH_LOG_FAILED ${error.message}`);
    }
  }
} catch (error) {
  console.log(`ASC_CRASH_SUBMISSIONS_FAILED ${error.message}`);
}

try {
  const builds = (await get(`/v1/builds?filter[app]=${app.id}&sort=-uploadedDate&limit=4`)).data;
  for (const build of builds) {
    console.log(
      `--- build ${build.attributes.version} ${build.attributes.uploadedDate} ${build.id}`,
    );
    try {
      const signatures = (
        await get(
          `/v1/builds/${build.id}/diagnosticSignatures?filter[diagnosticType]=HANGS,DISK_WRITES,LAUNCHES&limit=10`,
        )
      ).data;
      console.log(`ASC_CRASH_SIGNATURES ${signatures.length}`);
      for (const item of signatures)
        console.log(
          `${item.attributes.diagnosticType} weight=${item.attributes.weight} ${item.attributes.signature}`,
        );
    } catch (error) {
      console.log(`ASC_CRASH_SIGNATURES_FAILED ${error.message}`);
    }
  }
} catch (error) {
  console.log(`ASC_CRASH_BUILDS_FAILED ${error.message}`);
}
