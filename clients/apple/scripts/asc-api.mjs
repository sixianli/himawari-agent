import { createPrivateKey, sign } from "node:crypto";

export function ascClient(env = process.env, missingCode = "ASC_MISSING") {
  const { ASC_KEY_ID: keyId, ASC_ISSUER_ID: issuer, ASC_KEY_P8: pem } = env;
  if (!keyId || !issuer || !pem) {
    console.error(`${missingCode} ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8 are required`);
    process.exit(2);
  }
  const b64 = (value) => Buffer.from(value).toString("base64url");
  const token = () => {
    const header = b64(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }));
    const now = Math.floor(Date.now() / 1000);
    const payload = b64(
      JSON.stringify({ iss: issuer, iat: now, exp: now + 600, aud: "appstoreconnect-v1" }),
    );
    const signature = sign("sha256", Buffer.from(`${header}.${payload}`), {
      key: createPrivateKey(pem),
      dsaEncoding: "ieee-p1363",
    });
    return `${header}.${payload}.${signature.toString("base64url")}`;
  };
  async function send(method, path, body) {
    const response = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token()}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${response.status} ${method} ${path} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : {};
  }
  const get = (path) => send("GET", path);
  get.send = send;
  return get;
}

export async function findApp(get, bundleId) {
  const apps = (await get(`/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=5`))
    .data;
  return apps.find((app) => app.attributes.bundleId === bundleId) ?? null;
}
