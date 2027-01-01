export class CloudflareFailure extends Error {}

export function fail(reason) {
  throw new CloudflareFailure(reason);
}

export function plain(value) {
  return String(value ?? "unknown")
    .replace(/[^\w .:/-]/gu, "")
    .slice(0, 80);
}

export function cloudflare(tokenName, token = process.env[tokenName]) {
  const apiBase = process.env.CLOUDFLARE_API_BASE ?? "https://api.cloudflare.com/client/v4";
  async function call(method, route, body) {
    const form = body instanceof FormData;
    const response = await fetch(`${apiBase}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${token?.trim()}`,
        ...(body && !form ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: form ? body : JSON.stringify(body) } : {}),
    });
    const payload = await response.json().catch(() => null);
    return {
      ok: response.ok && payload?.success === true,
      status: response.status,
      codes: (payload?.errors ?? []).map(({ code }) => plain(code)).join(","),
      result: payload?.result,
    };
  }
  async function must(step, method, route, body) {
    const answer = await call(method, route, body);
    if (!answer.ok) fail(`${step} ${answer.status} ${answer.codes}`.trim());
    return answer.result;
  }
  return { call, must };
}
